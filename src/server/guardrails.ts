/**
 * 护栏代替审批 (朱总 2026-12-12 18:28: "不要凡是等我的批复，在符合规则的情况下就往前走，不要等那么多东西。其实包括符合毛利、
 * 符合付款方式的这种业务里边，连我的签字和盖章都不需要我来确认，系统直接带出来就可以").
 *
 * What used to wait for the MD's click is checked against the rules (src/lib/agent.ts); what keeps to them 芒果 approves
 * at once, in its own name (ESTH26000), with the rule and the checks in the audit log. What does not keep to them waits
 * for the MD as before — and the MD's line in the ledger says why 芒果 did not let it through.
 *
 *  - a purchase order purchasing hands over: same supplier and price as the chosen quote, the order's margin stands
 *  - a payment finance asks for: due under the agreed terms (≤ 3 days early), invoice = PO = received, PO approved
 *  - money received that finance records: unless finance set its own exchange rate beyond 2 %
 *  - 付款方式 on a quote (for its signature and stamp): terms no longer than the customer's, no invoice > 30 days late
 *
 * Never let through by 芒果: a margin below the floor, a rate beyond 2 %, a void, payroll, a change of a machine's owner,
 * the tax invoice itself (finance presses it — irreversible), anything to the government.
 */
import { prisma } from "@/lib/db";
import { MANGO_CODE, payGuard, poGuard, receiptGuard, termsGuard } from "@/lib/agent";
import { mismatch } from "@/lib/pay-rules";
import { audit } from "@/server/audit";
import { mango } from "@/server/mango";

const DAY = 86_400_000;

export async function poGuardFor(no: string): Promise<string[]> {
  const po = await prisma.purchaseOrder.findUnique({ where: { no }, select: { subtotal: true, currency: true, supplierId: true, inquiryId: true, serviceOrder: { select: { marginApproval: true } } } });
  if (!po) return ["noQuote"];
  const quote = po.inquiryId ? await prisma.supplierQuote.findFirst({ where: { inquiryId: po.inquiryId, selected: true }, select: { supplierId: true, subtotal: true, currency: true } }) : null;
  return poGuard({ subtotal: Number(po.subtotal), currency: po.currency, supplierId: po.supplierId, hasOrder: !!po.serviceOrder, marginOk: ["NOT_NEEDED", "APPROVED"].includes(po.serviceOrder?.marginApproval ?? ""), quote: quote && { supplierId: quote.supplierId, subtotal: Number(quote.subtotal), currency: quote.currency } });
}

export async function payGuardFor(id: string, today = new Date()): Promise<string[]> {
  const p = await prisma.supplierPayment.findUnique({ where: { id }, select: { fx: true, supplierInvoice: { select: { accrued: true, matchDiff: true, subtotal: true, mdApprovedAt: true, dueDate: true, purchaseOrder: { select: { approvedAt: true } } } } } });
  if (!p) return ["accrued"];
  const inv = p.supplierInvoice, diff = inv.matchDiff != null ? Number(inv.matchDiff) : null;
  return payGuard({ accrued: inv.accrued, matchOff: mismatch(diff, Number(inv.subtotal) - (diff ?? 0)), released: !!inv.mdApprovedAt, poApproved: !!inv.purchaseOrder.approvedAt, dueDate: inv.dueDate, today, fxManual: !!(p.fx as { manual?: boolean } | null)?.manual });
}

export async function receiptGuardFor(id: string): Promise<string[]> {
  const rq = await prisma.receiptRequest.findUnique({ where: { id }, select: { fx: true } });
  return receiptGuard({ fxPending: !!(rq?.fx as { pending?: boolean } | null)?.pending });
}

/** 付款方式 of an order's quote. The quote's own days (trade terms) against the customer's; the customer's worst overdue invoice. */
export async function termsGuardFor(orderId: string, today = new Date()): Promise<string[]> {
  const o = await prisma.serviceOrder.findUnique({ where: { id: orderId }, select: { tradeTerms: true, customer: { select: { id: true, paymentTermDays: true } } } });
  if (!o) return [];
  const quoteDays = (o.tradeTerms as { paymentDays?: number } | null)?.paymentDays;
  const late = await prisma.invoice.findMany({ where: { paidAt: null, cancelledAt: null, serviceOrder: { customerId: o.customer.id } }, select: { dueAt: true, issuedAt: true } });
  const worst = late.reduce((m, i) => Math.max(m, Math.floor((today.getTime() - (i.dueAt ?? new Date(i.issuedAt.getTime() + o.customer.paymentTermDays * DAY)).getTime()) / DAY)), 0);
  return termsGuard({ quoteDays: typeof quoteDays === "number" ? quoteDays : null, customerDays: o.customer.paymentTermDays, worstOverdue: worst });
}

