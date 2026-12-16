/**
 * 芒果 — the one agent that moves the work forward (朱总 2026-12-12: "是不是有一个对我们这套系统、对我们业务非常了解的
 * agent 来去推动整个事情往前走"; "一本账是肯定的"; "给 Agent 一个特殊编号 ESTH26000"; "不要凡是等我的批复，在符合规则的
 * 情况下就往前走"). Pure rules here — no database: how a next step is ranked and grouped, and the guardrails that decide
 * whether 芒果 may approve something itself. The work is done in src/server/agent.ts.
 */

/** 芒果's own employee number: a silicon-based employee, outside the yearly series (ESTH26001… are issued from 001). */
export const MANGO_CODE = "ESTH26000";
export const isMango = (code: string | null | undefined) => code === MANGO_CODE;

export type Lane = "ACT" | "THINK" | "KNOW";
export type Why = { k: string; n?: number; v?: string };

/** One tap and it is done: a decision on something that is already prepared. */
const ACT = new Set(["marginApproval", "termsRelease", "poApprove", "payApprove", "rcApprove", "fxApprove", "otApprove", "leaveApprove", "expenseApprove", "payrollApprove", "resetAsked", "voidAsked", "quoteReady"]);
/** Good to know; nothing waits on it today. */
const KNOW = new Set(["contactBirthday", "staffBirthday", "cashPlanReady", "portalAuto", "invoiceWaiting"]);
/** A customer is waiting on this. */
const CUSTOMER_WAITS = new Set(["quoteReady", "needsPrice", "priceHint", "unassigned", "delivery", "portalRepair", "portalSignup"]);
/** A colleague cannot go on until this is done. */
const COLLEAGUE_WAITS = new Set(["invoiceAsk", "marginApproval", "termsRelease", "poApprove", "payApprove", "rcApprove", "fxApprove", "otApprove", "leaveApprove", "expenseApprove", "payrollApprove", "payrollReview", "resetAsked", "voidAsked", "quoteCost", "rcConfirm", "toInvoice", "toInvoiceLate", "toInvoiceUrgent", "stockOutDue", "prthOpen", "otLate"]);
/** A supplier or partner is waiting on us. */
const SUPPLIER_WAITS = new Set(["payable", "payConfirm", "partnerQuote"]);

export function laneOf(kind: string, days: number, source = "STEP"): Lane {
  // a receipt (someone acted on what you asked) and a step a customer or supplier holds that is not yet late: to know, not to do
  if (source === "RECEIPT" || source === "WATCH") return "KNOW";
  if (ACT.has(kind)) return "ACT";
  if (KNOW.has(kind)) return "KNOW";
  // a machine's next service, a document running out, a project milestone: only once it is close does it ask for work
  if ((kind === "maintenanceDue" || kind === "credential" || kind === "milestone") && days > 3) return "KNOW";
  return "THINK";
}

/**
 * How much it matters that this is done now, and why — in the order a person would say it. Five things count:
 * someone waiting on you, the money in it, how late it is, how much the customer weighs, and whether one tap does it.
 * `weight` is the customer's share of the last twelve months' invoiced sales (0–1).
 */
