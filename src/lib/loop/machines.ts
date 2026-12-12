/**
 * Loop state machines and the close gate. A terminal status is refused until every
 * required evidence item is present. Phone, in-person and verbal notes never count
 * as the written record a node asks for.
 */
import type { Evidence } from "./types";

export const TERMINAL: Record<string, string[]> = {
  CUST_QUOTE: ["WON", "LOST"],
  SUP_RFQ: ["ADOPTED", "NOT_ADOPTED", "OVERDUE_NO_QUOTE"],
  PURCHASE: ["DONE", "CANCELLED"],
  SALES_ORDER: ["DONE", "CANCELLED"],
  STATEMENT: ["CONFIRMED", "DIFF_RESOLVED"],
  REPAIR: ["DONE", "UNREPAIRABLE_CLOSED"],
  REWORK: ["DONE", "COMPENSATED"],
  QUOTE_CHANGE: ["CLOSED", "CANCELLED"],
  COLLECTION: ["PAID"],
  RECRUIT: ["ONBOARDED", "CLOSED_COURTEOUSLY"],
  DECISION: ["DECIDED", "WITHDRAWN"],
};

const EDGES: Record<string, Record<string, string[]>> = {
  CUST_QUOTE: {
    INQUIRY_RECEIVED: ["DRAFTING"],
    DRAFTING: ["PENDING_DS_APPROVAL"],
    PENDING_DS_APPROVAL: ["APPROVED", "DRAFTING"],
    APPROVED: ["SENT"],
    SENT: ["WON", "LOST", "CHANGE_REQUESTED"],
    CHANGE_REQUESTED: ["DRAFTING"],
  },
  SUP_RFQ: {
    SENT: ["QUOTED", "OVERDUE_PENDING_NOTICE"],
    QUOTED: ["ADOPTED", "NOT_ADOPTED_PENDING_NOTICE", "DEFERRED"],
    OVERDUE_PENDING_NOTICE: ["OVERDUE_NO_QUOTE"],
    NOT_ADOPTED_PENDING_NOTICE: ["NOT_ADOPTED"],
    DEFERRED: ["ADOPTED", "NOT_ADOPTED_PENDING_NOTICE"],
  },
  PURCHASE: { PO_ISSUED: ["PO_CONFIRMED", "CANCELLED"], PO_CONFIRMED: ["RECEIVED", "CANCELLED"], RECEIVED: ["STOCKED_IN"], STOCKED_IN: ["RECONCILED"], RECONCILED: ["PAID"], PAID: ["DONE"] },
  SALES_ORDER: { CONFIRMED: ["SHIPPED", "CANCELLED"], SHIPPED: ["SIGNED"], SIGNED: ["ACCEPTED"], ACCEPTED: ["INVOICED"], INVOICED: ["DONE"] },
  STATEMENT: { SENT: ["CONFIRMED", "DISPUTED"], DISPUTED: ["DIFF_RESOLVED"] },
  REPAIR: {
    OPENED: ["DIAGNOSING"], DIAGNOSING: ["QUOTED"], QUOTED: ["OUTSOURCED", "INSPECTED_PASS"],
    OUTSOURCED: ["BACK_FROM_VENDOR"], BACK_FROM_VENDOR: ["INSPECTED_PASS"], INSPECTED_PASS: ["RETURNED"],
    RETURNED: ["RUNNING_CONFIRMED"], RUNNING_CONFIRMED: ["INVOICED"], INVOICED: ["DONE"],
    REPORT_SENT: ["ALTERNATIVE_OFFERED"], ALTERNATIVE_OFFERED: ["CUSTOMER_DECIDED"], CUSTOMER_DECIDED: ["FEE_SETTLED"], FEE_SETTLED: ["UNREPAIRABLE_CLOSED"],
  },
  REWORK: {
    APOLOGIZED: ["COMMITTED"], COMMITTED: ["REWORKING"], REWORKING: ["RCA_OPEN", "REWORK_FAILED"],
    RCA_OPEN: ["CUSTOMER_RUNNING"], CUSTOMER_RUNNING: ["DONE"],
    SECOND_APOLOGY: ["COMP_PROPOSED"], COMP_PROPOSED: ["COMP_APPROVED"], COMP_APPROVED: ["CUSTOMER_ACCEPTED"], CUSTOMER_ACCEPTED: ["COMPENSATED"],
  },
  QUOTE_CHANGE: { DETECTED: ["PENDING_DS_APPROVAL", "NOTICE_SENT"], PENDING_DS_APPROVAL: ["APPROVED"], APPROVED: ["NOTICE_SENT"], NOTICE_SENT: ["CUSTOMER_REPLIED"], CUSTOMER_REPLIED: ["CLOSED", "CANCELLED"] },
  COLLECTION: {
    INVOICED: ["REMINDED", "DUE", "PAID"], REMINDED: ["DUE", "PAID"], DUE: ["PROMISED", "OVERDUE_7", "PAID"],
    PROMISED: ["OVERDUE_7", "OVERDUE_30", "OVERDUE_60", "PAID"], OVERDUE_7: ["OVERDUE_30", "PROMISED", "PAID"],
    OVERDUE_30: ["OVERDUE_60", "PROMISED", "PAID"], OVERDUE_60: ["PROMISED", "PAID"],
  },
  RECRUIT: {
    CONTACTED: ["INTERVIEW_SCHEDULED"], INTERVIEW_SCHEDULED: ["ATTENDED", "NO_SHOW"],
    ATTENDED: ["OFFER_DECIDED", "REJECTED"], NO_SHOW: ["CLOSED_COURTEOUSLY"],
    OFFER_DECIDED: ["OFFER_SENT"], REJECTED: ["CLOSED_COURTEOUSLY"],
    OFFER_SENT: ["OFFER_ACCEPTED", "OFFER_DECLINED"], OFFER_ACCEPTED: ["ONBOARDED"], OFFER_DECLINED: ["CLOSED_COURTEOUSLY"],
  },
  DECISION: { OPEN: ["DECIDED", "WITHDRAWN"] },
};

