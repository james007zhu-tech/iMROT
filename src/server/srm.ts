/**
 * SRM — 合作维修 (partner repair), flow v4 confirmed by the MD on 2026-11-08 (docs: project 《合作维修业务闭环》).
 *   合作维修 order (mode PARTNER_REPAIR, picked at creation — or reopenAsPartner from a REPAIR order after its INTH)
 *   → recommendPartners → PRTH (SUBCONTRACT, no customer data) to several partners
 *   → partner quotes (plan, price, lead time, warranty) → select → cost flows into the QTTH (floor 33 %) → customer signs
 *   → POTH to the chosen partner (warranty back-to-back) → dispatchToPartner = OBTH 外协送修 (外送维修单)
 *   → milestones (internal only) → revisions need customer consent → returnFromPartner = IBTH 外协返回 → our retest
 *   → DNTH / acceptance / TITH as usual → supplier invoice (月结 15 天 TH, else per order; 3 % WHT TH) → rating.
 * Principle: the partner never meets the customer — we carry the machine both ways, no direct delivery exists.
 */
import { actorWith } from "@/server/guard";
import { can, hasRole } from "@/lib/caps";
import { z } from "zod";
import { prisma } from "@/lib/db";
import { allocateNumber } from "@/lib/numbering-db";
import { round2 } from "@/lib/money";
import { assertNotLocked, progressOrder } from "@/server/slm";
import { recomputeMargin, parseAccessories, intakeMediaOf } from "@/server/slm-docs";
import { uniqueMedia } from "@/lib/media";
import { createInquiry } from "@/server/purchasing";
import { averageScore, custodyOf, defaultPaymentMode, MANUAL_STAGES, missingAccessories, payableDueDate, revisionNeedsConsent, whtRateFor, type PartnerStageKind } from "@/lib/srm";
import { canTransitionAsset, canTransitionOrder } from "@/lib/lifecycle";
import { reopenBlocker } from "@/lib/modes";
import { Prisma } from "@prisma/client";
import { audit } from "@/server/audit";
import { latestRate } from "@/server/fx";
import { accrualNo, mismatch, overLimit } from "@/lib/pay-rules";

const Att = z.object({ name: z.string(), url: z.string(), kind: z.string().optional() });
type AttT = z.infer<typeof Att>;

async function actorOf(code: string) {
  return prisma.employee.findUniqueOrThrow({ where: { code } });
}

// ───────────── 转合作维修: close the repair order, reopen as 合作维修 (decided 2026-11-09) ─────────────

/**
 * A REPAIR order whose INTH shows we cannot repair it ourselves is closed (CANCELLED, reason kept) and a new
 * PARTNER_REPAIR order takes over: the machines, the INTH and ERTH documents with their events, the customer's files,
 * contact and reference. Only before the quote went out and before the lock.
 * Superseded on the pages by setRepairMode (server/repair-mode.ts, 朱总 2026-12-16): the mode now changes on the same order.
 */
export async function reopenAsPartner(input: { no: string; actorCode: string; reason: string }) {
  const reason = input.reason.trim();
  if (!reason) throw new Error("PARTNER_REASON_REQUIRED");
  const [old, actor] = await Promise.all([
    prisma.serviceOrder.findUniqueOrThrow({ where: { no: input.no }, include: { assets: true, transferredTo: { select: { no: true } }, documents: { where: { type: { in: ["IN", "ER"] } }, select: { id: true, no: true } } } }),
    actorOf(input.actorCode),
  ]);
  const blocker = reopenBlocker(old);
  if (blocker) throw new Error(`${blocker}:${old.no}`);
  if (!canTransitionOrder(old.status, "CANCELLED")) throw new Error(`TRANSFER_TOO_LATE:${old.no}`);
  const moved = old.documents.map((d) => d.no);
  return prisma.$transaction(async (tx) => {
    const no = await allocateNumber(tx, { prefix: "QT", createdByEmployeeCode: actor.code, entityId: old.entityId });
    const order = await tx.serviceOrder.create({
      data: {
        no, entityId: old.entityId, customerId: old.customerId, plantId: old.plantId, mode: "PARTNER_REPAIR", kind: "REPAIR", partnerReason: reason, transferredFromId: old.id,
        status: old.status, reportedSymptom: old.reportedSymptom, reportedAlarm: old.reportedAlarm, productionImpact: old.productionImpact, reportedById: old.reportedById, reportedAt: old.reportedAt,
        assigneeId: old.assigneeId ?? actor.id, createdById: actor.id, customerRef: old.customerRef, currency: old.currency, warrantyDays: old.warrantyDays,
        poLines: old.poLines ?? undefined, attachments: old.attachments ?? undefined,
        assets: { create: old.assets.map((a) => ({ assetId: a.assetId, isPrimary: a.isPrimary })) },
      },
    });
    await tx.document.create({ data: { no, type: "QT", entityId: old.entityId, countryCode: no.slice(2, 4), customerId: old.customerId, serviceOrderId: order.id, createdById: actor.id } });
    // The inspection and the machine's intake travel with the machine; in-house parts inquiries no longer apply.
    await tx.inspection.updateMany({ where: { serviceOrderId: old.id }, data: { serviceOrderId: order.id } });
    await tx.document.updateMany({ where: { id: { in: old.documents.map((d) => d.id) } }, data: { serviceOrderId: order.id } });
    if (moved.length) await tx.assetEvent.updateMany({ where: { serviceOrderId: old.id, sourceDocNo: { in: moved } }, data: { serviceOrderId: order.id } });
    await tx.purchaseInquiry.updateMany({ where: { serviceOrderId: old.id, status: { in: ["OPEN", "COMPARED"] } }, data: { status: "CANCELLED" } });
    await tx.serviceOrder.update({ where: { id: old.id }, data: { status: "CANCELLED", closedAt: new Date() } });
    for (const a of old.assets) {
      await tx.assetEvent.create({ data: { assetId: a.assetId, type: "STATUS_CHANGED", actorId: actor.id, serviceOrderId: old.id, sourceDocNo: old.no, summary: `转合作维修 → ${no} · ${reason}`, payload: { to: no, reason } as Prisma.InputJsonValue } });
      await tx.assetEvent.create({ data: { assetId: a.assetId, type: "SERVICE_REQUESTED", actorId: actor.id, serviceOrderId: order.id, sourceDocNo: no, summary: `合作维修 ← ${old.no} · ${reason}`, payload: { mode: "PARTNER_REPAIR", from: old.no, reason, moved } as Prisma.InputJsonValue } });
    }
    return order;
  });
}

/** Partners able to repair the order's machines: capability match on asset type, best rating first, then experience. */
export async function recommendPartners(no: string) {
  const order = await prisma.serviceOrder.findUniqueOrThrow({ where: { no }, include: { assets: { include: { asset: { include: { model: { include: { series: { include: { brand: true } } } } } } } } } });
  const types = [...new Set(order.assets.map((a) => a.asset.type as string))];
  const partners = await prisma.supplier.findMany({ where: { isPartner: true, active: true }, include: { ratings: true, orders: { where: { kind: "SUBCONTRACT", status: { not: "CANCELLED" } }, select: { id: true } } } });
  return partners
    .map((p) => ({ id: p.id, code: p.code, name: p.name, countryCode: p.countryCode, capabilities: p.capabilities, paymentMode: p.paymentMode, match: types.filter((t) => p.capabilities.includes(t)).length, score: averageScore(p.ratings), ratings: p.ratings.length, jobs: p.orders.length, leadTimeDays: p.leadTimeDays }))
    .sort((a, b) => b.match - a.match || (b.score ?? 0) - (a.score ?? 0) || b.jobs - a.jobs || a.name.localeCompare(b.name));
}

/** What the machine is, for the partner: the model on file, or what its nameplate said when no model is on file (a motor filed from its plate). */
function makeOf(a: { type: string; configuration?: unknown; model?: { code: string; series: { brand: { name: string } } } | null }): string {
  if (a.model) return `${a.model.series.brand.name} ${a.model.code}`;
  const np = (a.configuration as { nameplate?: { brand?: string; model?: string; ratedPowerKw?: number } } | null)?.nameplate;
  return [a.type, np?.brand, np?.model, np?.ratedPowerKw != null ? `${np.ratedPowerKw} kW` : ""].filter(Boolean).join(" ");
}

/**
 * The partner every motor inquiry goes to (朱总 2026-12-24): the one the routing table names for MOTOR, else the only
 * active partner there is. Null when there are several and none is named — then purchasing chooses, as before.
 */