/** The MD lets a quote's payment terms go — the stamp then follows the margin as usual. */
export async function releaseTerms(input: { no: string; actorCode: string; note?: string }) {
  const actor = await prisma.employee.findUniqueOrThrow({ where: { code: input.actorCode } });
  const { hasRole } = await import("@/lib/caps");
  if (!hasRole(actor, "MD")) throw new Error("MD_ONLY");
  const o = await prisma.serviceOrder.findUniqueOrThrow({ where: { no: input.no }, select: { id: true, termsReleasedAt: true } });
  if (o.termsReleasedAt) return;
  const why = await termsGuardFor(o.id);
  await prisma.serviceOrder.update({ where: { id: o.id }, data: { termsReleasedAt: new Date(), termsReleasedBy: actor.code, termsNote: input.note?.trim() || null } });
  await audit(actor.id, "TERMS_RELEASED", input.no, { checks: why, note: input.note });
}

export type GuardAct = { what: "PO" | "PAY" | "RC"; no: string; approved: boolean; checks: string[] };

/**
 * One pass over what waits for an approval: everything that keeps to its rule is approved by 芒果 now. Idempotent —
 * only REQUESTED / asked things are looked at, and an approval changes their state. Each item is tried on its own; one
 * that fails (a rule changed under it, a race with the MD) is left for the MD and the pass goes on.
 */
let inFlight: Promise<GuardAct[]> | null = null;
/** One pass at a time (a save and the timer may ask together); whoever asks during a pass gets that pass's answer. */
export function runGuardrails(today = new Date()): Promise<GuardAct[]> {
  if (!inFlight) inFlight = guardPass(today).finally(() => { inFlight = null; });
  return inFlight;
}
/** 回执: whoever asked hears at once that 芒果 approved it (src/server/agent.ts `receiptFor`). */
async function told(kind: string, no: string, action: string) {
  const { receiptFor } = await import("@/server/agent");
  await receiptFor(kind, no, { by: "芒果", code: MANGO_CODE, action, at: new Date().toISOString() }).catch((e) => console.warn(`[agent] receipt ${no}: ${(e as Error).message.slice(0, 120)}`));
}
async function guardPass(today: Date): Promise<GuardAct[]> {
  const out: GuardAct[] = [];
  await mango();
  const { decidePurchaseOrder } = await import("@/server/purchasing");
  for (const po of await prisma.purchaseOrder.findMany({ where: { status: "DRAFT", approvalAskedAt: { not: null }, approvedAt: null }, select: { no: true }, take: 100 })) {
    const checks = await poGuardFor(po.no);
    if (checks.length) { out.push({ what: "PO", no: po.no, approved: false, checks }); continue; }
    try { await decidePurchaseOrder({ no: po.no, actorCode: MANGO_CODE, approve: true, note: "芒果按规则批准：与选定的供应商报价一致，业务单毛利达标" }); await told("poApprove", po.no, "PO_APPROVED"); out.push({ what: "PO", no: po.no, approved: true, checks }); }
    catch (e) { console.warn(`[agent] PO ${po.no}: ${(e as Error).message.slice(0, 120)}`); }
  }
  const { decidePayment } = await import("@/server/pay");
  for (const p of await prisma.supplierPayment.findMany({ where: { status: "REQUESTED" }, select: { id: true, no: true }, take: 100 })) {
    const checks = await payGuardFor(p.id, today);
    if (checks.length) { out.push({ what: "PAY", no: p.no, approved: false, checks }); continue; }
    try { await decidePayment({ id: p.id, actorCode: MANGO_CODE, approve: true, note: "芒果按规则批准：按约定到期，发票与采购单、收货一致" }); await told("payApprove", p.no, "PAYMENT_APPROVED"); out.push({ what: "PAY", no: p.no, approved: true, checks }); }
    catch (e) { console.warn(`[agent] payment ${p.no}: ${(e as Error).message.slice(0, 120)}`); }
  }
  const { decideReceipt } = await import("@/server/collect");
  for (const r of await prisma.receiptRequest.findMany({ where: { status: "REQUESTED" }, select: { id: true, invoice: { select: { no: true } } }, take: 100 })) {
    const checks = await receiptGuardFor(r.id);
    if (checks.length) { out.push({ what: "RC", no: r.invoice.no, approved: false, checks }); continue; }
    try { await decideReceipt({ id: r.id, actorCode: MANGO_CODE, approve: true, note: "芒果按规则批准：金额与未收发票一致，汇率按中国银行" }); await told("rcApprove", r.invoice.no, "RECEIPT_APPROVED"); out.push({ what: "RC", no: r.invoice.no, approved: true, checks }); }
    catch (e) { console.warn(`[agent] receipt ${r.invoice.no}: ${(e as Error).message.slice(0, 120)}`); }
  }
  return out;
}
