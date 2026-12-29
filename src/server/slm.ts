/**
 * SLM service layer. One service = one QTTH created at report time; everything else hangs below it.
 */
import { ownCustomers } from "@/server/scope";
import { actorWith } from "@/server/guard";
import { mayOpenOrder } from "@/server/scope";
import { can, hasRole } from "@/lib/caps";
import { createMilestones } from "@/server/project";
import { adoptLooseDocs } from "@/server/asset-first";
import { tradeTermsFrom } from "@/lib/export";
import { z } from "zod";
import { prisma } from "@/lib/db";
import { allocateNumber } from "@/lib/numbering-db";
import { keepCustomerRef } from "@/lib/numbering";
import type { Prisma, ServiceOrderStatus } from "@prisma/client";
import { canTransitionOrder } from "@/lib/lifecycle";
import { quoteMayGoOut } from "@/lib/margin";
import { autoInquiryForOrder, raisePurchaseOrdersForOrder } from "@/server/purchasing";
import { MODES, OPEN_MODES, TRADE_QUOTE_TEMPLATE, isTradeMode, isConsultingMode, isItemMode, quoteJustCancels, kindFor, modeFromKind, modeNeedsAsset, requestLinesFrom, agreeAllowed, simpleFlowAllowed, billsBeforeTax } from "@/lib/modes";
import { declineCloseBlockers } from "@/lib/decline";
import { declineShapeOf } from "@/server/decline";

/** Shortest path through the status chain, e.g. RECEIVED → ASSIGNED → DIAGNOSING. */
const CHAIN: ServiceOrderStatus[] = ["RECEIVED", "ASSIGNED", "DIAGNOSING", "QUOTE_PENDING", "IN_PROGRESS", "ACCEPTANCE_PENDING", "ACCEPTED", "INVOICED", "CLOSED"];

/**
 * Move an order forward to `to` inside a transaction, hop by hop, writing one STATUS_CHANGED event per hop.
 * Used by the documents that imply progress (an INTH means diagnosing, quote lines mean quote pending), so an order
 * that nobody assigned by hand still moves — it is assigned to whoever did the work. No-op when already at or past `to`.
 */
export async function progressOrder(tx: Prisma.TransactionClient, order: { id: string; no: string; status: ServiceOrderStatus; assigneeId: string | null }, to: ServiceOrderStatus, actorId: string, sourceDocNo?: string) {
  const from = CHAIN.indexOf(order.status), target = CHAIN.indexOf(to);
  if (from < 0 || target < 0 || from >= target) return order.status;
  const assets = await tx.serviceOrderAsset.findMany({ where: { serviceOrderId: order.id }, select: { assetId: true } });
  let cur = order.status;
  for (let i = from + 1; i <= target; i++) {
    const next = CHAIN[i];
    if (!canTransitionOrder(cur, next)) throw new Error(`${order.no}: ${cur} → ${next} not allowed`);
    await tx.serviceOrder.update({ where: { id: order.id }, data: { status: next, assigneeId: order.assigneeId ?? actorId, quoteSentAt: next === "QUOTE_PENDING" ? new Date() : undefined } });
    for (const a of assets) await tx.assetEvent.create({ data: { assetId: a.assetId, type: "STATUS_CHANGED", actorId, serviceOrderId: order.id, sourceDocNo: sourceDocNo ?? order.no, summary: `${order.no} ${cur} → ${next}`, payload: { orderStatusFrom: cur, orderStatusTo: next } } });
    cur = next;
  }
  return cur;
}

/** After acceptance the order is frozen: no price, cost, stock or purchasing changes (流程图 验收锁定). */
export function assertNotLocked(order: { no: string; lockedAt: Date | null }) {
  if (order.lockedAt) throw new Error(`ORDER_LOCKED:${order.no}`);
}

