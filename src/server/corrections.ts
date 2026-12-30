/**
 * 改错的口子 (朱总 2026-12-23, from the 硅基员工's list): what was entered wrong on an order or a machine can be put right
 * on the page and through the Agent API, instead of only being blanked:
 *  - the order's 故障现象 (reported problem, alarm, production impact) — `updateOrderReport`;
 *  - a machine's 位置 and its model / nameplate ratings — `updateAssetFile`;
 *  - one machine taken off an order, and — when it was entered on the receipt by mistake — off its ERTH: `removeMachineFromOrder`.
 * Nothing is deleted: every change keeps what stood before (the audit log; for a machine, an event in its history), and a
 * receipt entry taken off an ERTH stays in the machine's history as a correction that says so.
 */
import type { Prisma } from "@prisma/client";
import { prisma } from "@/lib/db";
import { hasRole } from "@/lib/caps";
import { mayOpenOrder } from "@/server/scope";

const text = (v: unknown) => (typeof v === "string" ? v.trim() : undefined);
const IMPACT = ["STOPPED", "DEGRADED", "NONE"];

/** 故障现象: MD, Sales and engineers, within the orders they may open, until the order is closed. What is not sent stays. */
export async function updateOrderReport(input: { no: string; actorCode: string; reportedSymptom?: string; reportedAlarm?: string; productionImpact?: string }) {
  const actor = await prisma.employee.findUniqueOrThrow({ where: { code: input.actorCode } });
  if (!hasRole(actor, "MD", "SALES", "ENGINEER")) throw new Error("NO_PERMISSION");
  const order = await prisma.serviceOrder.findUnique({ where: { no: input.no.trim().toUpperCase() } });
  if (!order) throw new Error(`ORDER_NOT_FOUND:${input.no}`);
  if (!(await mayOpenOrder(actor, order.id))) throw new Error("NO_PERMISSION");
  if (["CLOSED", "CANCELLED"].includes(order.status)) throw new Error(`ORDER_CLOSED:${order.no}`);
  const data: { reportedSymptom?: string | null; reportedAlarm?: string | null; productionImpact?: string | null } = {};
  const s = text(input.reportedSymptom), a = text(input.reportedAlarm), p = text(input.productionImpact);
  if (s !== undefined) { if (!s) throw new Error("ORDER_SYMPTOM_REQUIRED"); if (s.length > 2000) throw new Error("ORDER_SYMPTOM_TOO_LONG"); data.reportedSymptom = s; }
  if (a !== undefined) data.reportedAlarm = a.slice(0, 200) || null;
  if (p !== undefined) { if (p && !IMPACT.includes(p.toUpperCase())) throw new Error(`ORDER_IMPACT_BAD:${p}`); data.productionImpact = p ? p.toUpperCase() : null; }
  const changed = (Object.keys(data) as (keyof typeof data)[]).filter((k) => (data[k] ?? null) !== (order[k] ?? null));
  if (!changed.length) return { order: order.no, changed };
  await prisma.$transaction([
    prisma.serviceOrder.update({ where: { id: order.id }, data }),
    prisma.auditLog.create({ data: { actorId: actor.id, action: "ORDER_REPORT_CORRECTED", target: order.no, detail: { from: Object.fromEntries(changed.map((k) => [k, order[k] ?? null])), to: Object.fromEntries(changed.map((k) => [k, data[k] ?? null])) } as Prisma.InputJsonValue } }),
  ]);
  return { order: order.no, changed };
}

/**
 * 设备档案: where the machine stands, and which model it is. MD, Sales and engineers, within the machines they see.
 * The location goes through the same step as the page's 转移 (a TRANSFERRED event keeps from → to). The model: a code
 * the library knows is taken; one it does not know is created with brand + series (as when filing a machine) — without
 * them the answer says so (MODEL_NEEDS_BRAND_SERIES) instead of guessing. Ratings sent fill the model's empty ratings only:
 * a model's ratings are shared by every machine of it and are corrected in the library, not from one machine.
 */
