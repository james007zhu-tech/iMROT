/**
 * 重复单留痕作废 (朱总 2026-12-30, from the 硅基员工's list #3: an order entered twice inflated the customer's figures and
 * could not be taken out; ruling C: "销售或硅基员工提出、MD 批准；已开票或已收款的单不能作废").
 *
 *  - `askVoidOrder`: MD and Sales (a 硅基员工 of the customer included), on an order they may open, with the reason and —
 *    for a duplicate — the number of the order that is kept. The MD's own ask is carried out at once.
 *  - `decideVoidOrder`: the MD says yes or no.
 *
 * Voided is not deleted: the order becomes CANCELLED from wherever it stood, keeps its number, its papers and its
 * history, carries the reason and the pointer (`duplicateOfNo`), and leaves every count of open work. It is refused
 * while the order has an invoice, a tax invoice, a payment, a delivery note that went out or a purchase order that
 * reached a supplier — those are undone first, each by its own rule.
 */
import { Prisma } from "@prisma/client";
import { prisma } from "@/lib/db";
import { hasRole } from "@/lib/caps";
import { mayOpenOrder } from "@/server/scope";

export interface VoidAsk { by: string; byName: string; at: string; reason: string; duplicateOf?: string }

/** Why an order cannot be voided now (empty = it can). */
export async function voidBlocks(o: { id: string; status: string }): Promise<string[]> {
  if (o.status === "CANCELLED") return ["ALREADY_CANCELLED"];
  const [ti, iv, paid, dn, po] = await Promise.all([
    prisma.taxInvoice.count({ where: { serviceOrderId: o.id, voidedAt: null } }),
    prisma.invoice.count({ where: { serviceOrderId: o.id, cancelledAt: null } }),
    prisma.invoice.count({ where: { serviceOrderId: o.id, cancelledAt: null, paidAmount: { gt: 0 } } }),
    prisma.deliveryNote.count({ where: { serviceOrderId: o.id, status: { not: "DRAFT" } } }),
    prisma.purchaseOrder.count({ where: { serviceOrderId: o.id, status: { in: ["SENT", "PARTIAL", "RECEIVED"] } } }),
  ]);
  return [...(o.status === "CLOSED" ? ["CLOSED"] : []), ...(ti + iv ? ["INVOICED"] : []), ...(paid ? ["PAID"] : []), ...(dn ? ["DELIVERED"] : []), ...(po ? ["PO_WITH_SUPPLIER"] : [])];
}

async function load(no: string) {
  const o = await prisma.serviceOrder.findUnique({ where: { no: no.trim().toUpperCase() }, include: { assets: { select: { assetId: true } } } });
  if (!o) throw new Error(`ORDER_NOT_FOUND:${no}`);
  return o;
}

async function carryOut(o: Awaited<ReturnType<typeof load>>, ask: VoidAsk, mdId: string) {
  const blocks = await voidBlocks(o);
  if (blocks.length) throw new Error(`ORDER_VOID_BLOCKED:${blocks.join(",")}`);
  await prisma.$transaction(async (tx) => {
    await tx.serviceOrder.update({ where: { id: o.id }, data: { status: "CANCELLED", voidedAt: new Date(), voidReason: ask.reason, duplicateOfNo: ask.duplicateOf ?? null, voidAsk: ask as unknown as Prisma.InputJsonValue } });
    // open inquiries and draft purchase orders of a voided order ask nobody for anything any more
    await tx.purchaseInquiry.updateMany({ where: { serviceOrderId: o.id, status: { in: ["OPEN", "COMPARED"] } }, data: { status: "CANCELLED" } });
    await tx.purchaseOrder.updateMany({ where: { serviceOrderId: o.id, status: "DRAFT" }, data: { status: "CANCELLED" } });
    for (const l of o.assets) await tx.assetEvent.create({ data: { assetId: l.assetId, type: "STATUS_CHANGED", actorId: mdId, serviceOrderId: o.id, sourceDocNo: o.no, summary: `${o.no} voided${ask.duplicateOf ? ` — duplicate of ${ask.duplicateOf}` : ""}: ${ask.reason}`.slice(0, 300), payload: { orderStatusFrom: o.status, orderStatusTo: "CANCELLED", voided: true, duplicateOf: ask.duplicateOf ?? null } } });
    await tx.auditLog.create({ data: { actorId: mdId, action: "ORDER_VOIDED", target: o.no, detail: { from: o.status, reason: ask.reason, duplicateOf: ask.duplicateOf ?? null, askedBy: ask.by } as Prisma.InputJsonValue } });
  });
}