/** MD decides on a quote whose margin is below the floor. Re-pricing the quote resets the decision. */
export async function approveMargin(input: { no: string; actorCode: string; decision: "APPROVED" | "REJECTED"; note?: string }) {
  const [order, actor] = await Promise.all([
    prisma.serviceOrder.findUniqueOrThrow({ where: { no: input.no }, include: { assets: true } }),
    prisma.employee.findUniqueOrThrow({ where: { code: input.actorCode } }),
  ]);
  if (!hasRole(actor, "MD")) throw new Error("MD_ONLY");
  if (order.marginApproval === "NO_COST") throw new Error(`QUOTE_COST_MISSING:${order.no}`); // 缺成本 cannot be approved (测试 2026-11-18)
  if (order.marginApproval !== "PENDING" && order.marginApproval !== "REJECTED") throw new Error(`MARGIN_NOT_PENDING:${order.no}`);
  return prisma.$transaction(async (tx) => {
    const u = await tx.serviceOrder.update({ where: { id: order.id }, data: { marginApproval: input.decision, marginApprovedById: actor.id, marginApprovedAt: new Date(), marginNote: input.note } });
    for (const l of order.assets) await tx.assetEvent.create({ data: { assetId: l.assetId, type: "STATUS_CHANGED", actorId: actor.id, serviceOrderId: order.id, sourceDocNo: order.no, summary: `margin ${input.decision}${input.note ? ` · ${input.note}` : ""}`, payload: { marginApproval: input.decision, marginPct: order.marginPct, note: input.note } as Prisma.InputJsonValue } });
    return u;
  });
}

export const CreateServiceOrderInput = z.object({
  createdByEmployeeCode: z.string(),
  customerId: z.string(),
  plantId: z.string().optional(),
  /** 业务模式, picked first (2026-11-09); 维修 ↔ 合作维修 may change until invoicing (2026-12-16, server/repair-mode.ts). A repair
   *  caller that names no mode gets the suggested one, left open for a person to confirm. */
  mode: z.enum(MODES).optional(),
  assetCodes: z.array(z.string()).default([]),
  /** sub-type inside the mode — only 维保 has a choice (MAINTENANCE / OVERHAUL / CONTRACT) */
  kind: z.enum(["REPAIR", "MAINTENANCE", "OVERHAUL", "CONTRACT", "PARTS_SALE"]).optional(),
  partnerReason: z.string().optional(),
  /** 贸易: the customer's inquiry lines (no ATH) */
  requestLines: z.array(z.object({ sku: z.string().optional(), description: z.string().optional(), qty: z.coerce.number().optional(), unit: z.string().optional(), neededBy: z.string().optional(), hsCode: z.string().optional(), origin: z.string().optional() })).optional(),
  /** 贸易 (开发说明 §14): does the order replace a machine on the customer's site? The form must say; an order opened by the system (portal, 芒果) is asked on its page — the customer's PO cannot be confirmed before */
  replacesEquipment: z.boolean().optional(),
  /** 国际贸易: currency, Incoterms and place, destination, payment terms (src/lib/export.ts) — required for that mode */
  tradeTerms: z.record(z.unknown()).optional(),
  /** 自动化项目: {name, dueDate?, scope?} — the name is required for that mode */
  project: z.object({ name: z.string(), dueDate: z.string().optional(), scope: z.string().optional() }).optional(),
  reportedSymptom: z.string().optional(),
  reportedAlarm: z.string().optional(),
  productionImpact: z.string().optional(),
  reportedByContactId: z.string().optional(),
  customerRef: z.string().optional(),
  currency: z.string().default("THB"),
  reportedAt: z.coerce.date().optional(),
  attachments: z.array(z.object({ name: z.string(), url: z.string(), kind: z.string() })).optional(),
});