export async function updateAssetFile(input: { assetCode: string; actorCode: string; location?: string; brand?: string; series?: string; modelCode?: string; powerKw?: number; voltageV?: number; currentA?: number; configuration?: Record<string, unknown>; customerAssetNo?: string }) {
  const actor = await prisma.employee.findUniqueOrThrow({ where: { code: input.actorCode } });
  if (!hasRole(actor, "MD", "SALES", "ENGINEER")) throw new Error("NO_PERMISSION");
  const { assetScope } = await import("@/server/scope");
  const code = input.assetCode.trim().toUpperCase();
  const asset = await prisma.asset.findFirst({ where: { AND: [{ code }, await assetScope(actor)] }, include: { model: true } });
  if (!asset) throw new Error(`ASSET_NOT_FOUND:${code}`);
  const changed: string[] = [];
  const loc = text(input.location);
  if (loc !== undefined && (loc || null) !== (asset.location ?? null)) {
    if (loc.length > 200) throw new Error("ASSET_LOCATION_TOO_LONG");
    const { transferAsset } = await import("@/server/alm");
    if (loc) await transferAsset({ assetCode: code, actorEmployeeCode: actor.code, location: loc, note: `Location: ${asset.location ?? "—"} → ${loc}` });
    else await prisma.$transaction([prisma.asset.update({ where: { id: asset.id }, data: { location: null } }), prisma.assetEvent.create({ data: { assetId: asset.id, type: "TRANSFERRED", actorId: actor.id, summary: `Location: ${asset.location} → —`, payload: { from: { location: asset.location }, to: { location: null } } } })]);
    changed.push("location");
  }
  const tag = text(input.customerAssetNo);
  if (tag !== undefined && (tag || null) !== (asset.customerAssetNo ?? null)) { await prisma.asset.update({ where: { id: asset.id }, data: { customerAssetNo: tag.slice(0, 80) || null } }); await prisma.auditLog.create({ data: { actorId: actor.id, action: "ASSET_FILE_CORRECTED", target: code, detail: { customerAssetNo: [asset.customerAssetNo, tag || null] } } }); changed.push("customerAssetNo"); }
  let modelCreated = false;
  const mc = text(input.modelCode);
  const num = (v: unknown) => (typeof v === "number" && Number.isFinite(v) && v > 0 ? v : undefined);
  if (mc) {
    const { ensureModel } = await import("@/server/alm");
    const r = await ensureModel({ brand: text(input.brand) ?? "", series: text(input.series) ?? "", modelCode: mc, assetType: asset.type, ratedPowerKw: num(input.powerKw), ratedVoltageV: num(input.voltageV), ratedCurrentA: num(input.currentA), actorId: actor.id });
    modelCreated = r.created;
    if (r.model.id !== asset.modelId) {
      await prisma.$transaction([
        prisma.asset.update({ where: { id: asset.id }, data: { modelId: r.model.id } }),
        prisma.assetEvent.create({ data: { assetId: asset.id, type: "STATUS_CHANGED", actorId: actor.id, summary: `Model: ${asset.model?.code ?? "—"} → ${r.model.code}`, payload: { model: { from: asset.model?.code ?? null, to: r.model.code } } } }),
        prisma.auditLog.create({ data: { actorId: actor.id, action: "ASSET_MODEL_SET", target: code, detail: { from: asset.model?.code ?? null, to: r.model.code, created: r.created } } }),
      ]);
      changed.push("model");
    }
    // ratings the library does not have yet are filled; ones it has are left (shared by every machine of the model)
    if (!r.created) {
      const fill: Prisma.ModelUpdateInput = {};
      if (r.model.ratedPowerKw == null && num(input.powerKw)) fill.ratedPowerKw = num(input.powerKw);
      if (r.model.ratedVoltageV == null && num(input.voltageV)) fill.ratedVoltageV = Math.round(num(input.voltageV)!);
      if (r.model.ratedCurrentA == null && num(input.currentA)) fill.ratedCurrentA = num(input.currentA);
      if (Object.keys(fill).length) { await prisma.model.update({ where: { id: r.model.id }, data: fill }); changed.push("modelRatings"); }
    }
  } else if (text(input.brand) || text(input.series)) throw new Error("ASSET_MODEL_CODE_REQUIRED");
  if (input.configuration && typeof input.configuration === "object" && !Array.isArray(input.configuration)) {
    const next = { ...((asset.configuration as Record<string, unknown> | null) ?? {}), ...input.configuration };
    await prisma.asset.update({ where: { id: asset.id }, data: { configuration: next as Prisma.InputJsonValue } });
    await prisma.auditLog.create({ data: { actorId: actor.id, action: "ASSET_FILE_CORRECTED", target: code, detail: { configuration: Object.keys(input.configuration) } } });
    changed.push("configuration");
  }
  const now = await prisma.asset.findUniqueOrThrow({ where: { id: asset.id }, select: { code: true, location: true, customerAssetNo: true, modelId: true, model: { select: { code: true, ratedPowerKw: true, ratedVoltageV: true, ratedCurrentA: true, series: { select: { name: true, brand: { select: { name: true } } } } } } } });
  return { assetCode: now.code, changed, modelCreated, location: now.location, customerAssetNo: now.customerAssetNo, modelId: now.modelId, model: now.model ? { code: now.model.code, series: now.model.series.name, brand: now.model.series.brand.name, powerKw: now.model.ratedPowerKw == null ? null : Number(now.model.ratedPowerKw), voltageV: now.model.ratedVoltageV, currentA: now.model.ratedCurrentA == null ? null : Number(now.model.ratedCurrentA) } : null };
}