/** Requirements to enter a terminal (or a gated) status. `WRITTEN:` means isWritten must hold. */
const NEED: Record<string, Record<string, string[]>> = {
  COLLECTION: { PAID: ["INVOICE_MATCH", "BANK_TXN"] },
  CUST_QUOTE: { LOST: ["LOST_REASON", "LOST_DATE"], WON: [] },
  SUP_RFQ: { OVERDUE_NO_QUOTE: ["WRITTEN:OUTBOUND_MSG", "LEDGER_NO_QUOTE"], NOT_ADOPTED: ["WRITTEN:OUTBOUND_MSG", "LEDGER_NOT_ADOPTED"], ADOPTED: [] },
  REPAIR: { DONE: ["INSPECTION_REPORT", "RETURNED", "RUNNING_OR_HOLD"] },
  REWORK: { DONE: ["RUNNING_CONFIRMED", "RCA_CLOSED", "SOP"], COMPENSATED: ["WRITTEN:COMP_ACCEPT", "RCA_CLOSED"] },
  RECRUIT: { CONTACTED: ["WRITTEN:OUTBOUND_MSG"] },
};

export function isTerminal(type: string, status: string): boolean {
  return (TERMINAL[type] ?? []).includes(status);
}

export function transitionAllowed(type: string, from: string, to: string): boolean {
  return (EDGES[type]?.[from] ?? []).includes(to);
}

/** Written = email / LINE / SMS / letter, and either a file or a record the system itself stored. */
export function isWritten(e: Evidence): boolean {
  if (e.type === "VERBAL") return false;
  const ch = e.channel ?? "";
  if (ch === "PHONE" || ch === "IN_PERSON" || ch === "VERBAL") return false;
  if (!["EMAIL", "LINE", "SMS", "LETTER"].includes(ch)) return false;
  return !!e.attachmentRef || e.source === "SYSTEM";
}

