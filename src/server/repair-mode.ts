/**
 * 维修 ↔ 合作维修 (朱总 2026-12-16 13:54). Two halves:
 *  1. the first choice is made on evidence — what the machine is, what the fault says, how the same model went before,
 *     who has capacity — shown wherever the mode is chosen (new order, AI tools, the portal's report);
 *  2. a wrong choice is put right on the same order: until an invoice stands the mode can change, with a reason. Before
 *     the quote goes out the people on the order change it; after that the MD does, typically while approving the margin.
 * Changing the mode keeps the order, its number, machines and documents. What belongs to the other way only is cancelled
 * (never deleted): open parts inquiries going to a partner repair, open partner inquiries going back to our own bench.
 * The margin is weighed again against the new floor, and an earlier approval no longer stands.
 */
import { prisma } from "@/lib/db";
import { hasRole } from "@/lib/caps";
import { mayOpenOrder } from "@/server/scope";
import { recomputeMargin } from "@/server/slm-docs";
import { audit } from "@/server/audit";
import { modeChangeBlocker, suggestRepairMode, type Hint, type RepairMode } from "@/lib/repair-mode";
import { Prisma } from "@prisma/client";

const OPEN = ["RECEIVED", "ASSIGNED", "DIAGNOSING", "QUOTE_PENDING", "IN_PROGRESS", "ACCEPTANCE_PENDING"] as const;
export const isRepairPair = (m: string | null | undefined): m is RepairMode => m === "REPAIR" || m === "PARTNER_REPAIR";

/** The evidence for one set of machines (an order's, or the ones on the new-order form). */
export async function repairModeHint(input: { assetIds: string[]; symptom?: string | null; exceptOrderId?: string }): Promise<Hint> {
  const assets = input.assetIds.length ? await prisma.asset.findMany({ where: { id: { in: input.assetIds } }, select: { type: true, modelId: true } }) : [];
  const types = [...new Set(assets.map((a) => a.type as string))];
  const models = [...new Set(assets.map((a) => a.modelId).filter((x): x is string => !!x))];
  const [past, partners, engineers, open] = await Promise.all([
    models.length ? prisma.serviceOrder.findMany({ where: { mode: { in: ["REPAIR", "PARTNER_REPAIR"] }, status: { not: "CANCELLED" }, ...(input.exceptOrderId ? { id: { not: input.exceptOrderId } } : {}), assets: { some: { asset: { modelId: { in: models } } } } }, select: { mode: true }, take: 50 }) : [],
    types.length ? prisma.supplier.findMany({ where: { isPartner: true, active: true, capabilities: { hasSome: types } }, select: { name: true }, take: 5 }) : [],
    prisma.employee.count({ where: { active: true, kind: "CARBON", OR: [{ role: "ENGINEER" }, { extraRoles: { has: "ENGINEER" } }] } }),
    prisma.serviceOrder.count({ where: { mode: "REPAIR", status: { in: [...OPEN] } } }),
  ]);
  const table = Object.fromEntries(Object.entries(await (await import("@/server/intake-route")).routingTable()).map(([t, r]) => [t, r.mode]));
  return suggestRepairMode({
    types, symptom: input.symptom, table,
    history: { repair: past.filter((p) => p.mode === "REPAIR").length, partner: past.filter((p) => p.mode === "PARTNER_REPAIR").length },
    partners: partners.map((p) => p.name),
    load: engineers ? open / engineers : null,
  });
}

export async function orderModeHint(o: { id: string; reportedSymptom: string | null; assets: { assetId: string }[] }) {
  return repairModeHint({ assetIds: o.assets.map((a) => a.assetId), symptom: o.reportedSymptom, exceptOrderId: o.id });
}

/** What stands in the way of a change now, and whether this person may make it. */
export async function modeChangeState(no: string, me: { id: string; code: string; role: string; extraRoles: string[] }) {
  const o = await prisma.serviceOrder.findUniqueOrThrow({ where: { no }, select: { id: true, no: true, mode: true, status: true, quoteSentAt: true, modeSetAt: true, modeSetBy: true, reportedSymptom: true, assets: { select: { assetId: true } } } });
  const [ti, iv, po, outs, backs] = await Promise.all([
    prisma.taxInvoice.count({ where: { serviceOrderId: o.id, voidedAt: null } }),
    prisma.invoice.count({ where: { serviceOrderId: o.id, cancelledAt: null } }),
    prisma.purchaseOrder.count({ where: { serviceOrderId: o.id, kind: "SUBCONTRACT", status: { not: "CANCELLED" } } }),
    prisma.stockMovement.count({ where: { serviceOrderId: o.id, kind: "SUBCONTRACT_OUT" } }),
    prisma.stockMovement.count({ where: { serviceOrderId: o.id, kind: "SUBCONTRACT_RETURN" } }),
  ]);
  const shape = { mode: o.mode, status: o.status, billed: ti + iv > 0 || o.status === "INVOICED", atPartner: outs > backs, partnerPo: po > 0 };
  const to: RepairMode = o.mode === "REPAIR" ? "PARTNER_REPAIR" : "REPAIR";
  const blocker = isRepairPair(o.mode) ? modeChangeBlocker(shape, to) : "MODE_NOT_REPAIR";
  // before the quote goes out: the people who work the order; once the customer has it: the MD
  const who = o.quoteSentAt ? hasRole(me, "MD") : hasRole(me, "MD", "SALES", "ENGINEER");
  const dropping = blocker ? [] : (await prisma.purchaseInquiry.findMany({ where: { serviceOrderId: o.id, status: { in: ["OPEN", "COMPARED"] }, kind: to === "PARTNER_REPAIR" ? { not: "SUBCONTRACT" } : "SUBCONTRACT" }, select: { no: true } })).map((x) => x.no);
  const live = isRepairPair(o.mode) && !shape.billed && (OPEN as readonly string[]).includes(o.status);
  const hint = live ? await orderModeHint({ id: o.id, reportedSymptom: o.reportedSymptom, assets: o.assets }) : null;
  const unset = live && !o.modeSetAt;
  // 依据和现在的模式对不上: shown on orders nobody has decided yet (the ones from before 2026-12-16 included); a person who
  // chose with the evidence in front of them has decided
  const doubt = live && !unset && !o.modeSetBy && !!hint?.strong && !!hint.suggest && hint.suggest !== o.mode;
  return { order: o, to, blocker, mayChange: who && !blocker, mayConfirm: hasRole(me, "MD", "SALES", "ENGINEER"), mdOnly: !!o.quoteSentAt, unset, doubt, hint, dropping };
}