/** May machines still be taken off this order? The same line as putting one on: until an invoice stands. */
export async function mayRemoveMachines(order: { id: string; status: string; lockedAt: Date | null }): Promise<boolean> {
  if (["CLOSED", "CANCELLED", "DECLINED", "INVOICED"].includes(order.status) || order.lockedAt) return false;
  return (await prisma.invoice.count({ where: { serviceOrderId: order.id, cancelledAt: null } })) + (await prisma.taxInvoice.count({ where: { serviceOrderId: order.id, voidedAt: null } })) === 0;
}

/**
 * 从订单移除单台设备 — the reverse of 新增设备 (rule 104), under the same line: until an invoice stands, MD / Sales /
 * engineers within their orders. The order keeps at least one machine. A machine that still has quote lines is refused
 * (delete its lines first: what the customer is offered is changed knowingly, not as a side effect), and so is one that
 * work was already done on under this order (repair report, parts issued, delivery).
 * What the machine collected — its ERTH entry, its INTH — leaves the order with it and stands loose again, to follow it
 * onto its next order (asset-first.ts `adoptLooseDocs`). An ERTH that lists other machines of the order stays on the order.
 * `offReceipt: true` — the machine was entered on the ERTH by mistake (it never came): its entry is also taken off the
 * ERTH. The ERTH must keep another machine. The entry is not deleted: it stays in the machine's history, re-typed as a
 * correction with what it said and why it was taken off.
 */