export function evidenceGaps(need: string[], evidence: Evidence[]): string[] {
  const gaps: string[] = [];
  for (const item of need) {
    if (item.startsWith("WRITTEN:")) {
      const type = item.slice("WRITTEN:".length);
      const ok = evidence.some((e) => (e.type === type || type === "OUTBOUND_MSG" && e.type === "OUTBOUND_MSG") && isWritten(e));
      if (!ok) gaps.push(item);
      continue;
    }
    if (!evidence.some((e) => e.type === item || e.replyOutcome === item)) gaps.push(item);
  }
  return gaps;
}

export function tryClose(type: string, to: string, evidence: Evidence[]): { ok: true } | { ok: false; code: "LOOP_EVIDENCE_MISSING"; missing: string[] } {
  const need = NEED[type]?.[to] ?? (isTerminal(type, to) ? [] : null);
  if (need == null && !isTerminal(type, to)) return { ok: true };
  const missing = evidenceGaps(need ?? [], evidence);
  if (missing.length) return { ok: false, code: "LOOP_EVIDENCE_MISSING", missing };
  return { ok: true };
}

export function decisionErrors(input: { options?: { key: string; label?: string }[]; recommendedOption?: string | null; nextChaseAt?: string | null }): string[] {
  const errs: string[] = [];
  const options = input.options ?? [];
  if (options.length < 2) errs.push("DECISION_OPTIONS_MIN2");
  if (!input.recommendedOption || !options.some((o) => o.key === input.recommendedOption)) errs.push("DECISION_RECOMMENDATION_REQUIRED");
  if (!input.nextChaseAt) errs.push("DECISION_CHASE_REQUIRED");
  return errs;
}

export function decideBlock(actorIsMd: boolean): "DECISION_MD_ONLY" | null {
  return actorIsMd ? null : "DECISION_MD_ONLY";
}

/** Lost quotes need a reason from the existing decline list (plus NO_REPLY) and the date. */
export const LOST_REASONS = ["PRICE", "REPLACE", "LEAD_TIME", "SELF", "OTHER", "NO_REPLY"] as const;

export function wonOpensSalesOrder(type: string, to: string): boolean {
  return type === "CUST_QUOTE" && to === "WON";
}

export function lostGaps(reason?: string | null, date?: string | null): string[] {
  const missing: string[] = [];
  if (!reason || !(LOST_REASONS as readonly string[]).includes(reason)) missing.push("LOST_REASON");
  if (!date) missing.push("LOST_DATE");
  return missing;
}

export function quoteSendBlock(o: { quoteApprovedAt?: string | null; marginApproval?: string | null }, requireDs: boolean): "QUOTE_NOT_APPROVED" | null {
  if (requireDs && !o.quoteApprovedAt) return "QUOTE_NOT_APPROVED";
  if (o.marginApproval && o.marginApproval !== "NOT_NEEDED" && o.marginApproval !== "APPROVED") return "QUOTE_NOT_APPROVED";
  return null;
}

/** Option B of the 30-day question is the only way a credit hold is written. */
export function creditHoldAllowed(d: { status: string; optionKey?: string | null } | null): boolean {
  return !!d && d.status === "DECIDED" && d.optionKey === "B";
}

export function creditHoldBlock(d: { status: string; optionKey?: string | null } | null): "CREDIT_HOLD_NEEDS_DECISION" | null {
  return creditHoldAllowed(d) ? null : "CREDIT_HOLD_NEEDS_DECISION";
}

export function outsourceBlock(o: { handoverAt?: string | null; carrier?: string | null }): "REPAIR_HANDOVER_INCOMPLETE" | null {
  if (!o.handoverAt || !o.carrier) return "REPAIR_HANDOVER_INCOMPLETE";
  return null;
}

export function scrapBlock(evidence: Evidence[]): "SCRAP_NOT_AUTHORIZED" | null {
  const ok = evidence.some((e) => e.replyOutcome === "AUTHORIZE_SCRAP" && isWritten(e));
  return ok ? null : "SCRAP_NOT_AUTHORIZED";
}