export async function motorPartnerId(): Promise<string | null> {
  const rule = await prisma.repairRoutingRule.findFirst({ where: { assetType: "MOTOR", supplier: { isPartner: true, active: true } }, select: { supplierId: true } });
  if (rule?.supplierId) return rule.supplierId;
  const ps = await prisma.supplier.findMany({ where: { isPartner: true, active: true }, select: { id: true }, take: 2 });
  return ps.length === 1 ? ps[0].id : null;
}
/** Motor inquiries still waiting without a partner are given to the motor partner — so nothing we received is missing from its portal. Returns their numbers. */
export async function sendMotorInquiriesToPartner(): Promise<string[]> {
  const id = await motorPartnerId();
  if (!id) return [];
  const open = await prisma.purchaseInquiry.findMany({ where: { kind: "SUBCONTRACT", supplierId: null, status: { in: ["OPEN", "COMPARED"] }, serviceOrder: { mode: "PARTNER_REPAIR" } }, select: { id: true, no: true, serviceOrder: { select: { assets: { select: { asset: { select: { type: true } } } } } } } });
  const mine = open.filter((q) => q.serviceOrder?.assets.length && q.serviceOrder.assets.every((l) => l.asset.type === "MOTOR"));
  if (mine.length) await prisma.purchaseInquiry.updateMany({ where: { id: { in: mine.map((q) => q.id) }, supplierId: null }, data: { supplierId: id } });
  const out = mine.map((q) => q.no);
  // a motor order for partner repair that never had an inquiry written (opened by hand or by an assistant, not routed from
  // the ERTH) gets its PRTH now — only while nothing has been quoted to the customer; one that was cancelled is not written again
  const bare = await prisma.serviceOrder.findMany({ where: { mode: "PARTNER_REPAIR", status: { in: ["RECEIVED", "ASSIGNED", "DIAGNOSING"] }, lockedAt: null, quoteSentAt: null, assets: { some: {} }, inquiries: { none: { kind: "SUBCONTRACT" } } }, select: { no: true, assets: { select: { asset: { select: { type: true } } } } } });
  const desk = bare.length ? await prisma.employee.findFirst({ where: { active: true, role: "MD" }, orderBy: { code: "asc" }, select: { code: true } }) : null;
  for (const o of bare) if (desk && o.assets.every((l) => l.asset.type === "MOTOR")) try { out.push((await createSubcontractInquiry({ no: o.no, actorCode: desk.code, supplierId: id })).no); } catch (e) { console.warn(`[partner] no inquiry for ${o.no}: ${(e as Error).message.slice(0, 120)}`); }
  return out;
}

/**
 * 计划送货 (朱总 2026-12-29): when a machine is received for a partner — a motor, or any order in 合作维修 — the receiver
 * says at once when it goes to the partner, who takes it and in which vehicle (one of the MD's list). Checked before the
 * ERTH is written; kept on the PRTH and printed on it until the hand-over itself is recorded.
 */
export type DeliveryPlan = { at: string; by: string; carrier: string; plannedBy: string; plannedAt: string };
export async function checkDeliveryPlan(v: { at?: string | null; by?: string | null; carrier?: string | null } | null | undefined, ref = ""): Promise<{ at: Date; by: string; carrier: string }> {
  const tail = ref ? `:${ref}` : "";
  const at = v?.at ? new Date(/[zZ]|[+-]\d{2}:?\d{2}$/.test(v.at) ? v.at : `${v.at}${v.at.length === 16 ? ":00" : ""}+07:00`) : null; // the form's local time is Thailand's
  if (!at || Number.isNaN(at.getTime())) throw new Error(`DELIVERY_PLAN_NEEDS_TIME${tail}`);
  const by = v?.by?.trim(); if (!by) throw new Error(`DELIVERY_PLAN_NEEDS_PERSON${tail}`);
  const carrier = v?.carrier?.trim(); const list = await (await import("@/server/pick-list")).pickList("CARRIER");
  if (!carrier || (list.length && !list.includes(carrier))) throw new Error(`DELIVERY_PLAN_NEEDS_VEHICLE${tail}`);
  return { at, by: by.slice(0, 80), carrier: carrier.slice(0, 40) };
}
/** Write the plan on the order's open partner inquiry — written now when the order has none yet. */
export async function planDelivery(input: { orderNo: string; actorCode: string; plan: { at: Date; by: string; carrier: string }; prNo?: string }) {
  const actor = await prisma.employee.findUniqueOrThrow({ where: { code: input.actorCode } });
  let inq = input.prNo ? await prisma.purchaseInquiry.findUnique({ where: { no: input.prNo } }) : await prisma.purchaseInquiry.findFirst({ where: { serviceOrder: { no: input.orderNo }, kind: "SUBCONTRACT", status: { in: ["OPEN", "COMPARED"] } }, orderBy: { createdAt: "desc" } });
  if (!inq) inq = await createSubcontractInquiry({ no: input.orderNo, actorCode: actor.code });
  if (inq.kind !== "SUBCONTRACT") throw new Error(`NOT_A_PARTNER_INQUIRY:${inq.no}`);
  const plan: DeliveryPlan = { at: input.plan.at.toISOString(), by: input.plan.by, carrier: input.plan.carrier, plannedBy: actor.nameLocal || actor.name, plannedAt: new Date().toISOString() };
  await prisma.purchaseInquiry.update({ where: { id: inq.id }, data: { deliveryPlan: plan as unknown as Prisma.InputJsonValue } });
  await audit(actor.id, "DELIVERY_PLANNED", inq.no, { at: plan.at, by: plan.by, carrier: plan.carrier });
  return inq.no;
}

/**
 * PRTH for partner work: one line per machine, carrying only what the partner needs to quote — make, model, S/N,
 * symptom and our INTH findings. No customer name, plant, PO or contact (principle: the partner never meets the customer).
 */
export async function createSubcontractInquiry(input: { no: string; actorCode: string; neededBy?: Date; note?: string; attachments?: AttT[]; /** the partner the inquiry is for (one partner per PRTH) */ supplierId?: string }) {
  let partner = input.supplierId ? await prisma.supplier.findUniqueOrThrow({ where: { id: input.supplierId } }) : null;
  if (partner && !partner.isPartner) throw new Error(`NOT_A_PARTNER:${partner.code ?? partner.name}`);
  const order = await prisma.serviceOrder.findUniqueOrThrow({ where: { no: input.no }, include: { assets: { include: { asset: { include: { model: { include: { series: { include: { brand: true } } } } } } } }, inspections: { where: { draft: false }, orderBy: { inspectedAt: "desc" } } } });
  if (order.mode !== "PARTNER_REPAIR") throw new Error(`NOT_PARTNER_ORDER:${order.no}`);
  // 朱总 2026-12-24 "确保他的门户能够收到所有我们接收的电机询价": a motor inquiry written without a partner goes to the motor partner
  if (!partner && order.assets.length && order.assets.every((l) => l.asset.type === "MOTOR")) { const id = await motorPartnerId(); if (id) partner = await prisma.supplier.findUnique({ where: { id } }); }
  const open = await prisma.purchaseInquiry.findFirst({ where: { serviceOrderId: order.id, kind: "SUBCONTRACT", status: { in: ["OPEN", "COMPARED"] } } });
  if (open) throw new Error(`SUBCONTRACT_INQUIRY_OPEN:${open.no}`);
  const lines = order.assets.map((l) => {
    const a = l.asset, insp = order.inspections.find((i) => i.assetId === a.id);
    const make = makeOf(a);
    const detail = [insp?.symptoms ?? order.reportedSymptom, insp?.findings, insp?.probableCause].filter(Boolean).join(" / ");
    return { description: `Repair ${make} · S/N ${a.serialNumber}${detail ? ` — ${detail}` : ""}`, qty: 1, unit: "set", assetCode: a.code };
  });
  const inq = await createInquiry({ actorCode: input.actorCode, serviceOrderNo: order.no, kind: "SUBCONTRACT", neededBy: input.neededBy, note: input.note, lines, attachments: input.attachments });
  return partner ? prisma.purchaseInquiry.update({ where: { id: inq.id }, data: { supplierId: partner.id } }) : inq;
}