/** Ask to void an order (a duplicate names the order kept). The MD's own ask is carried out at once. */
export async function askVoidOrder(input: { no: string; actorCode: string; reason: string; duplicateOf?: string }): Promise<{ no: string; state: "ASKED" | "VOIDED"; duplicateOf: string | null }> {
  const actor = await prisma.employee.findUniqueOrThrow({ where: { code: input.actorCode } });
  if (!hasRole(actor, "MD", "SALES")) throw new Error("NO_PERMISSION");
  const o = await load(input.no);
  if (!(await mayOpenOrder(actor, o.id))) throw new Error("NO_PERMISSION");
  const reason = input.reason?.trim() ?? "";
  if (reason.length < 4) throw new Error("ORDER_VOID_REASON_REQUIRED");
  let duplicateOf: string | undefined;
  if (input.duplicateOf?.trim()) {
    const kept = await prisma.serviceOrder.findUnique({ where: { no: input.duplicateOf.trim().toUpperCase() }, select: { no: true, customerId: true, status: true } });
    if (!kept || kept.no === o.no) throw new Error(`ORDER_VOID_KEPT_UNKNOWN:${input.duplicateOf}`);
    if (kept.customerId !== o.customerId) throw new Error(`ORDER_VOID_KEPT_OTHER_CUSTOMER:${kept.no}`);
    if (kept.status === "CANCELLED") throw new Error(`ORDER_VOID_KEPT_CANCELLED:${kept.no}`);
    duplicateOf = kept.no;
  }
  const blocks = await voidBlocks(o);
  if (blocks.length) throw new Error(`ORDER_VOID_BLOCKED:${blocks.join(",")}`);
  const ask: VoidAsk = { by: actor.code, byName: actor.name, at: new Date().toISOString(), reason: reason.slice(0, 500), ...(duplicateOf ? { duplicateOf } : {}) };
  if (hasRole(actor, "MD")) { await carryOut(o, ask, actor.id); return { no: o.no, state: "VOIDED", duplicateOf: duplicateOf ?? null }; }
  await prisma.$transaction([
    prisma.serviceOrder.update({ where: { id: o.id }, data: { voidAsk: ask as unknown as Prisma.InputJsonValue } }),
    prisma.auditLog.create({ data: { actorId: actor.id, action: "ORDER_VOID_ASKED", target: o.no, detail: { reason: ask.reason, duplicateOf: duplicateOf ?? null } as Prisma.InputJsonValue } }),
  ]);
  return { no: o.no, state: "ASKED", duplicateOf: duplicateOf ?? null };
}

/** The MD's answer to an ask. */
export async function decideVoidOrder(input: { no: string; actorCode: string; approve: boolean; note?: string }): Promise<{ no: string; state: "VOIDED" | "REFUSED" }> {
  const md = await prisma.employee.findUniqueOrThrow({ where: { code: input.actorCode } });
  if (!hasRole(md, "MD")) throw new Error("ORDER_VOID_MD_ONLY");
  const o = await load(input.no);
  const ask = o.voidAsk as VoidAsk | null;
  if (!ask || o.voidedAt) throw new Error(`ORDER_VOID_NOT_ASKED:${o.no}`);
  if (input.approve) { await carryOut(o, ask, md.id); return { no: o.no, state: "VOIDED" }; }
  await prisma.$transaction([
    prisma.serviceOrder.update({ where: { id: o.id }, data: { voidAsk: Prisma.DbNull } }),
    prisma.auditLog.create({ data: { actorId: md.id, action: "ORDER_VOID_REFUSED", target: o.no, detail: { askedBy: ask.by, reason: ask.reason, note: input.note?.slice(0, 300) } as Prisma.InputJsonValue } }),
  ]);
  return { no: o.no, state: "REFUSED" };
}

/** Orders whose voiding waits for the MD. */
export async function voidAsksWaiting(): Promise<{ no: string; customer: string; ask: VoidAsk }[]> {
  const rows = await prisma.serviceOrder.findMany({ where: { voidedAt: null, NOT: { voidAsk: { equals: Prisma.DbNull } } }, select: { no: true, voidAsk: true, customer: { select: { name: true, shortName: true } } }, take: 50 });
  return rows.filter((r) => r.voidAsk).map((r) => ({ no: r.no, customer: r.customer.shortName || r.customer.name, ask: r.voidAsk as unknown as VoidAsk }));
}
