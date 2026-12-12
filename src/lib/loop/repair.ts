/**
 * Repair, subcontract and rework reminders. Warranty starts the day the machine
 * is back with the customer. A rework is not billed. Scrap needs the customer's written word.
 */
import { addWorkdays, bkkDate, bkkMinutes, hm, workdaysBetween } from "./calendar";
import { levelOn, stamp } from "./engine";
import { calOf, type Planned, type World } from "./types";

export function warrantyStart(returnedAt: string | null | undefined): string | null {
  return returnedAt ? returnedAt.slice(0, 10) : null;
}

export function planRepair(w: World): Planned[] {
  const today = bkkDate(w.now);
  const opts = calOf(w.config, w.holidays);
  const out: Planned[] = [];
  for (const r of w.repairs) {
    const base = { sourceModel: "ServiceOrder", sourceId: r.id, loopType: "REPAIR", subKey: "", ref: r.no, severity: "WARN" as const };
    if (r.status === "RETURNED" && !r.hasTestRecord) {
      out.push(stamp({ ...base, ruleId: "V-2", templateKey: "tplV2", anchor: r.id, recipientRole: "ENGINEER", level: 1, urgent: false, payload: { no: r.no } }, 1, w.now, false, w.config, w.holidays));
    }
    if (r.outsourced) {
      const last = (r.lastVendorUpdate ?? r.handoverAt ?? "").slice(0, 10);
      const idle = last && workdaysBetween(last, today, opts) >= w.config.vendorIdleWd;
      const late = r.expectedBack && today > r.expectedBack && !r.lastVendorUpdate;
      if (idle || late) {
        out.push(stamp({ ...base, ruleId: "R2", templateKey: "tplR2", anchor: last || r.expectedBack || r.id, recipientRole: "ENGINEER", level: 0, urgent: false, payload: { item: r.no, days: String(w.config.vendorIdleWd) } }, 0, w.now, false, w.config, w.holidays));
      }
    }
    if (r.returnedAt && !r.runningConfirmed) {
      const due = addWorkdays(r.returnedAt.slice(0, 10), w.config.runConfirmWd, opts);
      if (today >= due) {
        out.push(stamp({ ...base, ruleId: "R3", templateKey: "tplR3", anchor: r.returnedAt.slice(0, 10), recipientRole: "ENGINEER", level: 0, urgent: false, payload: { no: r.no, due } }, 0, w.now, false, w.config, w.holidays));
      }
    }
    if (r.runningConfirmed && r.confirmedAt && !r.invoiced) {
      const due = addWorkdays(r.confirmedAt.slice(0, 10), w.config.invoiceWd, opts);
      if (today >= due) out.push(stamp({ ...base, ruleId: "R4", templateKey: "tplR4", anchor: r.confirmedAt.slice(0, 10), recipientRole: "FINANCE", level: 0, urgent: false, payload: { no: r.no } }, 0, w.now, false, w.config, w.holidays));
    }
  }
  for (const k of w.reworks) {
    const base = { sourceModel: "ServiceOrder", sourceId: k.id, loopType: "REWORK", subKey: "", ref: k.no, severity: "WARN" as const };
    const opened = k.openedAt.slice(0, 10);
    if (!k.apologized && (today > opened || (today === opened && bkkMinutes(w.now) >= hm(w.config.workEnd)))) {
      const level = levelOn(opened, today, [1, 2], opts);
      out.push(stamp({ ...base, ruleId: "W1", templateKey: "tplW1", anchor: k.id, recipientRole: level >= 2 ? "DONGSHENG" : "SALES", level, urgent: level >= 2, severity: level >= 2 ? "URGENT" : "WARN", payload: { no: k.no } }, level, w.now, level >= 2, w.config, w.holidays));
    }
    if (k.apologized && !k.commitDueAt) {
      const due = addWorkdays(opened, w.config.reworkCommitWd, opts);
      if (today >= due) out.push(stamp({ ...base, ruleId: "W2", templateKey: "tplW2", anchor: k.id, recipientRole: "SALES", level: 0, urgent: false, payload: { no: k.no } }, 0, w.now, false, w.config, w.holidays));
    }
    if (k.commitDueAt && !k.done) {
      const warn = addWorkdays(k.commitDueAt, -1, opts);
      if (today > k.commitDueAt) {
        out.push(stamp({ ...base, ruleId: "W4", templateKey: "tplW4", anchor: k.commitDueAt, recipientRole: "DONGSHENG", level: 2, urgent: true, severity: "URGENT", payload: { no: k.no, due: k.commitDueAt } }, 2, w.now, true, w.config, w.holidays));
      } else if (today >= warn) {
        out.push(stamp({ ...base, ruleId: "W3", templateKey: "tplW3", anchor: k.commitDueAt, recipientRole: "ENGINEER", level: 0, urgent: false, payload: { no: k.no, due: k.commitDueAt } }, 0, w.now, false, w.config, w.holidays));
      }
    }
    if (k.customerRunningAt && !(k.rcaClosed && k.rcaSop && (!w.config.rcaRequireDsAck || k.rcaAck))) {
      const due = addWorkdays(k.customerRunningAt.slice(0, 10), w.config.rcaCloseWd, opts);
      if (today >= due) {
        const level = levelOn(due, today, [w.config.rcaEscalateWd], opts);
        out.push(stamp({ ...base, ruleId: "W5", templateKey: "tplW5", anchor: k.customerRunningAt.slice(0, 10), recipientRole: level > 0 ? "DONGSHENG" : "ENGINEER", level, urgent: false, payload: { no: k.no } }, level, w.now, false, w.config, w.holidays));
      }
    }
    if (k.failed && !k.hasDecision) {
      out.push(stamp({ ...base, ruleId: "W6", templateKey: "tplW6", anchor: k.id, recipientRole: "SALES", level: 0, urgent: false, payload: { no: k.no } }, 0, w.now, false, w.config, w.holidays));
    }
  }
  return out;
}