// ───────────── 交接: the machines go to the partner on the PRTH (朱总 2026-11-30) ─────────────
/**
 * 供应商门户 第一步 — 追踪 (朱总 2026-11-30 14:28, decisions 14:36). A motor sent out for repair could not be followed:
 * which machine is with whom, on which paper, since when. The chain is now ATH → ERTH → PRTH → QTTH → 客户 PO → POTH →
 * 交付 (IBTH) and no link may be missing:
 *  · the machines are handed to the partner BEFORE the quote (the partner opens them to quote). The handover is part
 *    of the PRTH — no number of its own: who gave, who took, when, where; per machine the serial number, at least one
 *    photo, the accessories. A machine without an ERTH, a serial number or a photo does not go on it;
 *  · one partner per PRTH (a machine is in one pair of hands): quotes of another supplier are refused on it;
 *  · when the customer has ordered and the POTH is raised from the PRTH, the POTH takes the custody over (the machines
 *    are "sent" on it since the handover) — nothing is carried out twice;
 *  · the partner gives back in as many deliveries as it likes; each is an IBTH whose every machine is tied to its ATH,
 *    ERTH, PRTH and POTH (returnFromPartner). Declined by the customer: back unrepaired on the PRTH, nothing is paid
 *    for the inspection (returnFromHandover);
 *  · the POTH closes when it is paid in full; the warranty — as many days as the customer was promised — runs from then.
 * A handover may carry a past date: the motors already out there are entered the same way.
 */
export type HandoverItem = { assetCode: string; assetId: string; serial: string; erNo: string; photos: AttT[]; accessories: { item: string; qty: number }[]; condition?: string };
export type Handover = { supplierId: string; supplierName: string; deliveredBy: string; receivedBy: string; at: string; place: string; /** 运输方式 (朱总 2026-12-28): how the machines went — one of the MD's list */ carrier?: string; note?: string; sheet?: AttT[]; items: HandoverItem[]; returned?: { assetCode: string; ibNo: string; at: string }[] };
export const HandoverInput = z.object({
  no: z.string(), actorCode: z.string(), supplierId: z.string().min(1, "HANDOVER_NEEDS_PARTNER"),
  deliveredBy: z.string().trim().min(1, "HANDOVER_NEEDS:deliveredBy"), receivedBy: z.string().trim().min(1, "HANDOVER_NEEDS:receivedBy"),
  at: z.coerce.date(), place: z.string().trim().min(1, "HANDOVER_NEEDS:place"), carrier: z.string().trim().max(40).optional(), note: z.string().optional(), sheet: z.array(Att).optional(), neededBy: z.coerce.date().optional(),
  items: z.array(z.object({ assetCode: z.string(), photos: z.array(Att), accessories: z.string().optional(), condition: z.string().optional() })).min(1, "HANDOVER_NEEDS_MACHINE"),
});
/** The ERTH a machine came in on (the latest), or null. */
async function erthOf(assetId: string): Promise<string | null> {
  // a machine's "received" events are also written by the partner's deliveries (IBTH): only the ERTH ones count here
  const evs = await prisma.assetEvent.findMany({ where: { assetId, type: "RECEIVED_WORKSHOP", sourceDocNo: { not: null } }, orderBy: { occurredAt: "desc" }, select: { sourceDocNo: true } });
  return evs.find((e) => /^(TEST-)?ER[A-Z]{2}\d/.test(e.sourceDocNo!))?.sourceDocNo ?? null;
}
export async function handOverToPartner(input: z.input<typeof HandoverInput>) {
  const d = HandoverInput.parse(input);
  const [order, actor, supplier] = await Promise.all([
    prisma.serviceOrder.findUniqueOrThrow({ where: { no: d.no }, include: { assets: { include: { asset: { include: { model: { include: { series: { include: { brand: true } } } } } } } }, inspections: { where: { draft: false }, orderBy: { inspectedAt: "desc" } } } }),
    actorOf(d.actorCode), prisma.supplier.findUniqueOrThrow({ where: { id: d.supplierId } }),
  ]);
  if (order.mode !== "PARTNER_REPAIR") throw new Error(`NOT_PARTNER_ORDER:${order.no}`);
  assertNotLocked(order);
  if (!supplier.isPartner) throw new Error(`NOT_A_PARTNER:${supplier.code ?? supplier.name}`);
  const open = await prisma.purchaseInquiry.findFirst({ where: { serviceOrderId: order.id, kind: "SUBCONTRACT", status: { in: ["OPEN", "COMPARED"] } } });
  // 朱总 2026-12-02 ("推进到给腾辉出询价单"): the inquiry may be written before the machines go — the handover is then
  // entered on that same PRTH (still one PRTH, one partner). An inquiry that already carries a handover, or is another
  // partner's, stays what it is: a machine is in one pair of hands.
  const adopt = open && !open.handover && (!open.supplierId || open.supplierId === supplier.id) ? open : null;
  if (open && !adopt) throw new Error(`SUBCONTRACT_INQUIRY_OPEN:${open.no}`);
  if (d.at.getTime() > Date.now() + 86_400_000) throw new Error("HANDOVER_IN_FUTURE");
  const items: HandoverItem[] = [];
  const intake = await intakeMediaOf(prisma, order.assets.map((a) => a.assetId), order.id);
  for (const it of d.items) {
    const link = order.assets.find((a) => a.asset.code === it.assetCode);
    if (!link) throw new Error(`ASSET_NOT_ON_ORDER:${it.assetCode}`);
    if (items.some((x) => x.assetCode === it.assetCode)) throw new Error(`HANDOVER_TWICE:${it.assetCode}`);
    if (!link.asset.serialNumber?.trim()) throw new Error(`HANDOVER_NEEDS_SERIAL:${it.assetCode}`);
    const erNo = await erthOf(link.assetId);
    if (!erNo) throw new Error(`HANDOVER_NEEDS_ERTH:${it.assetCode}`);
    // 朱总 2026-12-03 "所有合作维修设备，需要带着ERTH的时候的图片出去，一一对应": the machine's own intake photos go
    // with it by themselves; what is photographed at the hand-over is added to them. A machine with neither does not go.
    const photos = uniqueMedia([...(intake.get(link.assetId)?.files ?? []).map((a) => ({ name: a.name, url: a.url, kind: "ER_PHOTO" })), ...it.photos]);
    if (!photos.length) throw new Error(`HANDOVER_NEEDS_PHOTO:${it.assetCode}`);
    items.push({ assetCode: it.assetCode, assetId: link.assetId, serial: link.asset.serialNumber, erNo, photos, accessories: parseAccessories(it.accessories), condition: it.condition?.trim() || undefined });
  }
  const lines = items.map((it) => {
    const a = order.assets.find((x) => x.assetId === it.assetId)!.asset, insp = order.inspections.find((i) => i.assetId === a.id);
    const make = makeOf(a);
    const detail = [insp?.symptoms ?? order.reportedSymptom, insp?.findings, insp?.probableCause].filter(Boolean).join(" / ");
    return { description: `Repair ${make} · S/N ${a.serialNumber}${detail ? ` — ${detail}` : ""}`, qty: 1, unit: "set", assetCode: a.code };
  });
  const papers = [...(d.sheet ?? []), ...items.flatMap((i) => i.photos)];
  const inq = adopt
    ? await prisma.purchaseInquiry.update({ where: { id: adopt.id }, data: { attachments: [...((adopt.attachments as AttT[] | null) ?? []), ...papers] as unknown as Prisma.InputJsonValue, ...(d.neededBy ? { neededBy: d.neededBy } : {}) } })
    : await createInquiry({ actorCode: d.actorCode, serviceOrderNo: order.no, kind: "SUBCONTRACT", neededBy: d.neededBy, note: d.note, lines, attachments: papers });
  const handover: Handover = { supplierId: supplier.id, supplierName: supplier.name, deliveredBy: d.deliveredBy, receivedBy: d.receivedBy, at: d.at.toISOString(), place: d.place, carrier: d.carrier || undefined, note: d.note?.trim() || undefined, sheet: d.sheet, items };
  await prisma.$transaction(async (tx) => {
    await tx.purchaseInquiry.update({ where: { id: inq.id }, data: { supplierId: supplier.id, handover: handover as unknown as Prisma.InputJsonValue } });
    for (const it of items) await tx.assetEvent.create({ data: { assetId: it.assetId, type: "STATUS_CHANGED", actorId: actor.id, serviceOrderId: order.id, sourceDocNo: inq.no, occurredAt: d.at, summary: `交给合作伙伴 ${supplier.code ?? supplier.name} · ${inq.no} · ${d.receivedBy}`, attachments: it.photos as unknown as Prisma.InputJsonValue, payload: { custody: "AT_PARTNER", inquiry: inq.no, receiving: it.erNo, supplier: supplier.code, deliveredBy: d.deliveredBy, receivedBy: d.receivedBy, place: d.place, accessories: it.accessories } as unknown as Prisma.InputJsonValue } });
    await audit(actor.id, "PARTNER_HANDOVER", inq.no, { order: order.no, supplier: supplier.code, machines: items.map((i) => i.assetCode), at: handover.at, place: d.place }, tx);
  });
  return { no: inq.no, machines: items.length };
}
/** The handover a machine went out on, for this order: the PRTH and its item. */
export async function handoverOf(orderId: string, assetId: string) {
  const inqs = await prisma.purchaseInquiry.findMany({ where: { serviceOrderId: orderId, kind: "SUBCONTRACT", status: { not: "CANCELLED" }, handover: { not: Prisma.AnyNull } }, orderBy: { createdAt: "desc" }, select: { id: true, no: true, handover: true } });
  for (const q of inqs) { const h = q.handover as unknown as Handover; const item = h.items.find((i) => i.assetId === assetId); if (item) return { inquiry: q, handover: h, item }; }
  return null;
}

