/**
 * Supplier quotes, purchasing, delivery and statements. A supplier who never answered
 * still has a row (RfqInvite). Closing that row needs the written "we will not wait" note.
 */
import { addWorkdays, bkkDate, workMinutesBetween } from "./calendar";
import { stamp } from "./engine";
import { calOf, type Planned, type World } from "./types";

const RFQ_DONE = new Set(["ADOPTED", "NOT_ADOPTED", "OVERDUE_NO_QUOTE"]);

/** An inquiry closes only when every invited supplier, including those who never quoted, has a result. */
export function rfqCloseable(rows: { status: string }[]): boolean {
  return rows.length > 0 && rows.every((r) => RFQ_DONE.has(r.status));
}

export function defaultRfqDeadline(sentAt: string, kind: "CATALOG" | "NON_STANDARD", cfg: World["config"], holidays: string[]): string {
  const opts = calOf(cfg, holidays);
  return addWorkdays(sentAt.slice(0, 10), kind === "CATALOG" ? cfg.rfqCatalogWd : cfg.rfqNonstdWd, opts);
}

export function planSupply(w: World): Planned[] {
  const today = bkkDate(w.now);
  const opts = calOf(w.config, w.holidays);
  const out: Planned[] = [];
  for (const r of w.invites) {
    const base = { sourceModel: "RfqInvite", sourceId: r.id, loopType: "SUP_RFQ", subKey: r.supplierName, ref: r.supplierName, severity: "WARN" as const };
    if (r.responseDeadline && !r.quoted && r.status !== "OVERDUE_NO_QUOTE" && r.status !== "NOT_ADOPTED") {
      const minsLeft = workMinutesBetween(w.now, new Date(r.responseDeadline + "T17:30:00+07:00"), opts);
      if (today < r.responseDeadline && minsLeft <= w.config.rfqNudgeH * 60 && minsLeft >= 0) {
        out.push(stamp({ ...base, ruleId: "S1", templateKey: "tplS1", anchor: r.responseDeadline, recipientRole: "PURCHASER", level: 0, urgent: false, payload: { supplier: r.supplierName } }, 0, w.now, false, w.config, w.holidays));
      }
      if (today > r.responseDeadline && !r.notified) {
        out.push(stamp({ ...base, ruleId: "S2", templateKey: "tplS2", anchor: r.responseDeadline, recipientRole: "PURCHASER", level: 0, urgent: false, payload: { supplier: r.supplierName } }, 0, w.now, false, w.config, w.holidays));
      }
    }
    if (r.status === "NOT_ADOPTED_PENDING_NOTICE" && !r.notified && r.decidedAt) {
      const due = addWorkdays(r.decidedAt.slice(0, 10), w.config.rfqNoticeWd, opts);
      if (today >= due) out.push(stamp({ ...base, ruleId: "S3", templateKey: "tplS3", anchor: r.decidedAt.slice(0, 10), recipientRole: "PURCHASER", level: 0, urgent: false, payload: { supplier: r.supplierName } }, 0, w.now, false, w.config, w.holidays));
    }
    if (r.status === "DEFERRED" && r.nextReplyAt && today >= r.nextReplyAt) {
      out.push(stamp({ ...base, ruleId: "S4", templateKey: "tplS4", anchor: r.nextReplyAt, recipientRole: "PURCHASER", level: 0, urgent: false, payload: { supplier: r.supplierName, date: r.nextReplyAt } }, 0, w.now, false, w.config, w.holidays));
    }
  }
  for (const q of w.supplierQuotes) {
    if (q.inviteStatus === "OVERDUE_NO_QUOTE") {
      out.push(stamp({ sourceModel: "SupplierQuote", sourceId: q.id, loopType: "SUP_RFQ", subKey: q.supplierName, ref: q.supplierName, ruleId: "V-3", templateKey: "tplV3", anchor: q.id, recipientRole: "PURCHASER", level: 0, urgent: false, severity: "WARN", payload: { supplier: q.supplierName } }, 0, w.now, false, w.config, w.holidays));
    }
  }
  for (const p of w.purchaseOrders) {
    const base = { sourceModel: "PurchaseOrder", sourceId: p.id, loopType: "PURCHASE", subKey: "", ref: p.no, severity: "WARN" as const };
    if (p.sentAt && !p.confirmed && (p.status === "SENT" || p.status === "PARTIAL")) {
      const due = addWorkdays(p.sentAt.slice(0, 10), w.config.poConfirmWd, opts);
      if (today >= due) out.push(stamp({ ...base, ruleId: "P1", templateKey: "tplP1", anchor: p.id, recipientRole: "PURCHASER", level: 0, urgent: false, payload: { po: p.no } }, 0, w.now, false, w.config, w.holidays));
    }
    if (p.expectedAt && today > p.expectedAt && (p.status === "SENT" || p.status === "PARTIAL") && !p.newDateEvidence) {
      out.push(stamp({ ...base, ruleId: "P2", templateKey: "tplP2", anchor: p.expectedAt, recipientRole: "PURCHASER", level: 0, urgent: false, payload: { po: p.no, date: p.expectedAt } }, 0, w.now, false, w.config, w.holidays));
    }
    if (p.arrivedAt && !p.stocked) {
      const due = addWorkdays(p.arrivedAt.slice(0, 10), w.config.poStockinWd, opts);
      if (today >= due) out.push(stamp({ ...base, ruleId: "P3", templateKey: "tplP3", anchor: p.arrivedAt.slice(0, 10), recipientRole: "WAREHOUSE", level: 0, urgent: false, payload: { po: p.no } }, 0, w.now, false, w.config, w.holidays));
    }
  }
  for (const s of w.supplierInvoices) {
    if (s.status === "OPEN" && !s.paid && today >= s.dueDate) {
      out.push(stamp({ sourceModel: "SupplierInvoice", sourceId: s.id, loopType: "PURCHASE", subKey: "", ref: s.no, ruleId: "P4", templateKey: "tplP4", anchor: s.dueDate, recipientRole: "FINANCE", level: 0, urgent: false, severity: "WARN", payload: { inv: s.no } }, 0, w.now, false, w.config, w.holidays));
    }
  }
  for (const o of w.orders) {
    const base = { sourceModel: "ServiceOrder", sourceId: o.id, loopType: "SALES_ORDER", subKey: "", ref: o.no, severity: "WARN" as const };
    if (o.agreedDeliveryDate && !o.shippedAt) {
      const warn = addWorkdays(o.agreedDeliveryDate, -w.config.shipWarnWd, opts);
      if (today >= warn && today <= o.agreedDeliveryDate) out.push(stamp({ ...base, ruleId: "O1", templateKey: "tplO1", anchor: o.agreedDeliveryDate, recipientRole: "SALES", level: 0, urgent: false, payload: { no: o.no, date: o.agreedDeliveryDate } }, 0, w.now, false, w.config, w.holidays));
    }
    if (o.shippedAt && !o.signedAt) {
      const due = addWorkdays(o.shippedAt.slice(0, 10), w.config.signWd, opts);
      if (today >= due) out.push(stamp({ ...base, ruleId: "O2", templateKey: "tplO2", anchor: o.shippedAt.slice(0, 10), recipientRole: "SALES", level: 0, urgent: false, payload: { no: o.no } }, 0, w.now, false, w.config, w.holidays));
    }
    if (o.signedAt && !o.acceptedAt) {
      const due = addWorkdays(o.signedAt.slice(0, 10), w.config.acceptWd, opts);
      if (today >= due) out.push(stamp({ ...base, ruleId: "O3", templateKey: "tplO3", anchor: o.signedAt.slice(0, 10), recipientRole: "SALES", level: 0, urgent: false, payload: { no: o.no } }, 0, w.now, false, w.config, w.holidays));
    }
  }
  for (const s of w.statements) {
    const base = { sourceModel: "MonthlyStatement", sourceId: s.id, loopType: "STATEMENT", subKey: "", ref: s.no, severity: "WARN" as const };
    if (s.sentAt && !s.replied) {
      const due = addWorkdays(s.sentAt.slice(0, 10), w.config.stReplyWd, opts);
      if (today >= due) out.push(stamp({ ...base, ruleId: "T1", templateKey: "tplT1", anchor: s.sentAt.slice(0, 10), recipientRole: "FINANCE", level: 0, urgent: false, payload: { no: s.no } }, 0, w.now, false, w.config, w.holidays));
    }
    if (s.monthly && !s.sentAt) {
      const due = addWorkdays(s.periodEnd, w.config.stSendByWd, opts);
      if (today >= due) out.push(stamp({ ...base, ruleId: "T3", templateKey: "tplT3", anchor: s.period, recipientRole: "FINANCE", level: 0, urgent: false, payload: { party: s.party, period: s.period } }, 0, w.now, false, w.config, w.holidays));
    }
  }
  for (const d of w.diffs) {
    if (d.resolved) continue;
    const due = addWorkdays(d.openedAt.slice(0, 10), w.config.stDiffWd, opts);
    if (today >= due) out.push(stamp({ sourceModel: "StatementDiff", sourceId: d.id, loopType: "STATEMENT", subKey: "", ref: d.statementNo, ruleId: "T2", templateKey: "tplT2", anchor: d.id, recipientRole: "FINANCE", level: 0, urgent: false, severity: "WARN", payload: { no: d.statementNo, n: "1" } }, 0, w.now, false, w.config, w.holidays));
  }
  return out;
}
