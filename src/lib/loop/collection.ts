/**
 * Collection N0–N5. Overdue days are calendar days (Q1). A node that lands on a
 * rest day is sent on the next workday, and the message states the real number of days.
 * With BUSINESS_CLOSURE off there is nothing to scan (F9).
 */
import { addCalendarDays, addWorkdays, bkkDate, bkkMinutes, calendarDaysBetween, hm, onOrNextWorkday, workdaysBetween } from "./calendar";
import { levelOn, stamp } from "./engine";
import { classifyReply } from "./guards";
import { calOf, type InvoiceFact, type Planned, type World } from "./types";

export function suggestedDue(issuedAt: string, termDays: number): string {
  return addCalendarDays(issuedAt, termDays);
}

export function balanceOf(i: Pick<InvoiceFact, "amountDue" | "paidAmount" | "whtAmount">): number {
  return Math.round((i.amountDue - i.paidAmount - i.whtAmount) * 100) / 100;
}

export function isPaid(i: Pick<InvoiceFact, "amountDue" | "paidAmount" | "whtAmount" | "paidAt">): boolean {
  return !!i.paidAt || balanceOf(i) <= 0.005;
}

export interface CollectionSchedule {
  n1: string;
  n2: string;
  n3: string;
  n3Send: string;
  n4: string;
  n4Send: string;
  n4Days: number;
  n5: string;
  n5Send: string;
}

export function collectionSchedule(due: string, cfg: World["config"], holidays: string[]): CollectionSchedule {
  const opts = calOf(cfg, holidays);
  const n3 = addCalendarDays(due, cfg.n3Days);
  const n4 = addCalendarDays(due, cfg.n4Days);
  const n5 = addCalendarDays(due, cfg.n5Days);
  const n4Send = onOrNextWorkday(n4, opts);
  const n5Send = onOrNextWorkday(n5, opts);
  return {
    n1: addWorkdays(due, -cfg.n1BeforeWd, opts),
    n2: due,
    n3,
    n3Send: onOrNextWorkday(n3, opts),
    n4,
    n4Send,
    n4Days: calendarDaysBetween(due, n4Send),
    n5,
    n5Send,
  };
}

export function collectionStatus(i: InvoiceFact, today: string, cfg: World["config"]): string {
  if (isPaid(i)) return "PAID";
  if (!i.dueAt) return "INVOICED";
  if (i.promisedPayDate && i.promisedPayDate >= today) return "PROMISED";
  const days = calendarDaysBetween(i.dueAt, today);
  if (i.promisedPayDate && i.promisedPayDate < today) {
    if (days >= cfg.n5Days) return "OVERDUE_60";
    if (days >= cfg.n4Days) return "OVERDUE_30";
    if (days >= cfg.n3Days) return "OVERDUE_7";
    return "OVERDUE_7";
  }
  if (days >= cfg.n5Days) return "OVERDUE_60";
  if (days >= cfg.n4Days) return "OVERDUE_30";
  if (days >= cfg.n3Days) return "OVERDUE_7";
  if (today >= i.dueAt) return "DUE";
  return "INVOICED";
}

/** A partial receipt keeps the original due date as the anchor, so N nodes do not restart. */
export function applyReceipt(i: InvoiceFact, settled: number, bankRef?: string | null): { balance: number; paid: boolean; anchor: string; bank: boolean } {
  const balance = Math.round((balanceOf(i) - settled) * 100) / 100;
  return { balance, paid: balance <= 0.005, anchor: i.dueAt ?? i.issuedAt, bank: !!bankRef };
}

function missingDocs(i: InvoiceFact): string {
  const m: string[] = [];
  if (!i.deliverySigned) m.push("DN_UNSIGNED");
  if (!i.hasAcceptance) m.push("NO_ACCEPTANCE");
  if (!i.customerRef) m.push("NO_CUSTOMER_REF");
  return m.join(",");
}