export function reworkInvoiceBlock(isRework: boolean): "REWORK_NOT_BILLABLE" | null {
  return isRework ? "REWORK_NOT_BILLABLE" : null;
}

export function compSendBlock(decided: boolean): "COMP_NOT_APPROVED" | null {
  return decided ? null : "COMP_NOT_APPROVED";
}

export function reworkFailBlock(to: string, hasDecision: boolean): "COMP_NOT_APPROVED" | null {
  if ((to === "COMP_APPROVED" || to === "COMPENSATED") && !hasDecision) return "COMP_NOT_APPROVED";
  return null;
}

/** A finished repair closes on payment, or — when the config allows — on a written hold while collection stays open. */
export function repairCloseBlock(o: { hasTest: boolean; returned: boolean; running: boolean; invoiced: boolean; paid: boolean; arHoldReason?: string | null; collectionOpen: boolean }, allowHold: boolean): "LOOP_EVIDENCE_MISSING" | null {
  if (!o.hasTest || !o.returned) return "LOOP_EVIDENCE_MISSING";
  if (allowHold && o.arHoldReason && o.collectionOpen && o.invoiced) return null;
  if (o.running && o.invoiced && o.paid) return null;
  return "LOOP_EVIDENCE_MISSING";
}

export function rfqDeadlineBlock(responseDeadline: string | null | undefined, customerDeadline: string | null | undefined): "RFQ_DEADLINE_AFTER_CUSTOMER" | null {
  if (responseDeadline && customerDeadline && responseDeadline >= customerDeadline) return "RFQ_DEADLINE_AFTER_CUSTOMER";
  return null;
}

export function deferBlock(nextReplyAt: string | null | undefined): "RFQ_NEXT_REPLY_REQUIRED" | null {
  return nextReplyAt ? null : "RFQ_NEXT_REPLY_REQUIRED";
}

export function contactBlock(sent: boolean): "RECRUIT_NOT_SENT" | null {
  return sent ? null : "RECRUIT_NOT_SENT";
}

export function talentPoolBlock(consent: boolean): "TALENT_POOL_NO_CONSENT" | null {
  return consent ? null : "TALENT_POOL_NO_CONSENT";
}

export function laborAdjust(estimated: number, actual: number, priorConsent: boolean): { adjust: "NONE" | "DOWN"; code?: "LABOR_SURCHARGE_NO_PRIOR_CONSENT" } {
  if (actual > estimated + 1e-9 && !priorConsent) return { adjust: "NONE", code: "LABOR_SURCHARGE_NO_PRIOR_CONSENT" };
  if (actual + 1e-9 < estimated) return { adjust: "DOWN" };
  return { adjust: "NONE" };
}

/** New price that keeps the old margin rate. */
export function suggestPrice(oldCost: number, newCost: number, oldPrice: number, mode: "KEEP_MARGIN_PCT" | "KEEP_MARGIN_AMT" | "NONE"): number | null {
  if (mode === "NONE" || oldPrice <= 0) return null;
  if (mode === "KEEP_MARGIN_AMT") return Math.round((oldPrice + (newCost - oldCost)) * 100) / 100;
  const margin = (oldPrice - oldCost) / oldPrice;
  if (margin >= 1) return null;
  return Math.round((newCost / (1 - margin)) * 100) / 100;
}

export function snoozeBlock(reason?: string | null, newDue?: string | null): "LOOP_REASON_REQUIRED" | "LOOP_NEXT_ACTION_REQUIRED" | null {
  if (!reason?.trim()) return "LOOP_REASON_REQUIRED";
  if (!newDue) return "LOOP_NEXT_ACTION_REQUIRED";
  return null;
}

/** Running confirmation that is only "let me see" does not count. */
export function runningConfirmed(evidence: Evidence[]): boolean {
  return evidence.some((e) => e.replyOutcome === "RUNNING_OK" && isWritten(e));
}