/** 报修 → QTTH draft (status RECEIVED) + SERVICE_REQUESTED event on every named asset. */
export async function createServiceOrder(input: z.input<typeof CreateServiceOrderInput>, opts?: { /** opened by the system when a receiving note routes its machines (流程简化 第 2 步): whoever received them — an engineer too — gets the repair or partner-repair order the table calls for */ routed?: boolean }) {
  const data = CreateServiceOrderInput.parse(input);
  // 谁来修 (朱总 2026-12-16): a caller that names no mode for a repair does not get 维修 by default any more — the system fills
  // in what the evidence suggests (repairModeHint, below) and leaves the choice open (modeSetAt null) for a person to confirm.
  let mode = data.mode ?? modeFromKind(data.kind ?? "REPAIR");
  const modeOpen = !data.mode && mode === "REPAIR";
  if (!OPEN_MODES.includes(mode)) throw new Error(`MODE_NOT_OPEN:${mode}`);
  if (modeNeedsAsset(mode) && data.assetCodes.length === 0) throw new Error("ASSET_REQUIRED");
  const trade = isTradeMode(mode), items = isItemMode(mode); // 服务咨询 opens like trade: customer + the services asked for
  // 服务咨询: a service is not a stock item — a line never carries a SKU
  const requestLines = items ? requestLinesFrom(data.requestLines ?? []).map((l) => (isConsultingMode(mode) ? { ...l, sku: undefined, unit: l.unit === "pcs" ? "lot" : l.unit } : l)) : [];
  if (items && !requestLines.length) throw new Error("ITEM_LINES_REQUIRED");
  if (items && data.assetCodes.length) throw new Error("TRADE_HAS_NO_ASSET"); // decided 2026-11-09: SKUs only
  // 国际贸易 (2026-11-09): quoted in the terms' currency on Incoterms; the terms are fixed with the order
  const terms = mode === "INTERNATIONAL_TRADE" ? tradeTermsFrom(data.tradeTerms ?? {}) : undefined;
  // 自动化项目 (2026-11-09): a name and scope now; solution, BOM and milestones on the plan page
  const project = mode === "AUTOMATION_PROJECT" ? { name: data.project?.name.trim() ?? "", dueDate: data.project?.dueDate || undefined, scope: data.project?.scope?.trim() || undefined } : undefined;
  if (project && !project.name) throw new Error("PROJECT_NAME_REQUIRED");
  if (project && data.assetCodes.length) throw new Error("PROJECT_HAS_NO_ASSET");
  const kind = kindFor(mode, data.kind);
  const creator = await prisma.employee.findUniqueOrThrow({ where: { code: data.createdByEmployeeCode } });
  // 需求清单 v4 V4-P0-02: who may open an order, of what kind, for which customer — decided here, whatever the page offered.
  if (!hasRole(creator, "MD", "SALES", "ENGINEER")) throw new Error("NO_PERMISSION");
  const routed = !!opts?.routed && (mode === "REPAIR" || mode === "PARTNER_REPAIR");
  if (!routed && !hasRole(creator, "MD", "SALES") && !["REPAIR", "MAINTENANCE"].includes(mode)) throw new Error("NO_PERMISSION"); // ENG: 维修、维保 only
  if (!routed && !hasRole(creator, "MD") && !(await prisma.customer.count({ where: { AND: [{ id: data.customerId }, await ownCustomers(creator)] } }))) throw new Error("NO_PERMISSION");
  const owner = (await prisma.customer.findUnique({ where: { id: data.customerId }, select: { salesId: true } }))?.salesId ?? null;
  const assets = await prisma.asset.findMany({ where: { code: { in: data.assetCodes } } });
  if (assets.length !== data.assetCodes.length) throw new Error("unknown asset code in request");
  const stray = assets.filter((x) => x.customerId && x.customerId !== data.customerId).map((x) => x.code); // 需求清单 v3 P1-03
  if (stray.length) throw new Error(`ASSET_NOT_OF_CUSTOMER:${stray.join("、")}`);
  if (modeOpen) {
    const { repairModeHint } = await import("@/server/repair-mode");
    if ((await repairModeHint({ assetIds: assets.map((a) => a.id), symptom: data.reportedSymptom })).suggest === "PARTNER_REPAIR") mode = "PARTNER_REPAIR";
  }

  const created = await prisma.$transaction(async (tx) => {
    const no = await allocateNumber(tx, { prefix: "QT", createdByEmployeeCode: creator.code, entityId: creator.entityId });
    const order = await tx.serviceOrder.create({
      data: {
        no,
        replacesEquipment: trade ? data.replacesEquipment ?? null : null,
        entityId: creator.entityId,
        customerId: data.customerId,
        plantId: data.plantId,
        mode,
        kind,
        partnerReason: mode === "PARTNER_REPAIR" ? data.partnerReason : undefined,
        modeSetAt: modeOpen ? null : new Date(), modeSetBy: modeOpen ? null : creator.code,
        status: "RECEIVED",
        reportedSymptom: data.reportedSymptom,
        reportedAlarm: data.reportedAlarm,
        productionImpact: data.productionImpact,
        reportedById: data.reportedByContactId,
        createdById: creator.id, salesId: hasRole(creator, "SALES") ? creator.id : owner, // an engineer's order goes to the customer's Sales person (P1-21)
        customerRef: keepCustomerRef(data.customerRef),
        currency: terms?.currency ?? data.currency,
        tradeTerms: terms as Prisma.InputJsonValue | undefined,
        project: project as Prisma.InputJsonValue | undefined,
        reportedAt: data.reportedAt,
        attachments: data.attachments as Prisma.InputJsonValue | undefined,
        requestLines: items ? (requestLines as Prisma.InputJsonValue) : undefined,
        assets: { create: assets.map((a, i) => ({ assetId: a.id, isPrimary: i === 0 })) },
      },
    });
    await tx.document.create({ data: { no, type: "QT", entityId: creator.entityId, countryCode: no.slice(2, 4), customerId: data.customerId, serviceOrderId: order.id, createdById: creator.id, templateCode: items || project ? TRADE_QUOTE_TEMPLATE : undefined } });
    if (project) await createMilestones(tx, order.id);
    // 设备优先: what these machines were received with or inspected for before any QTTH existed now belongs to this one
    const adopted = await adoptLooseDocs(tx, order, assets.map((a) => a.id));
    Object.assign(order, { adopted });
    for (const a of assets) {
      await tx.assetEvent.create({
        data: {
          assetId: a.id,
          type: "SERVICE_REQUESTED",
          actorId: creator.id,
          serviceOrderId: order.id,
          sourceDocNo: no,
          summary: `${data.reportedSymptom ?? kind}${data.reportedAlarm ? ` (${data.reportedAlarm})` : ""}`,
          payload: { mode, kind, productionImpact: data.productionImpact } as Prisma.InputJsonValue,
          attachments: data.attachments as Prisma.InputJsonValue | undefined,
          occurredAt: data.reportedAt,
        },
      });
    }
    return order;
  });
  // 贸易: what is not on the shelf goes out for supplier quotes at once (same rule as INTH needs, flow step 3)
  const adopted = (created as typeof created & { adopted?: Awaited<ReturnType<typeof adoptLooseDocs>> }).adopted;
  if (adopted?.inspected) {
    const eng = await prisma.employee.findUnique({ where: { id: adopted.inspected.engineerId }, select: { code: true } });
    await catchUpOrder(created.no, "DIAGNOSING", creator.code, eng?.code).catch((e) => console.error(`catch up ${created.no}:`, e));
  }
  if (trade) await autoInquiryForOrder(created.no, creator.code).catch((e) => console.error(`auto PRTH for ${created.no}:`, e));
  return created;
}