/**
 * 客户不接受报价 (朱总 2026-11-30: 拆检费不付): the partner gives the machines back as they are, on the PRTH they went out
 * on — an IBTH tied to ATH, ERTH and PRTH, with no POTH and nothing owed.
 */
export async function returnFromHandover(input: { inquiryNo: string; actorCode: string; assetCodes: string[]; partnerSigned?: string; movedAt?: Date; note?: string; attachments?: AttT[] }) {
  const [inq, actor] = await Promise.all([prisma.purchaseInquiry.findUniqueOrThrow({ where: { no: input.inquiryNo }, include: { serviceOrder: true, orders: { where: { status: { not: "CANCELLED" } }, select: { no: true } } } }), actorOf(input.actorCode)]);
  const h = inq.handover as unknown as Handover | null;
  if (!h || !inq.serviceOrder) throw new Error(`NO_HANDOVER:${inq.no}`);
  if (inq.orders.length) throw new Error(`RETURN_ON_POTH:${inq.orders[0].no}`); // once ordered, the machines come back on the POTH
  const back = h.returned ?? [];
  const take = [...new Set(input.assetCodes)];
  if (!take.length) throw new Error("HANDOVER_NEEDS_MACHINE");
  for (const c of take) { if (!h.items.some((i) => i.assetCode === c)) throw new Error(`ASSET_NOT_ON_ORDER:${c}`); if (back.some((b) => b.assetCode === c)) throw new Error(`ALREADY_RETURNED:${c}`); }
  const order = inq.serviceOrder, at = input.movedAt ?? new Date();
  return prisma.$transaction(async (tx) => {
    const no = await allocateNumber(tx, { prefix: "IB", createdByEmployeeCode: actor.code, entityId: inq.entityId, date: input.movedAt });
    for (const [i, c] of take.entries()) {
      const it = h.items.find((x) => x.assetCode === c)!;
      await tx.stockMovement.create({ data: { no, lineNo: i + 1, direction: "IN", kind: "SUBCONTRACT_RETURN", qty: 1, assetId: it.assetId, serviceOrderId: order.id, movedAt: input.movedAt, byName: actor.name, accessories: it.accessories as unknown as Prisma.InputJsonValue, attachments: input.attachments as Prisma.InputJsonValue | undefined, counterpartySigned: input.partnerSigned, refNo: inq.no, oldPartDisposition: "returned unrepaired" } });
      await tx.assetEvent.create({ data: { assetId: it.assetId, type: "RECEIVED_WORKSHOP", actorId: actor.id, serviceOrderId: order.id, sourceDocNo: no, occurredAt: input.movedAt, summary: `未修退回 ${inq.no}`, payload: { custody: "RETURNED", inquiry: inq.no, receiving: it.erNo, unrepaired: true, note: input.note } as unknown as Prisma.InputJsonValue } });
    }
    await tx.document.create({ data: { no, type: "IB", entityId: inq.entityId, countryCode: no.slice(2, 4), customerId: order.customerId, serviceOrderId: order.id, createdById: actor.id, templateCode: "29", issuedAt: input.movedAt } });
    const returned = [...back, ...take.map((c) => ({ assetCode: c, ibNo: no, at: at.toISOString() }))];
    await tx.purchaseInquiry.update({ where: { id: inq.id }, data: { handover: { ...h, returned } as unknown as Prisma.InputJsonValue, ...(returned.length >= h.items.length ? { status: "CANCELLED" as const } : {}) } });
    await audit(actor.id, "PARTNER_RETURN_UNREPAIRED", no, { inquiry: inq.no, machines: take }, tx);
    return { no };
  });
}

/**
 * 在供应商处的设备: every machine that is with a partner now — handed over on a PRTH and not back yet, or sent on a POTH
 * (the first time, for rework, under warranty) and not returned. One row per machine with the papers it hangs on.
 */
export async function machinesAtPartners(scope: Prisma.ServiceOrderWhereInput = {}) {
  const inqs = await prisma.purchaseInquiry.findMany({ where: { kind: "SUBCONTRACT", handover: { not: Prisma.AnyNull }, serviceOrder: { is: scope } }, orderBy: { createdAt: "asc" },
    include: { serviceOrder: { select: { no: true, status: true } }, orders: { where: { status: { not: "CANCELLED" } }, include: { milestones: { orderBy: { at: "asc" }, select: { assetId: true, stage: true, at: true } } } } } });
  const rows: { assetCode: string; serial: string; supplierName: string; orderNo: string; erNo: string; prNo: string; poNo: string | null; since: Date; days: number; state: "AT_PARTNER" | "WARRANTY" ; lastStage: string | null; expectedAt: Date | null }[] = [];
  for (const q of inqs) {
    const h = q.handover as unknown as Handover, po = q.orders[0];
    for (const it of h.items) {
      if (h.returned?.some((b) => b.assetCode === it.assetCode)) continue;
      const ms = po?.milestones.filter((m) => m.assetId === it.assetId) ?? [];
      const state = po ? custodyOf(ms.map((m) => m.stage as PartnerStageKind)) : "AT_PARTNER";
      if (state !== "AT_PARTNER") continue;
      const sent = [...ms].reverse().find((m) => m.stage === "SENT");
      const since = sent?.at ?? new Date(h.at);
      rows.push({ assetCode: it.assetCode, serial: it.serial, supplierName: h.supplierName, orderNo: q.serviceOrder?.no ?? "", erNo: it.erNo, prNo: q.no, poNo: po?.no ?? null, since, days: Math.max(0, Math.floor((Date.now() - since.getTime()) / 86_400_000)), state: po?.closedAt ? "WARRANTY" : "AT_PARTNER", lastStage: ms.at(-1)?.stage ?? null, expectedAt: po?.expectedAt ?? null });
    }
  }
  return rows.sort((a, b) => b.days - a.days);
}

// ───────────── custody: 外送 OBTH · 返回 IBTH ─────────────

async function poForCustody(poNo: string) {
  const po = await prisma.purchaseOrder.findUniqueOrThrow({ where: { no: poNo }, include: { serviceOrder: { include: { assets: { include: { asset: true } } } }, supplier: true, milestones: { orderBy: { at: "asc" } } } });
  if (po.kind !== "SUBCONTRACT") throw new Error(`NOT_SUBCONTRACT_PO:${po.no}`);
  if (po.status === "CANCELLED") throw new Error(`PO_CLOSED:${po.no}`);
  if (!po.serviceOrder) throw new Error(`PO_WITHOUT_ORDER:${po.no}`);
  assertNotLocked(po.serviceOrder);
  return po as typeof po & { serviceOrder: NonNullable<typeof po.serviceOrder> };
}

function assetStages(po: { milestones: { assetId: string | null; stage: string }[] }, assetId: string): PartnerStageKind[] {
  return po.milestones.filter((m) => m.assetId === assetId).map((m) => m.stage as PartnerStageKind);
}

/** Where one machine of the order is in the partner cycle, across all of the order's subcontract POTHs. */
export async function custodyForOrder(no: string) {
  const order = await prisma.serviceOrder.findUniqueOrThrow({ where: { no }, include: { assets: { include: { asset: true } } } });
  const ms = await prisma.subcontractMilestone.findMany({ where: { purchaseOrder: { serviceOrderId: order.id } }, orderBy: { at: "asc" }, select: { assetId: true, stage: true } });
  return order.assets.map((a) => ({ assetId: a.assetId, code: a.asset.code, state: custodyOf(ms.filter((m) => m.assetId === a.assetId).map((m) => m.stage as PartnerStageKind)) }));
}

export const DispatchInput = z.object({
  poNo: z.string(), actorCode: z.string(), assetCode: z.string(),
  accessories: z.string().optional(), /// one per line "item × qty" — checked back on the return
  condition: z.string().optional(), carriedBy: z.string().optional(), partnerSigned: z.string().optional(),
  movedAt: z.coerce.date().optional(), attachments: z.array(Att).optional(),
});