export async function removeMachineFromOrder(input: { no: string; assetCode: string; actorCode: string; reason: string; offReceipt?: boolean }) {
  const actor = await prisma.employee.findUniqueOrThrow({ where: { code: input.actorCode } });
  if (!hasRole(actor, "MD", "SALES", "ENGINEER")) throw new Error("NO_PERMISSION");
  const reason = input.reason?.trim() ?? "";
  if (reason.length < 2) throw new Error("REMOVE_REASON_REQUIRED");
  const order = await prisma.serviceOrder.findUnique({ where: { no: input.no.trim().toUpperCase() }, include: { assets: { include: { asset: { select: { id: true, code: true } } } } } });
  if (!order) throw new Error(`ORDER_NOT_FOUND:${input.no}`);
  if (!(await mayOpenOrder(actor, order.id))) throw new Error("NO_PERMISSION");
  if (["CLOSED", "CANCELLED", "DECLINED"].includes(order.status) || order.lockedAt) throw new Error(`ORDER_CLOSED:${order.no}`);
  if (!(await mayRemoveMachines(order))) throw new Error(`ORDER_ALREADY_INVOICED:${order.no}`);
  const code = input.assetCode.trim().toUpperCase();
  const link = order.assets.find((x) => x.asset.code === code);
  if (!link) throw new Error(`ASSET_NOT_ON_ORDER:${code}`);
  if (order.assets.length < 2) throw new Error(`ORDER_NEEDS_MACHINE:${order.no}`);
  const lines = await prisma.quoteLine.count({ where: { serviceOrderId: order.id, assetCode: code } });
  if (lines) throw new Error(`MACHINE_HAS_QUOTE_LINES:${code}:${lines}`);
  const worked = await prisma.assetEvent.findFirst({ where: { assetId: link.assetId, serviceOrderId: order.id, type: { in: ["REPAIRED", "MAINTAINED", "OVERHAULED", "PART_REPLACED", "DELIVERED", "TESTED", "ACCEPTED"] } }, select: { type: true, sourceDocNo: true } });
  if (worked) throw new Error(`MACHINE_WORK_DONE:${code}:${worked.sourceDocNo ?? worked.type}`);
  const mine = await prisma.assetEvent.findMany({ where: { assetId: link.assetId, serviceOrderId: order.id, type: { in: ["RECEIVED_WORKSHOP", "INSPECTED"] } }, select: { id: true, type: true, sourceDocNo: true, summary: true, payload: true } });
  const receipts = mine.filter((e) => e.type === "RECEIVED_WORKSHOP" && e.sourceDocNo);
  if (input.offReceipt) {
    if (!receipts.length) throw new Error(`MACHINE_NOT_ON_ERTH:${code}`);
    for (const e of receipts) if ((await prisma.assetEvent.count({ where: { sourceDocNo: e.sourceDocNo, type: "RECEIVED_WORKSHOP", id: { not: e.id } } })) === 0) throw new Error(`ERTH_NEEDS_MACHINE:${e.sourceDocNo}`);
  }
  const out = await prisma.$transaction(async (tx) => {
    await tx.serviceOrderAsset.delete({ where: { serviceOrderId_assetId: { serviceOrderId: order.id, assetId: link.assetId } } });
    if (link.isPrimary) { const next = order.assets.find((x) => x.assetId !== link.assetId)!; await tx.serviceOrderAsset.update({ where: { serviceOrderId_assetId: { serviceOrderId: order.id, assetId: next.assetId } }, data: { isPrimary: true } }); }
    await tx.assetEvent.updateMany({ where: { id: { in: mine.map((e) => e.id) } }, data: { serviceOrderId: null } });
    const insps = await tx.inspection.findMany({ where: { assetId: link.assetId, serviceOrderId: order.id }, select: { id: true, no: true } });
    await tx.inspection.updateMany({ where: { id: { in: insps.map((i) => i.id) } }, data: { serviceOrderId: null } });
    // a paper of this machine alone leaves the order with it; an ERTH that still lists machines of the order stays
    const nos = [...new Set([...mine.map((e) => e.sourceDocNo).filter((x): x is string => !!x), ...insps.map((i) => i.no)])];
    const left: string[] = [];
    for (const no of nos) {
      const still = await tx.assetEvent.count({ where: { sourceDocNo: no, serviceOrderId: order.id } });
      if (!still) { const r = await tx.document.updateMany({ where: { no, serviceOrderId: order.id }, data: { serviceOrderId: null } }); if (r.count) left.push(no); }
    }
    const offErth: string[] = [];
    if (input.offReceipt) for (const e of receipts) {
      await tx.assetEvent.update({ where: { id: e.id }, data: { type: "STATUS_CHANGED", sourceDocNo: null, summary: `Taken off ${e.sourceDocNo} (entered by mistake): ${reason}`.slice(0, 300), payload: { correction: "OFF_RECEIPT", was: { type: "RECEIVED_WORKSHOP", sourceDocNo: e.sourceDocNo, summary: e.summary, payload: e.payload }, reason, by: actor.code } as Prisma.InputJsonValue } });
      offErth.push(e.sourceDocNo!);
    }
    await tx.assetEvent.create({ data: { assetId: link.assetId, type: "STATUS_CHANGED", actorId: actor.id, serviceOrderId: order.id, sourceDocNo: order.no, summary: `Taken off ${order.no}: ${reason}`.slice(0, 300), payload: { removedFromOrder: order.no, reason, offReceipt: offErth } as Prisma.InputJsonValue } });
    await tx.auditLog.create({ data: { actorId: actor.id, action: "ORDER_MACHINE_REMOVED", target: order.no, detail: { machine: code, reason, papersLeft: left, offReceipt: offErth } } });
    return { left, offErth };
  });
  return { order: order.no, removed: code, papersLeft: out.left, offReceipt: out.offErth, machinesLeft: order.assets.filter((x) => x.assetId !== link.assetId).map((x) => x.asset.code) };
}