/**
 * 在已有 QTTH 下新增设备 (朱总 2026-12-22: "允许在发票提交以前，在 QTTH 下新增设备。硅基和碳基员工均可。") — machines that came
 * in after the order was opened used to get an order of their own (two duplicate QTTH that morning). Until the order
 * has an invoice, a machine of the same customer that stands on no other open order is put on it: what it was received
 * with or inspected for (ERTH, INTH) comes along, exactly as when an order is opened. MD, Sales, engineers — a person
 * or a 硅基员工 — within the orders they may open. Nothing is ever taken off an order here.
 */
export async function addMachinesToOrder(input: { no: string; actorCode: string; assetCodes: string[] }) {
  const actor = await prisma.employee.findUniqueOrThrow({ where: { code: input.actorCode } });
  if (!hasRole(actor, "MD", "SALES", "ENGINEER")) throw new Error("NO_PERMISSION");
  const order = await prisma.serviceOrder.findUnique({ where: { no: input.no }, include: { assets: { select: { assetId: true } }, invoices: { where: { cancelledAt: null }, select: { no: true } }, taxInvoices: { where: { voidedAt: null }, select: { no: true } } } });
  if (!order) throw new Error(`ORDER_NOT_FOUND:${input.no}`);
  if (!(await mayOpenOrder(actor, order.id))) throw new Error("NO_PERMISSION");
  if (!modeNeedsAsset(order.mode)) throw new Error(`ORDER_TAKES_NO_MACHINES:${order.no}`);
  if (["CLOSED", "CANCELLED", "DECLINED"].includes(order.status) || order.lockedAt) throw new Error(`ORDER_CLOSED:${order.no}`);
  const billed = order.invoices[0]?.no ?? order.taxInvoices[0]?.no;
  if (billed || order.status === "INVOICED") throw new Error(`ORDER_ALREADY_INVOICED:${billed ?? order.no}`);
  const codes = [...new Set(input.assetCodes.map((c) => c.trim().toUpperCase()).filter(Boolean))];
  if (!codes.length) throw new Error("ORDER_NEEDS_MACHINE");
  const { assetScope } = await import("@/server/scope");
  const assets = await prisma.asset.findMany({ where: { AND: [{ code: { in: codes } }, await assetScope(actor)] }, select: { id: true, code: true, customerId: true } });
  for (const c of codes) if (!assets.some((a) => a.code === c)) throw new Error(`ASSET_NOT_FOUND:${c}`);
  const { openOrderFor } = await import("@/server/asset-first");
  const fresh: typeof assets = [];
  for (const a of assets) {
    if (order.assets.some((x) => x.assetId === a.id)) continue; // already on it: nothing to do
    if (a.customerId !== order.customerId) throw new Error(`ASSET_OTHER_CUSTOMER:${a.code}`);
    const other = await openOrderFor(prisma, a.id);
    if (other) throw new Error(`ASSET_ON_OPEN_ORDER:${a.code}:${other.no}`); // a machine is in one order at a time
    fresh.push(a);
  }
  if (!fresh.length) return { order: order.no, added: [] as string[], adopted: [] as string[] };
  const adopted = await prisma.$transaction(async (tx) => {
    for (const a of fresh) await tx.serviceOrderAsset.create({ data: { serviceOrderId: order.id, assetId: a.id, isPrimary: false } });
    const got = await adoptLooseDocs(tx, order, fresh.map((a) => a.id));
    for (const a of fresh) await tx.assetEvent.create({ data: { assetId: a.id, type: "SERVICE_REQUESTED", actorId: actor.id, serviceOrderId: order.id, sourceDocNo: order.no, summary: `Added to ${order.no}`, payload: { mode: order.mode, kind: order.kind, added: true } as Prisma.InputJsonValue } });
    await tx.auditLog.create({ data: { actorId: actor.id, action: "ORDER_MACHINE_ADDED", target: order.no, detail: { machines: fresh.map((a) => a.code) } } });
    return got;
  });
  return { order: order.no, added: fresh.map((a) => a.code), adopted: adopted.nos };
}