/**
 * Set who repairs it. Same mode as now = a confirmation of what the system filled in. Another mode = a change, with a reason.
 */
export async function setRepairMode(input: { no: string; actorCode: string; mode: RepairMode; reason?: string }) {
  const actor = await prisma.employee.findUniqueOrThrow({ where: { code: input.actorCode } });
  const st = await modeChangeState(input.no, actor);
  const o = await prisma.serviceOrder.findUniqueOrThrow({ where: { no: input.no }, include: { assets: true } });
  if (!(await mayOpenOrder(actor, o.id))) throw new Error("NO_PERMISSION");
  if (!isRepairPair(o.mode)) throw new Error(`MODE_NOT_REPAIR:${o.no}`);
  if (input.mode === o.mode) {
    if (o.modeSetAt && o.modeSetBy) throw new Error(`MODE_SAME:${o.no}`); // a person decided already
    if (!hasRole(actor, "MD", "SALES", "ENGINEER")) throw new Error("NO_PERMISSION");
    await prisma.serviceOrder.update({ where: { id: o.id }, data: { modeSetAt: new Date(), modeSetBy: actor.code } });
    await audit(actor.id, "ORDER_MODE_CONFIRMED", o.no, { mode: o.mode });
    return { no: o.no, mode: o.mode, changed: false };
  }
  if (st.blocker) throw new Error(`${st.blocker}:${o.no}`);
  if (st.mdOnly && !hasRole(actor, "MD")) throw new Error(`MODE_MD_AFTER_QUOTE:${o.no}`);
  if (!hasRole(actor, "MD", "SALES", "ENGINEER")) throw new Error("NO_PERMISSION");
  const reason = input.reason?.trim();
  if (!reason) throw new Error("MODE_REASON_REQUIRED");
  const toPartner = input.mode === "PARTNER_REPAIR";
  return prisma.$transaction(async (tx) => {
    // what belongs to the other way only: parts we would have bought for our own repair / quotes asked from partners
    const dropped = await tx.purchaseInquiry.findMany({ where: { serviceOrderId: o.id, status: { in: ["OPEN", "COMPARED"] }, kind: toPartner ? { not: "SUBCONTRACT" } : "SUBCONTRACT" }, select: { id: true, no: true } });
    if (dropped.length) await tx.purchaseInquiry.updateMany({ where: { id: { in: dropped.map((d) => d.id) } }, data: { status: "CANCELLED" } });
    await tx.serviceOrder.update({
      where: { id: o.id },
      data: {
        mode: input.mode, partnerReason: toPartner ? reason : null, modeSetAt: new Date(), modeSetBy: actor.code,
        // the simple route (no customer PO) is for our own repairs only
        ...(toPartner && o.simpleFlow ? { simpleFlow: false } : {}),
        // an approval given against the other floor no longer stands
        ...(o.marginApproval === "APPROVED" || o.marginApproval === "REJECTED" ? { marginApproval: "PENDING", marginApprovedById: null, marginApprovedAt: null } : {}),
      },
    });
    const m = await recomputeMargin(tx, o.id, actor.id, o.no);
    for (const a of o.assets) await tx.assetEvent.create({ data: { assetId: a.assetId, type: "STATUS_CHANGED", actorId: actor.id, serviceOrderId: o.id, sourceDocNo: o.no, summary: `业务模式 ${o.mode} → ${input.mode} · ${reason}`.slice(0, 380), payload: { modeFrom: o.mode, modeTo: input.mode, reason } as Prisma.InputJsonValue } });
    await audit(actor.id, "ORDER_MODE_CHANGED", o.no, { from: o.mode, to: input.mode, reason, quoteSent: !!o.quoteSentAt, margin: m.approval, cancelledInquiries: dropped.map((d) => d.no) }, tx);
    return { no: o.no, mode: input.mode, changed: true, margin: m.approval, cancelled: dropped.map((d) => d.no) };
  });
}