/** 总部 ERP 项目号 on an order — internal: the order page and get_order, never a customer's paper. MD, Sales, engineers, purchasing. */
export async function setErpProjectNo(input: { no: string; actorCode: string; erpProjectNo: string; note?: string }) {
  const actor = await prisma.employee.findUniqueOrThrow({ where: { code: input.actorCode } });
  if (!hasRole(actor, "MD", "SALES", "ENGINEER", "PURCHASING")) throw new Error("NO_PERMISSION");
  const o = await prisma.serviceOrder.findUnique({ where: { no: input.no.trim().toUpperCase() }, select: { id: true, no: true, erpProjectNo: true } });
  if (!o) throw new Error(`ORDER_NOT_FOUND:${input.no}`);
  if (!(await mayOpenOrder(actor, o.id))) throw new Error("NO_PERMISSION");
  const v = (input.erpProjectNo ?? "").trim().slice(0, 60) || null;
  if (v && !/^[A-Za-z0-9._\/-]+$/.test(v)) throw new Error("ERP_PROJECT_NO_BAD");
  if (v !== o.erpProjectNo) await prisma.$transaction([prisma.serviceOrder.update({ where: { id: o.id }, data: { erpProjectNo: v } }), prisma.auditLog.create({ data: { actorId: actor.id, action: "ORDER_ERP_PROJECT_SET", target: o.no, detail: { from: o.erpProjectNo, to: v, note: input.note?.slice(0, 300) } } })]);
  return { order: o.no, erpProjectNo: v };
}

/**
 * 客户的四段单号 (朱总 2026-12-30, 硅基员工清单 #2: an order had ONE field for the customer's number, set once — a re-reported
 * job or a mistyped inquiry number could not be put right). 请购 (PR)、询价 (RFQ)、SRM and PO are four numbers; each is
 * written or corrected here, verbatim, by the MD or Sales on the orders they may open, until the order is closed. What
 * stood before stays in the audit log. Only the numbers sent change; an empty string clears one. A placeholder is refused.
 */
const PLACEHOLDER_NO = /^(tbd|tba|n\/?a|待补|待定|待确认|无|未知|unknown|x{3,}|\?+|？+|-+|—+)$/i;
export async function setCustomerNumbers(input: { no: string; actorCode: string; prNo?: string; rfqNo?: string; srmNo?: string; poNo?: string; note?: string }) {
  const actor = await prisma.employee.findUniqueOrThrow({ where: { code: input.actorCode } });
  if (!hasRole(actor, "MD", "SALES")) throw new Error("NO_PERMISSION");
  const o = await prisma.serviceOrder.findUnique({ where: { no: input.no.trim().toUpperCase() }, select: { id: true, no: true, status: true, customerPrNo: true, customerRfqNo: true, customerSrmNo: true, customerRef: true } });
  if (!o) throw new Error(`ORDER_NOT_FOUND:${input.no}`);
  if (!(await mayOpenOrder(actor, o.id))) throw new Error("NO_PERMISSION");
  if (["CLOSED", "CANCELLED"].includes(o.status)) throw new Error(`ORDER_CLOSED:${o.no}`);
  const map = { prNo: "customerPrNo", rfqNo: "customerRfqNo", srmNo: "customerSrmNo", poNo: "customerRef" } as const;
  const data: Record<string, string | null> = {}, changes: Record<string, { from: string | null; to: string | null }> = {};
  for (const [k, col] of Object.entries(map) as [keyof typeof map, (typeof map)[keyof typeof map]][]) {
    const raw = input[k];
    if (typeof raw !== "string") continue;
    const v = raw.trim().replace(/\s+/g, " ").slice(0, 80) || null; // verbatim: no case change, no reformatting
    if (v && PLACEHOLDER_NO.test(v)) throw new Error(`CUSTOMER_NO_PLACEHOLDER:${v}`);
    if (v !== (o[col] ?? null)) { data[col] = v; changes[k] = { from: o[col] ?? null, to: v }; }
  }
  if (Object.keys(data).length) await prisma.$transaction([
    prisma.serviceOrder.update({ where: { id: o.id }, data }),
    prisma.auditLog.create({ data: { actorId: actor.id, action: "ORDER_CUSTOMER_NUMBERS_SET", target: o.no, detail: { changes, note: input.note?.slice(0, 300) } as Prisma.InputJsonValue } }),
  ]);
  const now = await prisma.serviceOrder.findUniqueOrThrow({ where: { id: o.id }, select: { customerPrNo: true, customerRfqNo: true, customerSrmNo: true, customerRef: true } });
  return { order: o.no, prNo: now.customerPrNo, rfqNo: now.customerRfqNo, srmNo: now.customerSrmNo, poNo: now.customerRef, changed: changes };
}