/** 整机外送: OBTH of kind SUBCONTRACT_OUT, printed as 外送维修单 (template 28). Parts stock is untouched. */
export async function dispatchToPartner(input: z.input<typeof DispatchInput>) {
  const d = DispatchInput.parse(input);
  const [po, actor] = await Promise.all([poForCustody(d.poNo), actorOf(d.actorCode)]);
  if (!po.approvedAt) throw new Error(`PO_NOT_APPROVED:${po.no}`); // 所有 PO 先经 MD 批准 (2026-11-17)
  const link = po.serviceOrder.assets.find((a) => a.asset.code === d.assetCode);
  if (!link) throw new Error(`ASSET_NOT_ON_ORDER:${d.assetCode}`);
  const state = custodyOf(assetStages(po, link.assetId));
  if (state === "AT_PARTNER") throw new Error(`ALREADY_AT_PARTNER:${d.assetCode}`);
  if (state === "RETURNED") throw new Error(`RETEST_FIRST:${d.assetCode}`);
  if (state === "PASSED") throw new Error(`ALREADY_PASSED:${d.assetCode}`);
  const accessories = parseAccessories(d.accessories);
  return prisma.$transaction(async (tx) => {
    const no = await allocateNumber(tx, { prefix: "OB", createdByEmployeeCode: actor.code, entityId: po.entityId, date: d.movedAt });
    await tx.stockMovement.create({ data: { no, lineNo: 1, direction: "OUT", kind: "SUBCONTRACT_OUT", qty: 1, assetId: link.assetId, serviceOrderId: po.serviceOrder.id, purchaseOrderId: po.id, movedAt: d.movedAt, byName: d.carriedBy ?? actor.name, accessories: accessories as unknown as Prisma.InputJsonValue, attachments: d.attachments as Prisma.InputJsonValue | undefined, counterpartySigned: d.partnerSigned } });
    await tx.document.create({ data: { no, type: "OB", entityId: po.entityId, countryCode: no.slice(2, 4), customerId: po.serviceOrder.customerId, serviceOrderId: po.serviceOrder.id, createdById: actor.id, templateCode: "28", issuedAt: d.movedAt } });
    await tx.subcontractMilestone.create({ data: { purchaseOrderId: po.id, assetId: link.assetId, stage: "SENT", at: d.movedAt ?? new Date(), note: d.condition, attachments: d.attachments as Prisma.InputJsonValue | undefined, sourceDocNo: no, byId: actor.id } });
    if (po.status === "DRAFT") await tx.purchaseOrder.update({ where: { id: po.id }, data: { status: "SENT" } });
    const work = po.serviceOrder.kind === "OVERHAUL" ? "OVERHAUL" : "REPAIR"; // the machine is under repair while at the partner, as with an RPTH in-house
    if (link.asset.status !== work && canTransitionAsset(link.asset.status, work)) await tx.asset.update({ where: { id: link.assetId }, data: { status: work } });
    await tx.assetEvent.create({ data: { assetId: link.assetId, type: "STATUS_CHANGED", actorId: actor.id, serviceOrderId: po.serviceOrder.id, sourceDocNo: no, occurredAt: d.movedAt, summary: `外送 ${po.no}${accessories.length ? ` · ${accessories.length} accessories` : ""}`, payload: { custody: "AT_PARTNER", purchaseOrder: po.no, supplier: po.supplier.code, accessories } as unknown as Prisma.InputJsonValue } });
    return { no };
  });
}

export const MilestoneInput = z.object({
  poNo: z.string(), actorCode: z.string(), assetCode: z.string(),
  stage: z.enum(["ARRIVED", "DISASSEMBLED", "REPAIRING", "TESTING", "COMPLETED"]),
  at: z.coerce.date().optional(), note: z.string().optional(), attachments: z.array(Att).optional(),
});

/** SRM progress while the machine is at the partner — internal only (never on the portal or a customer document). */
export async function addMilestone(input: z.input<typeof MilestoneInput>) {
  const d = MilestoneInput.parse(input);
  const [po, actor] = await Promise.all([poForCustody(d.poNo), actorOf(d.actorCode)]);
  const link = po.serviceOrder.assets.find((a) => a.asset.code === d.assetCode);
  if (!link) throw new Error(`ASSET_NOT_ON_ORDER:${d.assetCode}`);
  if (custodyOf(assetStages(po, link.assetId)) !== "AT_PARTNER") throw new Error(`NOT_AT_PARTNER:${d.assetCode}`);
  if (!MANUAL_STAGES.includes(d.stage)) throw new Error(`STAGE_NOT_MANUAL:${d.stage}`);
  // 供应商验收由销售负责 (朱总 2026-12-22): a 完成 typed by the MD or a sales person is their own verdict; typed by anyone else it waits for sales like the partner's own
  const salesOwn = d.stage === "COMPLETED" && (hasRole(actor, "MD") || hasRole(actor, "SALES"));
  const made = await prisma.subcontractMilestone.create({ data: { purchaseOrderId: po.id, assetId: link.assetId, stage: d.stage, at: d.at ?? new Date(), note: d.note, attachments: d.attachments as Prisma.InputJsonValue | undefined, byId: actor.id, ...(salesOwn ? { checkResult: "OK", checkedAt: new Date(), checkedBy: actor.code } : {}) } });
  // 完成 entered by a colleague on the partner's word counts as the partner's own (流程简化 §5.2): the order is made ready the same way
  const ready = d.stage === "COMPLETED" ? await (await import("@/server/partner-flow")).readyIfAllDone(po.no).catch(() => null) : null;
  return Object.assign(made, { ready });
}

export const ReturnInput = z.object({
  poNo: z.string(), actorCode: z.string(), assetCode: z.string().optional(),
  assetCodes: z.array(z.string()).optional(), /// 分批交付 (朱总 2026-11-30): several machines of the POTH come back on one delivery
  returned: z.string().optional(), /// accessories back, one per line "item × qty"; omitted = everything that went out (one machine only)
  shortAccepted: z.string().optional(), /// why we accept a missing accessory (MD/engineer note) — otherwise a shortage refuses the return
  partnerSigned: z.string().optional(), movedAt: z.coerce.date().optional(), note: z.string().optional(), attachments: z.array(Att).optional(),
});

/**
 * 我方取回: IBTH of kind SUBCONTRACT_RETURN (template 29). One delivery of the partner — one machine or several of the
 * POTH; the partner may deliver in as many batches as it likes. 每个交付单必须与 ATH、ERTH、PRTH 结合 (朱总 2026-11-30):
 * a machine comes back only tied to the ERTH it came in on and the PRTH (or, before 2026-11-30, the 外送 OBTH) it went
 * out on — a machine without them is refused, so none can come back unaccounted for. Accessories are checked back.
 */