export async function advanceServiceOrder(no: string, to: ServiceOrderStatus, actorEmployeeCode: string, note?: string, assigneeCode?: string) {
  const order = await prisma.serviceOrder.findUniqueOrThrow({ where: { no }, include: { assets: true } });
  if (order.status === to) return order; // documents may already have moved the order there (progressOrder)
  // 关闭服务单 is finance's and the MD's; every other move is for people who may open the order at all
  { const who = await prisma.employee.findUniqueOrThrow({ where: { code: actorEmployeeCode } });
    if (to === "CLOSED" ? !can.bill(who) : !(await mayOpenOrder(who, order.id))) throw new Error("NO_PERMISSION"); }
  if (!canTransitionOrder(order.status, to)) throw new Error(`${no}: ${order.status} → ${to} not allowed`);
  // 客户拒绝报价 (2026-11-09) has its own form: a quote for machines is declined, not cancelled, so the machine goes back
  // on a DNTH and the inspection fee is invoiced or waived; undo goes through undoDecline.
  if (to === "DECLINED") throw new Error(`USE_DECLINE:${no}`);
  if (order.status === "DECLINED" && to === "QUOTE_PENDING") throw new Error(`USE_UNDO_DECLINE:${no}`);
  if (to === "CANCELLED" && order.status === "QUOTE_PENDING" && !quoteJustCancels(order.mode)) throw new Error(`USE_DECLINE:${no}`);
  if (to === "CLOSED") {
    const shape = await declineShapeOf(no);
    const open = shape ? declineCloseBlockers(shape) : [];
    if (open.length) throw new Error(`DECLINE_OPEN:${open.join(",")}`);
    // 请款和税票分开 (2026-11-29): an order billed on an IVTH is not closed while its tax invoice is still to be written
    if (billsBeforeTax(order.mode)) { const bare = await prisma.invoice.findFirst({ where: { serviceOrderId: order.id, cancelledAt: null, taxInvoiceId: null }, select: { no: true } }); if (bare) throw new Error(`CLOSE_NEEDS_TI:${bare.no}`); }
    // 成本认可在关单前 (朱总 2026-12-18): an order that was invoiced is closed once finance has recognised what it really cost
    if (!shape && (await prisma.taxInvoice.count({ where: { serviceOrderId: order.id, voidedAt: null } })) + (await prisma.invoice.count({ where: { serviceOrderId: order.id, cancelledAt: null } })) > 0) {
      if (!order.costConfirmedAt) throw new Error(`CLOSE_NEEDS_COST:${order.no}`);
      await (await import("@/server/job-cost")).assertCostConfirmed(order); // recognised, and nothing booked since (COST_CHANGED)
    }
    // 国际贸易 (朱总 2026-11-10): delivered per Incoterm, every payment in, packing list + B/L + export entry uploaded
    if (order.mode === "INTERNATIONAL_TRADE") {
      const left = await (await import("@/server/export")).exportBlockersOf(no);
      if (left.length) throw new Error(`EXPORT_CLOSE_BLOCKED:${left.join(",")}`);
    }
  }
  const actor = await prisma.employee.findUniqueOrThrow({ where: { code: actorEmployeeCode } });
  const assignee = assigneeCode ? await prisma.employee.findUniqueOrThrow({ where: { code: assigneeCode } }) : null;
  return prisma.$transaction(async (tx) => {
    const updated = await tx.serviceOrder.update({
      where: { id: order.id },
      data: {
        status: to,
        assigneeId: assignee ? assignee.id : to === "ASSIGNED" ? actor.id : order.assigneeId,
        quoteSentAt: to === "QUOTE_PENDING" ? new Date() : order.quoteSentAt,
        quoteConfirmedAt: to === "IN_PROGRESS" && order.status === "QUOTE_PENDING" ? new Date() : order.quoteConfirmedAt,
        closedAt: to === "CLOSED" ? new Date() : order.closedAt,
      },
    });
    for (const link of order.assets) {
      await tx.assetEvent.create({
        data: { assetId: link.assetId, type: "STATUS_CHANGED", actorId: actor.id, serviceOrderId: order.id, sourceDocNo: no, summary: note ?? `${no} ${order.status} → ${to}`, payload: { orderStatusFrom: order.status, orderStatusTo: to } },
      });
    }
    return updated;
  });
}

