/**
 * Customer quotes, the MD gate, and cost/lead-time monitoring. A quote is not marked
 * sent without the MD when quote.require_ds_for_all is on (Q15). Cost moves under the
 * threshold are a log, not a decision (Q14). After the customer's PO, a rise is logged
 * for sales and does not reprice (Q10).
 */
import { addWorkdays, bkkDate, bkkMinutes, endOfWorkday, hm, workMinutesBetween, workdaysBetween } from "./calendar";
import { levelOn, stamp } from "./engine";
import { quoteSendBlock, suggestPrice } from "./machines";
import { calOf, type CostEventFact, type Planned, type World } from "./types";

export { quoteSendBlock, suggestPrice };

export function sweepDue(now: Date, sweepTime = "06:00"): boolean {
  return bkkMinutes(now) >= hm(sweepTime) && bkkMinutes(now) < hm(sweepTime) + 15;
}

export interface CostDecision {
  orderId: string;
  orderNo: string;
  changeType: string;
  open: boolean;
  logOnly: boolean;
  skip: boolean;
  suggested: number | null;
  reason: string;
}

export function judgeCost(e: CostEventFact, cfg: World["config"], today: string, floor: number): CostDecision {
  const expired = !!e.validUntil && e.validUntil < today;
  const base = { orderId: e.orderId, orderNo: e.orderNo, changeType: e.changeType, suggested: suggestPrice(e.oldCost, e.newCost, e.oldPrice, cfg.repriceMode), reason: e.changeType };
  if (expired) return { ...base, open: false, logOnly: false, skip: true };
  if (e.poPlaced && (e.changeType === "COST_UP" || e.changeType === "COST_DOWN")) {
    return { ...base, open: cfg.postPoPolicy === "DECISION", logOnly: cfg.postPoPolicy !== "DECISION", skip: false, reason: "POST_PO" };
  }
  const pct = e.oldCost > 0 ? Math.abs(e.newCost / e.oldCost - 1) : 0;
  const lead = e.changeType === "LEAD_TIME_LONGER" || e.changeType === "CANNOT_SUPPLY";
  const breach = e.newMargin + 1e-9 < floor;
  if (lead || pct > cfg.costChangePct + 1e-9 || breach) return { ...base, open: true, logOnly: false, skip: false };
  if (pct > 0 || e.changeType === "COST_DOWN") return { ...base, open: false, logOnly: true, skip: false };
  return { ...base, open: false, logOnly: false, skip: true };
}