export async function returnFromPartner(input: z.input<typeof ReturnInput>) {
  const d = ReturnInput.parse(input);
  const [po, actor] = await Promise.all([poForCustody(d.poNo), actorOf(d.actorCode)]);
  const codes = [...new Set([...(d.assetCodes ?? []), ...(d.assetCode ? [d.assetCode] : [])])];
  if (!codes.length) throw new Error("HANDOVER_NEEDS_MACHINE");
  const rows: { link: (typeof po.serviceOrder.assets)[number]; ref: string; erNo: string; sent: { item: string; qty: number }[]; back: { item: string; qty: number }[]; missing: { item: string; qty: number }[] }[] = [];
  for (const code of codes) {
    const link = po.serviceOrder.assets.find((a) => a.asset.code === code);
    if (!link) throw new Error(`ASSET_NOT_ON_ORDER:${code}`);
    if (custodyOf(assetStages(po, link.assetId)) !== "AT_PARTNER") throw new Error(`NOT_AT_PARTNER:${code}`);
    const out = await prisma.stockMovement.findFirst({ where: { purchaseOrderId: po.id, assetId: link.assetId, kind: "SUBCONTRACT_OUT" }, orderBy: { movedAt: "desc" } });
    const ho = await handoverOf(po.serviceOrder.id, link.assetId);
    if (!out && !ho) throw new Error(`CHAIN_BROKEN:${code}:PRTH`); // went out on no paper we know
    const erNo = ho?.item.erNo ?? (await erthOf(link.assetId));
    if (!erNo) throw new Error(`CHAIN_BROKEN:${code}:ERTH`);
    const sent = out ? ((out.accessories as { item: string; qty: number }[] | null) ?? []) : ho!.item.accessories;
    const back = d.returned !== undefined && codes.length === 1 ? parseAccessories(d.returned) : sent;
    rows.push({ link, ref: out?.no ?? ho!.inquiry.no, erNo, sent, back, missing: missingAccessories(sent, back) });
  }
  const short = rows.flatMap((r) => r.missing);
  if (short.length && !d.shortAccepted?.trim()) throw new Error(`ACCESSORIES_MISSING:${short.map((m) => `${m.item}×${m.qty}`).join(",")}`);
  const inq = po.inquiryId ? await prisma.purchaseInquiry.findUnique({ where: { id: po.inquiryId }, select: { no: true } }) : null;
  return prisma.$transaction(async (tx) => {
    const no = await allocateNumber(tx, { prefix: "IB", createdByEmployeeCode: actor.code, entityId: po.entityId, date: d.movedAt });
    for (const [i, r] of rows.entries()) {
      await tx.stockMovement.create({ data: { no, lineNo: i + 1, direction: "IN", kind: "SUBCONTRACT_RETURN", qty: 1, assetId: r.link.assetId, serviceOrderId: po.serviceOrder.id, purchaseOrderId: po.id, movedAt: d.movedAt, byName: actor.name, accessories: r.back as unknown as Prisma.InputJsonValue, attachments: d.attachments as Prisma.InputJsonValue | undefined, counterpartySigned: d.partnerSigned, refNo: r.ref, oldPartDisposition: r.missing.length ? `short accepted: ${d.shortAccepted}` : undefined } });
      await tx.subcontractMilestone.create({ data: { purchaseOrderId: po.id, assetId: r.link.assetId, stage: "RETURNED", at: d.movedAt ?? new Date(), note: [d.note, r.missing.length ? `missing ${r.missing.map((m) => `${m.item}×${m.qty}`).join(", ")} — ${d.shortAccepted}` : ""].filter(Boolean).join(" · ") || undefined, attachments: d.attachments as Prisma.InputJsonValue | undefined, sourceDocNo: no, byId: actor.id } });
      await tx.assetEvent.create({ data: { assetId: r.link.assetId, type: "RECEIVED_WORKSHOP", actorId: actor.id, serviceOrderId: po.serviceOrder.id, sourceDocNo: no, occurredAt: d.movedAt, summary: `返回 ${po.no}${r.missing.length ? ` · missing ${r.missing.length}` : ""}`, payload: { custody: "RETURNED", purchaseOrder: po.no, inquiry: inq?.no, receiving: r.erNo, dispatch: r.ref, missing: r.missing } as unknown as Prisma.InputJsonValue } });
    }
    await tx.document.create({ data: { no, type: "IB", entityId: po.entityId, countryCode: no.slice(2, 4), customerId: po.serviceOrder.customerId, serviceOrderId: po.serviceOrder.id, createdById: actor.id, templateCode: "29", issuedAt: d.movedAt } });
    const others = await tx.subcontractMilestone.findMany({ where: { purchaseOrderId: po.id }, orderBy: { at: "asc" }, select: { assetId: true, stage: true } });
    const allBack = po.serviceOrder.assets.every((a) => { const st = custodyOf(others.filter((m) => m.assetId === a.assetId).map((m) => m.stage as PartnerStageKind)); return st !== "AT_PARTNER"; });
    if (allBack) await tx.purchaseOrder.update({ where: { id: po.id }, data: { status: "RECEIVED" } });
    return { no, missing: short, machines: rows.map((r) => ({ assetCode: r.link.asset.code, erNo: r.erNo, prNo: inq?.no ?? null, ref: r.ref })) };
  });
}

/**
 * Our own retest after the machine is back. Pass → the machine moves to testing/acceptance and, when every machine of
 * the order passed, the order waits for the customer's acceptance; the ALM record gets partner, plan and warranty.
 * Fail → back to the partner under the POTH warranty (a new 外送 OBTH, no extra charge).
 */
export async function recordRetest(input: { poNo: string; actorCode: string; assetCode: string; passed: boolean; note?: string; attachments?: AttT[] }) {
  const [po, actor] = await Promise.all([poForCustody(input.poNo), actorOf(input.actorCode)]);
  const link = po.serviceOrder.assets.find((a) => a.asset.code === input.assetCode);
  if (!link) throw new Error(`ASSET_NOT_ON_ORDER:${input.assetCode}`);
  if (custodyOf(assetStages(po, link.assetId)) !== "RETURNED") throw new Error(`NOT_RETURNED:${input.assetCode}`);
  if (!input.passed && !input.note?.trim()) throw new Error("RETEST_FAIL_NOTE_REQUIRED");
  return prisma.$transaction(async (tx) => {
    await tx.subcontractMilestone.create({ data: { purchaseOrderId: po.id, assetId: link.assetId, stage: input.passed ? "RETEST_PASSED" : "RETEST_FAILED", note: input.note, attachments: input.attachments as Prisma.InputJsonValue | undefined, byId: actor.id } });
    if (!input.passed) {
      await tx.purchaseOrder.update({ where: { id: po.id }, data: { status: "SENT" } }); // rework under warranty
      await tx.assetEvent.create({ data: { assetId: link.assetId, type: "TESTED", actorId: actor.id, serviceOrderId: po.serviceOrder.id, sourceDocNo: po.no, summary: `retest FAILED · ${input.note}`, payload: { retest: "FAILED", purchaseOrder: po.no, note: input.note } as Prisma.InputJsonValue } });
      return { passed: false };
    }
    const completed = po.milestones.filter((m) => m.assetId === link.assetId && m.stage === "COMPLETED").at(-1);
    await tx.assetEvent.create({ data: { assetId: link.assetId, type: "REPAIRED", actorId: actor.id, serviceOrderId: po.serviceOrder.id, sourceDocNo: po.no,
      summary: `合作维修 ${po.supplier.code ?? po.supplier.name} · ${po.no}${po.warrantyDays != null ? ` · warranty ${po.warrantyDays} d` : ""}`,
      payload: { partner: po.supplier.code, partnerName: po.supplier.name, purchaseOrder: po.no, scope: po.scope, warrantyDays: po.warrantyDays, partnerReport: completed?.note, retest: "PASSED", note: input.note } as Prisma.InputJsonValue } });
    const asset = await tx.asset.findUniqueOrThrow({ where: { id: link.assetId } });
    if (asset.status !== "ACCEPTANCE" && canTransitionAsset(asset.status, "ACCEPTANCE")) await tx.asset.update({ where: { id: asset.id }, data: { status: "ACCEPTANCE" } });
    const ms = await tx.subcontractMilestone.findMany({ where: { purchaseOrder: { serviceOrderId: po.serviceOrder.id } }, orderBy: { at: "asc" }, select: { assetId: true, stage: true } });
    const allPassed = po.serviceOrder.assets.every((a) => custodyOf(ms.filter((m) => m.assetId === a.assetId).map((m) => m.stage as PartnerStageKind)) === "PASSED");
    if (allPassed) await progressOrder(tx, po.serviceOrder, "ACCEPTANCE_PENDING", actor.id, po.no);
    return { passed: true, orderReady: allPassed };
  });
}

/** DNTH may go out for a partner order only when the partner has finished every machine (完成), or our own retest passed. */
export async function partnerDeliveryBlockers(orderId: string): Promise<string[]> {
  const order = await prisma.serviceOrder.findUniqueOrThrow({ where: { id: orderId }, include: { assets: { include: { asset: { select: { code: true } } } } } });
  if (order.mode !== "PARTNER_REPAIR") return [];
  const ms = await prisma.subcontractMilestone.findMany({ where: { purchaseOrder: { serviceOrderId: order.id } }, orderBy: { at: "asc" }, select: { assetId: true, stage: true } });
  // 我方不复测 (朱总 2026-12-19, 开发说明 §10 Q2): the partner's 完成 — with its test report or video — is what lets the machine go; a retest we did ourselves still counts
  const { partnerDone } = await import("@/server/partner-flow");
  return order.assets.filter((a) => !partnerDone(ms.filter((m) => m.assetId === a.assetId).map((m) => m.stage))).map((a) => a.asset.code);
}

// ───────────── changes: 追加费用 / 工期变更 ─────────────

export const RevisionInput = z.object({
  poNo: z.string(), actorCode: z.string(), reason: z.string().min(1, "REVISION_REASON_REQUIRED"),
  lines: z.array(z.object({ description: z.string().min(1), qty: z.number().positive(), unit: z.string().default("set"), unitPrice: z.number().min(0) })).optional(),
  expectedAt: z.coerce.date().optional(),
  customerConsent: z.string().optional(), /// the customer's written OK, verbatim reference (e-mail date, signed change form)
  attachments: z.array(Att).optional(),
});