export function rank(d: { kind: string; days: number; amount?: number | null; weight?: number; source?: string }): { score: number; lane: Lane; why: Why[] } {
  const lane = laneOf(d.kind, d.days, d.source);
  const why: Why[] = [];
  let score = lane === "ACT" ? 20 : lane === "THINK" ? 10 : 0;
  const portal = d.kind.startsWith("portal_");
  if (CUSTOMER_WAITS.has(d.kind) || portal) { score += 25; why.push({ k: "waitsCustomer" }); }
  else if (COLLEAGUE_WAITS.has(d.kind) || d.kind.startsWith("payrollDue")) { score += 25; why.push({ k: "waitsColleague" }); }
  else if (SUPPLIER_WAITS.has(d.kind)) { score += 18; why.push({ k: "waitsSupplier" }); }
  const amount = Number(d.amount ?? 0);
  if (amount >= 1000) { score += Math.min(25, Math.round(5 * Math.log10(amount))); why.push({ k: "money", v: Math.round(amount).toLocaleString("en-US") }); }
  if (d.days < 0) { score += Math.min(30, 6 + 3 * -d.days); why.push({ k: "late", n: -d.days }); }
  else if (d.days === 0 && lane !== "KNOW") { score += 8; why.push({ k: "today" }); }
  else if (d.days <= 3 && lane !== "KNOW") { score += 4; why.push({ k: "soon", n: d.days }); }
  const w = d.weight ?? 0;
  if (w >= 0.1) { score += Math.min(10, Math.round(w * 40)); why.push({ k: "bigCustomer" }); }
  if (lane === "ACT") why.push({ k: "oneTap" });
  if (lane === "KNOW") score = Math.min(score, 20);
  return { score, lane, why: why.slice(0, 4) };
}

// ───────────── 护栏: what 芒果 may approve itself ─────────────
// 朱总 2026-12-12 18:28: "在符合规则的情况下就往前走…符合毛利、符合付款方式的这种业务里边，连我的签字和盖章都不需要我来确认".
// Each check returns the reasons it does not pass; none = 芒果 approves, in its own name, with the rule written down.
// Whatever does not pass goes to the MD as before — with these reasons, so he sees at once what is off.

/** A purchase order: the supplier and the price the colleague chose on the inquiry, on an order whose margin stands. */
export function poGuard(p: { subtotal: number; currency: string; supplierId: string; hasOrder: boolean; marginOk: boolean; quote: { supplierId: string; subtotal: number; currency: string } | null }): string[] {
  const out: string[] = [];
  if (!p.quote) out.push("noQuote");
  else {
    if (p.quote.supplierId !== p.supplierId) out.push("otherSupplier");
    if (p.quote.currency !== p.currency) out.push("otherCurrency");
    else if (p.subtotal > p.quote.subtotal * 1.005 + 0.01) out.push(`overQuote:${(((p.subtotal - p.quote.subtotal) / Math.max(p.quote.subtotal, 0.01)) * 100).toFixed(1)}`);
  }
  if (!p.hasOrder) out.push("noOrder");
  else if (!p.marginOk) out.push("margin");
  return out;
}

/** A payment to a supplier: due under the agreed terms, the invoice matches what was received, the PO was approved. */
export function payGuard(p: { accrued: boolean; matchOff: boolean; released: boolean; poApproved: boolean; dueDate: Date; today: Date; fxManual: boolean }): string[] {
  const out: string[] = [];
  if (p.accrued) out.push("accrued");
  if (p.matchOff && !p.released) out.push("match");
  if (!p.poApproved) out.push("poNotApproved");
  const early = Math.floor((p.dueDate.getTime() - p.today.getTime()) / 86_400_000);
  if (early > 3) out.push(`early:${early}`);
  if (p.fxManual) out.push("fxManual");
  return out;
}

/** Money received from a customer: the amount is checked when it is entered and the bank slip comes after — only a hand-set rate stops it. */
export function receiptGuard(p: { fxPending: boolean }): string[] {
  return p.fxPending ? ["fxPending"] : [];
}

/** 付款方式: the quote's terms no longer than the customer's, and the customer not more than 30 days late on any invoice. */
export function termsGuard(p: { quoteDays: number | null; customerDays: number; worstOverdue: number }): string[] {
  const out: string[] = [];
  if (p.quoteDays != null && p.quoteDays > p.customerDays) out.push(`longer:${p.quoteDays}:${p.customerDays}`);
  if (p.worstOverdue > 30) out.push(`overdue:${p.worstOverdue}`);
  return out;
}

/** "overQuote:3.2" → { k: "overQuote", v: "3.2" } for the words; several values are joined with "/". */
export const guardWord = (code: string) => { const [k, ...v] = code.split(":"); return { k, v: v.join("/") }; };