export async function getServiceOrder(no: string) {
  return prisma.serviceOrder.findUnique({
    where: { no },
    include: {
      customer: true,
      plant: true,
      assignee: { select: { code: true, name: true } },
      createdBy: { select: { code: true, name: true } },
      transferredFrom: { select: { no: true } },
      transferredTo: { select: { no: true } },
      assets: { include: { asset: { include: { model: { include: { series: { include: { brand: true } } } } } } } },
      lines: { orderBy: { lineNo: "asc" } },
      inspections: { where: { draft: false }, include: { engineer: { select: { name: true } } } },
      repairJobs: { include: { engineer: { select: { name: true } } } },
      acceptance: true,
      decline: { include: { contact: { select: { name: true } }, actor: { select: { name: true } } } },
      documents: { include: { createdBy: { select: { name: true } } }, orderBy: { issuedAt: "asc" } },
      taxInvoices: true,
      invoices: { include: { taxInvoice: { select: { no: true } } } },
      deliveries: true,
      inquiries: { select: { no: true, status: true, lines: true } },
      purchaseOrders: { select: { no: true, status: true, currency: true, total: true } },
      reportedBy: true,
      events: { orderBy: { occurredAt: "desc" }, include: { actor: { select: { name: true } } } },
      stockMovements: { include: { part: true } },
      milestones: { orderBy: { seq: "asc" } },
    },
  });
}

export type PoLine = { lineNo: number; description: string; qty: number; unit: string; isService: boolean; assetCode?: string; partSku?: string };
const SERVICE_UNITS = /^(h|hr|hrs|hour|hours|ชม\.?|小时|lot|job|ครั้ง|次)$/i;

/** The PO lines a quote implies — what the customer is expected to order. Labour and other service items are not delivered. */
export async function poLinesFromQuote(no: string): Promise<PoLine[]> {
  const o = await prisma.serviceOrder.findUniqueOrThrow({ where: { no }, include: { lines: { orderBy: { lineNo: "asc" }, include: { part: true } } } });
  const allService = isConsultingMode(o.mode); // 服务咨询: nothing on the order is delivered
  return o.lines.map((l) => ({ lineNo: l.lineNo, description: l.description, qty: Number(l.qty), unit: l.unit, isService: allService || !!l.charge || !l.partId && SERVICE_UNITS.test(l.unit.trim()) || /labou?r|service|ค่าแรง|ค่าบริการ|工时|人工|服务费/i.test(l.description), assetCode: l.assetCode ?? undefined, partSku: l.part?.sku }));
}

/** Customer confirmed the quote with a PO: keep the PO number verbatim, the PO lines and the scan, then start the work. */
/**
 * `agreed` — 简易维修 (朱总 2026-11-29): the customer said yes without a PO of their own. One click: no PO number, the PO
 * lines are the quote's, and the order takes the simple route (pick-up signature on the repair report instead of a DNTH
 * and an acceptance sheet). Everything that guards the price — cost on every line, the margin approval — stays.
 */