export function planCollection(w: World): Planned[] {
  if (!w.closureOn) return [];
  const today = bkkDate(w.now);
  const opts = calOf(w.config, w.holidays);
  const out: Planned[] = [];
  for (const i of w.invoices) {
    const paid = isPaid(i);
    const base = { sourceModel: "Invoice", sourceId: i.id, loopType: "COLLECTION", subKey: "", ref: i.no, recipientRole: "SALES" as string, severity: "WARN" as const };
    if (!i.dueAt) {
      out.push(stamp({ ...base, ruleId: "COL-N0b", templateKey: "tplColN0b", anchor: i.id, level: 0, urgent: false, payload: { inv: i.no, suggest: suggestedDue(i.issuedAt, i.paymentTermDays), salesId: i.salesId ?? "" } }, 0, w.now, false, w.config, w.holidays));
      continue;
    }
    if (paid) continue;
    const sch = collectionSchedule(i.dueAt, w.config, w.holidays);
    const sent = w.evidence.some((e) => e.sourceId === i.id && e.type === "OUTBOUND_MSG");
    const promised = !!i.promisedPayDate;
    const toldOn = onOrNextWorkday(today, opts);
    const overdue = calendarDaysBetween(i.dueAt, toldOn);
    let rule: { id: string; anchor: string; tpl: string; role: string; urgent: boolean; extra?: Record<string, string>; steps: number[] } | null = null;
    if (i.promisedPayDate && i.promisedPayDate < today) rule = { id: "COL-P", anchor: i.promisedPayDate, tpl: "tplColP", role: "SALES", urgent: false, extra: { pdate: i.promisedPayDate }, steps: [w.config.escIntervalWd] };
    else if (today >= sch.n5) rule = { id: "COL-N5", anchor: i.dueAt, tpl: "tplColN5", role: "DONGSHENG", urgent: false, extra: { days: String(overdue) }, steps: [] };
    else if (today >= sch.n4) rule = { id: "COL-N4", anchor: i.dueAt, tpl: "tplColN4", role: "DONGSHENG", urgent: false, extra: { days: String(overdue) }, steps: [] };
    else if (today >= sch.n3) rule = { id: "COL-N3", anchor: i.dueAt, tpl: "tplColN3", role: "SALES", urgent: false, extra: { days: String(calendarDaysBetween(i.dueAt, today)), missing_docs: missingDocs(i) }, steps: [2] };
    else if (today > i.dueAt && workdaysBetween(i.dueAt, today, opts) >= w.config.promiseWd && !promised) rule = { id: "COL-N2b", anchor: i.dueAt, tpl: "tplColN2b", role: "SALES", urgent: false, steps: [1, 2] };
    else if (today >= i.dueAt) rule = { id: "COL-N2", anchor: i.dueAt, tpl: "tplColN2", role: "SALES", urgent: false, steps: [w.config.promiseWd] };
    else if (today >= sch.n1) rule = { id: "COL-N1", anchor: i.dueAt, tpl: "tplColN1", role: "SALES", urgent: false, extra: { due: i.dueAt }, steps: [w.config.escIntervalWd] };
    else if (!sent && (today > i.issuedAt || (today === i.issuedAt && bkkMinutes(w.now) >= hm(w.config.workEnd)))) {
      rule = { id: "COL-N0", anchor: i.id, tpl: "tplColN0", role: "FINANCE", urgent: false, extra: { due: i.dueAt }, steps: [1] };
    }
    if (rule) {
      const level = levelOn(rule.id === "COL-N0" ? i.issuedAt : (i.dueAt), today, rule.steps, opts);
      out.push(stamp({ ...base, ruleId: rule.id, templateKey: rule.tpl, anchor: rule.anchor, recipientRole: rule.role, level, urgent: rule.urgent, severity: rule.role === "DONGSHENG" ? "URGENT" : "WARN", payload: { inv: i.no, due: i.dueAt, customer: i.customerName, salesId: i.salesId ?? "", ...(rule.extra ?? {}) } }, level, w.now, rule.urgent, w.config, w.holidays));
    }
    if (i.pastedReply && classifyReply(i.pastedReply) === "NON_PROMISE") {
      out.push(stamp({ ...base, ruleId: "COL-X", templateKey: "tplColX", anchor: i.pastedReply, level: 0, urgent: false, payload: { inv: i.no, quote: i.pastedReply } }, 0, w.now, false, w.config, w.holidays));
    }
  }
  return out;
}