export function planQuotes(w: World): Planned[] {
  const today = bkkDate(w.now);
  const opts = calOf(w.config, w.holidays);
  const out: Planned[] = [];
  for (const o of w.orders) {
    const base = { sourceModel: "ServiceOrder", sourceId: o.id, loopType: "CUST_QUOTE", subKey: "", ref: o.no, severity: "WARN" as const };
    if (o.quoteSentAt && !o.quoteApprovedAt && w.config.requireDsForAll) {
      out.push(stamp({ ...base, ruleId: "V-1", templateKey: "tplV1", anchor: `${o.no}:${o.quoteVersion ?? 1}`, recipientRole: "DONGSHENG", level: 0, urgent: true, severity: "URGENT", payload: { no: o.no } }, 0, w.now, true, w.config, w.holidays));
    }
    const sent = !!o.quoteSentAt;
    if (!sent && o.customerQuoteDeadline) {
      const warn = addWorkdays(o.customerQuoteDeadline, -w.config.deadlineWarnWd, opts);
      const pastEnd = w.now.getTime() > endOfWorkday(o.customerQuoteDeadline, opts).getTime();
      if (pastEnd) {
        const level = levelOn(o.customerQuoteDeadline, today, [w.config.escIntervalWd], opts);
        out.push(stamp({ ...base, ruleId: "Q6", templateKey: "tplQ6", anchor: o.customerQuoteDeadline, recipientRole: level > 0 ? "SUPERVISOR" : "SALES", level, urgent: level > 0, payload: { no: o.no, due: o.customerQuoteDeadline } }, level, w.now, level > 0, w.config, w.holidays));
      } else if (today >= warn) {
        out.push(stamp({ ...base, ruleId: "Q1", templateKey: "tplQ1", anchor: o.customerQuoteDeadline, recipientRole: "SALES", level: 0, urgent: false, payload: { no: o.no, due: o.customerQuoteDeadline } }, 0, w.now, false, w.config, w.holidays));
      }
    }
    if (sent && !o.hasReply) {
      const follow = addWorkdays(o.quoteSentAt!.slice(0, 10), w.config.firstFollowupWd, opts);
      if (today >= follow) {
        out.push(stamp({ ...base, ruleId: "Q3", templateKey: "tplQ3", anchor: follow, recipientRole: "SALES", level: 0, urgent: false, payload: { no: o.no, due: follow, suggestLost: o.followups >= w.config.lostAfterFollows ? "1" : "0" } }, 0, w.now, false, w.config, w.holidays));
      }
      if (o.quoteValidUntil) {
        const warn = addWorkdays(o.quoteValidUntil, -w.config.expiryWarnWd, opts);
        if (today >= warn && today <= o.quoteValidUntil) {
          out.push(stamp({ ...base, ruleId: "Q4", templateKey: "tplQ4", anchor: o.quoteValidUntil, recipientRole: "SALES", level: 0, urgent: false, payload: { no: o.no, valid: o.quoteValidUntil } }, 0, w.now, false, w.config, w.holidays));
        }
      }
    }
    if (o.status === "PENDING_DS_APPROVAL") {
      out.push(stamp({ ...base, ruleId: "Q2", templateKey: "tplQ2", anchor: String(o.quoteVersion ?? 1), recipientRole: "DONGSHENG", level: 0, urgent: false, payload: { no: o.no, customer: o.customerName, margin: o.marginPct == null ? "" : String(Math.round(o.marginPct * 1000) / 10) } }, 0, w.now, false, w.config, w.holidays));
    }
  }
  for (const e of w.costEvents) {
    const floor = w.config.marginFloor;
    const j = judgeCost(e, w.config, today, floor);
    if (j.skip) continue;
    const dup = w.openChanges.some((c) => c.orderId === e.orderId && c.quoteVersion === e.quoteVersion && c.changeType === e.changeType);
    if (j.logOnly) {
      out.push(stamp({ sourceModel: "ServiceOrder", sourceId: e.orderId, loopType: "QUOTE_CHANGE", subKey: e.changeType, ref: e.orderNo, ruleId: "M5", templateKey: "tplM5", anchor: `${e.quoteVersion}:${e.changeType}`, recipientRole: "SALES", level: 0, urgent: false, severity: "INFO", payload: { no: e.orderNo, summary: e.changeType } }, 0, w.now, false, w.config, w.holidays));
      continue;
    }
    if (!j.open) continue;
    const lead = e.changeType === "LEAD_TIME_LONGER" || e.changeType === "CANNOT_SUPPLY";
    if (lead && !e.noticed) {
      const mins = workMinutesBetween(new Date(e.detectedAt), w.now, calOf(w.config, w.holidays));
      const wd = workdaysBetween(e.detectedAt.slice(0, 10), today, calOf(w.config, w.holidays));
      const escal = wd >= w.config.leadtimeDeadlineWd;
      if (mins >= w.config.leadtimeNudgeH * 60 || escal) {
        out.push(stamp({ sourceModel: "QuoteChange", sourceId: e.id, loopType: "QUOTE_CHANGE", subKey: e.changeType, ref: e.orderNo, ruleId: "QC-L", templateKey: "tplQcL", anchor: `${e.id}:L`, recipientRole: escal ? "DONGSHENG" : "SALES", level: escal ? 2 : 0, urgent: escal, severity: escal ? "URGENT" : "WARN", payload: { no: e.orderNo, summary: e.changeType } }, escal ? 2 : 0, w.now, escal, w.config, w.holidays));
      }
      continue;
    }
    if (!dup) {
      out.push(stamp({ sourceModel: "ServiceOrder", sourceId: e.orderId, loopType: "QUOTE_CHANGE", subKey: e.changeType, ref: e.orderNo, ruleId: "M3", templateKey: "tplM3", anchor: `${e.quoteVersion}:${e.changeType}`, recipientRole: "DONGSHENG", level: 0, urgent: false, severity: "WARN", payload: { no: e.orderNo, customer: e.customerName, summary: e.changeType, suggested: j.suggested == null ? "" : String(j.suggested) } }, 0, w.now, false, w.config, w.holidays));
    }
  }
  return out;
}

/** Same quote and change type updates the open row instead of opening another (E8, M4). */
export function costActions(events: CostEventFact[], cfg: World["config"], today: string, open: World["openChanges"], floor: number): { create: CostDecision[]; update: CostDecision[]; log: CostDecision[] } {
  const create: CostDecision[] = [];
  const update: CostDecision[] = [];
  const log: CostDecision[] = [];
  for (const e of events) {
    const j = judgeCost(e, cfg, today, floor);
    if (j.skip) continue;
    if (j.logOnly) { log.push(j); continue; }
    if (!j.open) continue;
    const dup = open.some((c) => c.orderId === e.orderId && c.changeType === e.changeType);
    (dup ? update : create).push(j);
  }
  return { create, update, log };
}