export async function confirmCustomerPo(input: { no: string; actorCode: string; customerRef?: string; poLines: PoLine[]; attachments?: { name: string; url: string; kind: string }[]; note?: string; agreed?: boolean }) {
  await actorWith(input.actorCode, can.confirmPo); // 统一角色权限表
  const o = await prisma.serviceOrder.findUniqueOrThrow({ where: { no: input.no }, include: { assets: true } });
  const intl = o.mode === "INTERNATIONAL_TRADE";
  if (input.agreed) {
    // 国际贸易 (朱总 2026-11-30: "客户确认 PFI 或下 PO"): the customer may simply confirm the proforma invoice — one click, no PO
    // number of theirs. That is not the simple repair route: the export order walks its own steps either way.
    if (!agreeAllowed(o.mode) && !intl) throw new Error(`SIMPLE_NOT_FOR_MODE:${o.no}`);
    input = { ...input, customerRef: undefined, poLines: await poLinesFromQuote(o.no) };
  }
  if (intl) { // what the Incoterm asks for is on the PFTH before the customer is held to it
    const ex = await import("@/server/export");
    const ls = await prisma.quoteLine.findMany({ where: { serviceOrderId: o.id }, select: { charge: true, qty: true, unitPrice: true } });
    const gaps = ex.proformaGaps(o.tradeTerms as never, ls.map((l) => ({ charge: l.charge, qty: Number(l.qty), unitPrice: Number(l.unitPrice) })));
    if (gaps.length) throw new Error(`INCOTERM_CHARGES:${gaps.join(",")}`);
  }
  // 流程简化 第 5 步 (朱总 2026-12-19): the pick-up route of 11-29 is no longer taken — a repair ends on the DNTH and the IVTH the
  // system writes when the engineer signs the report (server/repair-start.ts). Orders already on it keep it until confirmed again.
  const flow = { simpleFlow: false }; // the last confirmation decides the route: a PO that arrives later puts the order on the full one
  const again = !!o.poStaleAt && o.status !== "QUOTE_PENDING"; // the quote changed during the work: the PO is confirmed again, the order stays where it is
  if (o.status !== "QUOTE_PENDING" && !again) throw new Error(`PO_ALREADY_CONFIRMED:${o.no}`);
  if (o.marginApproval === "NO_COST") throw new Error(`QUOTE_COST_MISSING:${o.no}`);
  if (!quoteMayGoOut(o.marginApproval)) throw new Error(`MARGIN_APPROVAL_REQUIRED:${o.no}`);
  if (o.mode !== "PARTNER_REPAIR") { // 待补成本的行不能出单 (派修单 v4 第 2 条)
    const pending = (await prisma.quoteLine.findMany({ where: { serviceOrderId: o.id, unitCost: null, qty: { gt: 0 }, unitPrice: { gt: 0 } }, select: { lineNo: true }, orderBy: { lineNo: "asc" } })).map((l) => l.lineNo);
    if (pending.length) throw new Error(`QUOTE_COST_PENDING:${pending.join("、")}`);
  }
  if (isTradeMode(o.mode) && !again) { // 开发说明 §14: the question is answered, and every line of a replacing order names the machine it replaces
    if (o.replacesEquipment == null) throw new Error(`REPLACE_UNANSWERED:${o.no}`);
    if (o.replacesEquipment) { const { replacementGaps } = await import("@/server/replacement"); const gaps = await replacementGaps(o.id); if (gaps.length) throw new Error(`REPLACE_MISSING:${gaps.join("、")}`); }
  }
  if (!input.poLines.length) throw new Error("PO_LINES_REQUIRED");
  if (isConsultingMode(o.mode)) input = { ...input, poLines: input.poLines.map((l) => ({ ...l, isService: true })) }; // whatever the form sent
  const actor = await prisma.employee.findUniqueOrThrow({ where: { code: input.actorCode } });
  const merged = [...((o.attachments as { name: string; url: string; kind: string }[] | null) ?? []), ...(input.attachments ?? [])];
  if (again) {
    await prisma.$transaction(async (tx) => {
      await tx.serviceOrder.update({ where: { id: o.id }, data: { ...flow, customerRef: keepCustomerRef(input.customerRef) ?? o.customerRef, poLines: input.poLines as unknown as Prisma.InputJsonValue, poStaleAt: null, attachments: merged as Prisma.InputJsonValue } });
      await tx.auditLog.create({ data: { actorId: actor.id, action: input.agreed ? "PO_AGREED_AGAIN" : "PO_RECONFIRMED", target: o.no, detail: { customerRef: input.customerRef, lines: input.poLines.length, note: input.note } as Prisma.InputJsonValue } });
    });
    return prisma.serviceOrder.findUniqueOrThrow({ where: { id: o.id } });
  }
  await prisma.$transaction(async (tx) => {
    await tx.serviceOrder.update({ where: { id: o.id }, data: { ...flow, customerRef: keepCustomerRef(input.customerRef) ?? o.customerRef, poLines: input.poLines as unknown as Prisma.InputJsonValue, poStaleAt: null, attachments: merged as Prisma.InputJsonValue } });
    if (input.agreed) await tx.auditLog.create({ data: { actorId: actor.id, action: "PO_AGREED", target: o.no, detail: { lines: input.poLines.length, note: input.note, files: (input.attachments ?? []).length } as Prisma.InputJsonValue } });
    for (const l of o.assets) await tx.assetEvent.create({ data: { assetId: l.assetId, type: "ORDER_CONFIRMED", actorId: actor.id, serviceOrderId: o.id, sourceDocNo: o.no, summary: input.customerRef ?? o.customerRef ?? "", payload: { customerRef: input.customerRef, lines: input.poLines.length } as Prisma.InputJsonValue, attachments: (input.attachments ?? []) as Prisma.InputJsonValue } });
  });
  const started = await advanceServiceOrder(o.no, "IN_PROGRESS", input.actorCode, input.note ?? input.customerRef);
  // 自动化项目: the PO is the contract milestone (its instalment is then invoiced on the project page)
  if (o.mode === "AUTOMATION_PROJECT") await prisma.projectMilestone.updateMany({ where: { serviceOrderId: o.id, phase: "CONTRACT", doneAt: null }, data: { doneAt: new Date(), doneById: actor.id, note: input.customerRef ?? o.customerRef ?? null } });
  // 国际贸易: the PO brings the proforma invoice PFTH — the export order's invoice (src/server/export.ts)
  if (o.mode === "INTERNATIONAL_TRADE") await (await import("@/server/export")).issueProforma(o.no, input.actorCode);
  // 流程图: 客户回签 → 按 PRTH 生成 POTH (one draft PO per compared inquiry; purchasing confirms and sends it)
  const raised = await raisePurchaseOrdersForOrder(o.no, input.actorCode);
  // 贸易 (朱总 2026-12-29, rule 132): the draft POTH stands, and for 24 hours purchasing and 芒果 look for a better qualified offer
  if (o.mode === "DOMESTIC_TRADE" || o.mode === "INTERNATIONAL_TRADE") await (await import("@/server/parts-desk")).startCompare(o.no).catch((e) => console.warn(`[compare] not started for ${o.no}: ${(e as Error).message.slice(0, 160)}`));
  // 合作维修 (流程简化 §5.2): the POTH from the partner's quote goes to the MD at once — one tap on the phone, then it is the partner's
  if (o.mode === "PARTNER_REPAIR" && raised.length) await (await import("@/server/partner-flow")).askApprovalBySystem(raised).catch((e) => console.warn(`[po] approval not asked for ${o.no}: ${(e as Error).message.slice(0, 160)}`));
  // 自修: the RPTH of every machine is opened now — its number exists, the engineer is told, the work starts when the parts are in hand
  if (o.mode === "REPAIR") await (await import("@/server/repair-start")).openRepairJobs(o.no).catch((e) => console.warn(`[repair] not opened for ${o.no}: ${(e as Error).message.slice(0, 160)}`));
  return started;
}

const EARLY = ["RECEIVED", "ASSIGNED", "DIAGNOSING", "QUOTE_PENDING"] as const;
/**
 * Inspecting or quoting an order that was never dispatched still moves it on (trial 2026-11-05: it stayed "received"
 * and the customer never saw the quote). Walks RECEIVED → ASSIGNED → DIAGNOSING → QUOTE_PENDING up to `target`;
 * passing ASSIGNED assigns the engineer doing the work.
 */
export async function catchUpOrder(no: string, target: "DIAGNOSING" | "QUOTE_PENDING", actorCode: string, assigneeCode?: string) {
  let cur = (await prisma.serviceOrder.findUniqueOrThrow({ where: { no }, select: { status: true } })).status as string;
  const goal = EARLY.indexOf(target);
  for (let i = EARLY.indexOf(cur as (typeof EARLY)[number]); i >= 0 && i < goal; i++) {
    const next = EARLY[i + 1];
    await advanceServiceOrder(no, next, actorCode, undefined, next === "ASSIGNED" ? assigneeCode ?? actorCode : undefined);
    cur = next;
  }
  return cur;
}