/** 变更 POTH: same number, version +1. More cost or a later date needs the customer's written consent first; the new cost flows into the QTTH margin. */
export async function revisePurchaseOrder(input: z.input<typeof RevisionInput>) {
  await actorWith(input.actorCode, can.purchase); // 统一角色权限表
  const d = RevisionInput.parse(input);
  const [po, actor] = await Promise.all([prisma.purchaseOrder.findUniqueOrThrow({ where: { no: d.poNo }, include: { serviceOrder: true } }), actorOf(d.actorCode)]);
  if (po.kind !== "SUBCONTRACT") throw new Error(`NOT_SUBCONTRACT_PO:${po.no}`);
  if (po.status === "CANCELLED") throw new Error(`PO_CLOSED:${po.no}`);
  if (po.serviceOrder) assertNotLocked(po.serviceOrder);
  const oldLines = po.lines as { lineNo: number; description: string; qty: number; unit: string; unitPrice: number; amount: number; partSku?: string; vendorPartNo?: string; receivedQty?: number }[];
  const newLines = d.lines ? d.lines.map((l, i) => ({ lineNo: i + 1, ...l, amount: round2(l.qty * l.unitPrice), receivedQty: 0 })) : oldLines;
  const subtotal = round2(newLines.reduce((s, l) => s + l.amount, 0));
  const expectedAt = d.expectedAt ?? po.expectedAt;
  if (revisionNeedsConsent({ subtotal: Number(po.subtotal), expectedAt: po.expectedAt }, { subtotal, expectedAt }) && !d.customerConsent?.trim()) throw new Error("CUSTOMER_CONSENT_REQUIRED");
  const vatAmount = round2(subtotal * Number(po.vatRate)), total = round2(subtotal + vatAmount);
  const rev = { version: po.version + 1, at: new Date().toISOString(), by: actor.code, reason: d.reason, subtotalFrom: Number(po.subtotal), subtotalTo: subtotal, expectedFrom: po.expectedAt?.toISOString() ?? null, expectedTo: expectedAt?.toISOString() ?? null, customerConsent: d.customerConsent ?? null, attachments: d.attachments ?? [] };
  return prisma.$transaction(async (tx) => {
    const u = await tx.purchaseOrder.update({ where: { id: po.id }, data: { lines: newLines as unknown as Prisma.InputJsonValue, subtotal, vatAmount, total, totalCny: po.fxRateToCny ? round2(total * Number(po.fxRateToCny)) : undefined, expectedAt, version: po.version + 1, revisions: [...((po.revisions as unknown[] | null) ?? []), rev] as Prisma.InputJsonValue } });
    if (po.serviceOrder && subtotal !== Number(po.subtotal)) {
      // the POTH is the cost now: spread the change over the order's machines in proportion to the old POTH lines
      const order = await tx.serviceOrder.findUniqueOrThrow({ where: { id: po.serviceOrder.id }, include: { lines: { orderBy: { lineNo: "asc" } }, assets: { include: { asset: true } } } });
      const factor = Number(po.subtotal) > 0 ? subtotal / Number(po.subtotal) : 1;
      for (const a of order.assets) {
        const target = order.lines.find((l) => l.assetCode === a.asset.code && l.unitCost != null);
        if (target) await tx.quoteLine.update({ where: { id: target.id }, data: { unitCost: round2(Number(target.unitCost) * factor) } });
      }
      await recomputeMargin(tx, order.id, actor.id, po.no);
    }
    return u;
  });
}

// ───────────── 合作伙伴评价 ─────────────

const Score = z.number().int().min(1).max(5);
export const RatingInput = z.object({ poNo: z.string(), actorCode: z.string(), quality: Score, onTime: Score, price: Score, cooperation: Score, note: z.string().optional() });

/** One rating per subcontract POTH (re-rating replaces it); the average ranks the partner in recommendPartners. */
export async function rateSupplier(input: z.input<typeof RatingInput>) {
  const d = RatingInput.parse(input);
  const [po, actor] = await Promise.all([prisma.purchaseOrder.findUniqueOrThrow({ where: { no: d.poNo } }), actorOf(d.actorCode)]);
  const data = { supplierId: po.supplierId, quality: d.quality, onTime: d.onTime, price: d.price, cooperation: d.cooperation, note: d.note, byId: actor.id };
  return prisma.supplierRating.upsert({ where: { purchaseOrderId: po.id }, create: { ...data, purchaseOrderId: po.id }, update: data });
}

// ───────────── 应付 — supplier invoices and payment ─────────────

export const SupplierInvoiceInput = z.object({
  poNo: z.string(), actorCode: z.string(), invoiceNo: z.string().min(1), invoiceDate: z.coerce.date(),
  subtotal: z.number().positive(), vatAmount: z.number().min(0).optional(), whtRate: z.number().min(0).max(1).optional(),
  attachments: z.array(Att).optional(),
});

/**
 * Register a supplier's invoice against its POTH. Checked against the POTH (not above its subtotal) and, for partner
 * work, against our retest (not before it passed). Due date from the supplier's terms; WHT 3 % on a Thai partner's repair.
 */
export async function registerSupplierInvoice(input: z.input<typeof SupplierInvoiceInput>) {
  await actorWith(input.actorCode, can.finance); // 统一角色权限表
  const d = SupplierInvoiceInput.parse(input);
  const [po, actor] = await Promise.all([prisma.purchaseOrder.findUniqueOrThrow({ where: { no: d.poNo }, include: { supplier: true, milestones: true, invoices: { where: { status: { not: "CANCELLED" }, accrued: false } } } }), actorOf(d.actorCode)]);
  if (po.status === "CANCELLED") throw new Error(`PO_CLOSED:${po.no}`);
  const already = po.invoices.reduce((s, i) => s + Number(i.subtotal), 0);
  if (round2(already + d.subtotal) > Number(po.subtotal) + 0.01) throw new Error(`INVOICE_EXCEEDS_PO:${round2(already + d.subtotal)}>${Number(po.subtotal)}`);
  if (po.kind === "SUBCONTRACT" && !po.milestones.some((m) => m.stage === "RETEST_PASSED")) throw new Error(`NOT_ACCEPTED_YET:${po.no}`);
  // 付款不要太随意 (朱总 2026-11-30): part deliveries may be invoiced as they pass our retest, but the invoice that
  // completes the POTH waits until every machine of it is back and has passed
  if (po.kind === "SUBCONTRACT" && round2(already + d.subtotal) >= Number(po.subtotal) - 0.01) {
    const out = await machinesOutstanding(po.id);
    if (out.length) throw new Error(`LAST_INVOICE_WAITS:${out.join(",")}`);
  }
  if (po.kind === "PARTS" && receivedValue(po.lines) <= 0) throw new Error(`NOT_RECEIVED_YET:${po.no}`);
  const vatAmount = d.vatAmount ?? round2(d.subtotal * Number(po.vatRate));
  const whtRate = d.whtRate ?? whtRateFor(po.supplier.countryCode, po.kind);
  const whtAmount = round2(d.subtotal * whtRate), total = round2(d.subtotal + vatAmount);
  // 三单匹配 (POTH, 入库, 发票): the invoice against what has been received and not yet invoiced
  const matchDiff = po.kind === "PARTS" ? round2(d.subtotal - (receivedValue(po.lines) - already)) : null;
  const inv = await prisma.supplierInvoice.create({ data: { entityId: po.entityId, supplierId: po.supplierId, purchaseOrderId: po.id, invoiceNo: d.invoiceNo.trim(), invoiceDate: d.invoiceDate, currency: po.currency, subtotal: d.subtotal, vatAmount, total, whtRate, whtAmount, payable: round2(total - whtAmount), matchDiff, dueDate: payableDueDate(d.invoiceDate, po.supplier.paymentMode, po.supplier.paymentDays), attachments: d.attachments as Prisma.InputJsonValue | undefined, createdById: actor.id } });
  await audit(actor.id, "SUPPLIER_INVOICE", inv.invoiceNo, { po: po.no, subtotal: d.subtotal, matchDiff });
  if (po.kind === "PARTS") await syncAccrual(po.id);
  return inv;
}

/** The machines of a partner POTH that are not back and passed yet. */
export async function machinesOutstanding(poId: string, db: Prisma.TransactionClient | typeof prisma = prisma): Promise<string[]> {
  const po = await db.purchaseOrder.findUniqueOrThrow({ where: { id: poId }, select: { serviceOrderId: true, inquiryId: true, milestones: { orderBy: { at: "asc" }, select: { assetId: true, stage: true } } } });
  const inq = po.inquiryId ? await db.purchaseInquiry.findUnique({ where: { id: po.inquiryId }, select: { handover: true } }) : null;
  const h = inq?.handover as unknown as Handover | null;
  const assets = h ? h.items.map((i) => ({ assetId: i.assetId, code: i.assetCode })) : po.serviceOrderId ? (await db.serviceOrderAsset.findMany({ where: { serviceOrderId: po.serviceOrderId }, include: { asset: { select: { code: true } } } })).map((a) => ({ assetId: a.assetId, code: a.asset.code })) : [];
  return assets.filter((a) => custodyOf(po.milestones.filter((m) => m.assetId === a.assetId).map((m) => m.stage as PartnerStageKind)) !== "PASSED").map((a) => a.code);
}
/**
 * POTH 以付款完毕为关闭节点，同时开始质保期 (朱总 2026-11-30). Called when a payment is confirmed: a partner POTH whose
 * invoices cover it and are all paid, with every machine back and passed, closes now; the warranty runs from now for
 * as many days as the customer was promised (背靠背 — 90 when nothing was written) and is written on each machine.
 */
export async function closePurchaseOrderIfPaid(tx: Prisma.TransactionClient, poId: string, actorId: string): Promise<Date | null> {
  const po = await tx.purchaseOrder.findUniqueOrThrow({ where: { id: poId }, include: { invoices: { where: { status: { not: "CANCELLED" }, accrued: false } }, supplier: { select: { code: true, name: true } } } });
  if (po.kind !== "SUBCONTRACT" || po.closedAt || po.status === "CANCELLED") return null;
  if (!po.invoices.length || po.invoices.some((i) => i.status !== "PAID") || po.invoices.reduce((s, i) => s + Number(i.subtotal), 0) < Number(po.subtotal) - 0.01) return null;
  if ((await machinesOutstanding(po.id, tx)).length) return null;
  const now = new Date(), days = po.warrantyDays ?? 90, until = new Date(now.getTime() + days * 86_400_000);
  await tx.purchaseOrder.update({ where: { id: po.id }, data: { closedAt: now, warrantyUntil: until } });
  const ms = await tx.subcontractMilestone.findMany({ where: { purchaseOrderId: po.id, stage: "RETEST_PASSED" }, select: { assetId: true } });
  for (const assetId of new Set(ms.map((m) => m.assetId).filter((x): x is string => !!x))) await tx.assetEvent.create({ data: { assetId, type: "STATUS_CHANGED", actorId, serviceOrderId: po.serviceOrderId, sourceDocNo: po.no, summary: `${po.no} 付清关闭 · 供应商质保至 ${until.toISOString().slice(0, 10)}`, payload: { purchaseOrder: po.no, closed: now.toISOString(), partnerWarrantyUntil: until.toISOString(), warrantyDays: days, partner: po.supplier.code } as unknown as Prisma.InputJsonValue } });
  await audit(actorId, "PO_CLOSED_PAID", po.no, { warrantyDays: days, warrantyUntil: until.toISOString() }, tx);
  return until;
}

/** What has come through the door on a POTH, at the POTH's prices. */
export function receivedValue(lines: unknown): number {
  return round2(((lines as { qty: number; unitPrice: number; receivedQty?: number }[] | null) ?? []).reduce((s, l) => s + Number(l.receivedQty ?? 0) * Number(l.unitPrice ?? 0), 0));
}

/**
 * 暂估应付 (测试报告 P0-10): goods received and not yet invoiced are owed all the same. One row per POTH holds the
 * difference between what was received and what the supplier has invoiced; it disappears when the invoices cover it.
 * Due by the supplier's terms from the receipt. It carries no input VAT claim and cannot be paid — the invoice is.
 */
export async function syncAccrual(poId: string, receivedAt?: Date) {
  const po = await prisma.purchaseOrder.findUniqueOrThrow({ where: { id: poId }, include: { supplier: true, invoices: { where: { status: { not: "CANCELLED" } } } } });
  if (po.kind !== "PARTS") return null;
  const row = po.invoices.find((i) => i.accrued);
  const invoiced = po.invoices.filter((i) => !i.accrued).reduce((s, i) => s + Number(i.subtotal), 0);
  const open = po.status === "CANCELLED" ? 0 : round2(receivedValue(po.lines) - invoiced);
  if (open <= 0.01) { if (row) await prisma.supplierInvoice.delete({ where: { id: row.id } }); return null; }
  const vatAmount = round2(open * Number(po.vatRate)), total = round2(open + vatAmount);
  const at = receivedAt ?? row?.invoiceDate ?? new Date();
  const data = { subtotal: open, vatAmount, total, whtRate: 0, whtAmount: 0, payable: total, invoiceDate: at, dueDate: payableDueDate(at, po.supplier.paymentMode, po.supplier.paymentDays) };
  return row ? prisma.supplierInvoice.update({ where: { id: row.id }, data })
    : prisma.supplierInvoice.create({ data: { ...data, accrued: true, entityId: po.entityId, supplierId: po.supplierId, purchaseOrderId: po.id, invoiceNo: accrualNo(po.no), currency: po.currency, createdById: po.createdById } });
}

/** The amount in THB for the limit; null when a foreign invoice has no rate to convert with (then the MD decides). */
export async function payableThb(inv: { currency: string; payable: unknown }) {
  if (inv.currency === "THB") return Number(inv.payable);
  const [a, b] = await Promise.all([latestRate(inv.currency), latestRate("THB")]);
  return a && b ? round2((Number(inv.payable) * a.rateToCny) / b.rateToCny) : null;
}

/**
 * Why a payment waits for the MD, or null (需求清单 v3 P1-24, 铁律 2): only a single payment above 50,000 THB, or an
 * invoice that does not match what was received. A payment below the limit never goes to the MD — not even when the
 * person paying registered the invoice; the page then says so, and that is all.
 */
export async function paymentHold(inv: { currency: string; payable: unknown; matchDiff?: unknown; subtotal?: unknown }): Promise<"MISMATCH" | "OVER_LIMIT" | null> {
  if (inv.matchDiff != null && mismatch(Number(inv.matchDiff), Number(inv.subtotal ?? 0) - Number(inv.matchDiff))) return "MISMATCH"; // 三单不符
  return overLimit(await payableThb(inv)) ? "OVER_LIMIT" : null;
}
export async function paymentNeedsMd(inv: { currency: string; payable: unknown; matchDiff?: unknown; subtotal?: unknown }) {
  return (await paymentHold(inv)) !== null;
}

// Paying a supplier invoice: server/pay.ts (three steps, two people — MD 2026-11-17).

/** Open payables, earliest due first. */
export async function openPayables(entityId?: string) {
  return prisma.supplierInvoice.findMany({ where: { status: "OPEN", ...(entityId ? { entityId } : {}) }, orderBy: { dueDate: "asc" }, include: { supplier: true, purchaseOrder: { select: { no: true, kind: true } } } });
}

// ───────────── supplier partner profile ─────────────

export const PartnerProfileInput = z.object({
  code: z.string(), actorCode: z.string(), isPartner: z.boolean(), capabilities: z.array(z.string()).default([]),
  countryCode: z.string().length(2).default("TH"), paymentMode: z.enum(["MONTHLY", "PER_ORDER"]).optional(), paymentDays: z.number().int().min(0).optional(),
});

export async function savePartnerProfile(input: z.input<typeof PartnerProfileInput>) {
  const d = PartnerProfileInput.parse(input);
  await actorOf(d.actorCode);
  const mode = d.paymentMode ?? defaultPaymentMode(d.countryCode);
  return prisma.supplier.update({ where: { code: d.code }, data: { isPartner: d.isPartner, capabilities: [...new Set(d.capabilities.map((c) => c.trim().toUpperCase()).filter(Boolean))], countryCode: d.countryCode.toUpperCase(), paymentMode: mode, paymentDays: mode === "MONTHLY" ? (d.paymentDays ?? 15) : null } });
}


/**
 * 撤回 (需求清单 v3 P1-28): a supplier invoice registered by mistake and not yet paid is taken back by finance (or the
 * MD), with a reason. The row is removed, the POTH's accrual comes back for what was received, and the log keeps
 * who, when and why. A paid one is not taken back — that is the supplier's credit note.
 */
export async function withdrawSupplierInvoice(input: { id: string; actorCode: string; reason: string }) {
  const actor = await actorOf(input.actorCode);
  if (!can.finance(actor)) throw new Error("NO_PERMISSION");
  if (!input.reason.trim()) throw new Error("WITHDRAW_REASON_REQUIRED");
  const inv = await prisma.supplierInvoice.findUniqueOrThrow({ where: { id: input.id }, include: { purchaseOrder: { select: { id: true, no: true, kind: true } } } });
  if (inv.accrued) throw new Error("PAYABLE_ACCRUED");
  if (inv.status !== "OPEN") throw new Error(`PAYABLE_NOT_OPEN:${inv.status}`);
  await prisma.supplierInvoice.delete({ where: { id: inv.id } });
  await audit(actor.id, "SUPPLIER_INVOICE_WITHDRAWN", inv.invoiceNo, { po: inv.purchaseOrder.no, subtotal: Number(inv.subtotal), payable: Number(inv.payable), reason: input.reason.trim() });
  if (inv.purchaseOrder.kind === "PARTS") await syncAccrual(inv.purchaseOrder.id, inv.invoiceDate);
}
