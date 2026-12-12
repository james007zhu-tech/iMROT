/**
 * Recruiting reminders on top of the talent pool that already exists (Candidate).
 * The pool needs the person's own consent, and the file is kept for the configured months (Q9).
 */
import { addWorkdays, bkkDate, bkkMinutes, hm } from "./calendar";
import { stamp } from "./engine";
import { calOf, type Planned, type World } from "./types";

export function recruitVisible(isMd: boolean, role: string, duties: string[]): boolean {
  if (isMd) return true;
  if (role === "HR") return true;
  return duties.includes("RECRUITER");
}

export function planRecruit(w: World): Planned[] {
  const today = bkkDate(w.now);
  const opts = calOf(w.config, w.holidays);
  const out: Planned[] = [];
  for (const c of w.candidates) {
    const base = { sourceModel: "Candidate", sourceId: c.id, loopType: "RECRUIT", subKey: "", ref: c.id, severity: "WARN" as const, recipientRole: "RECRUITER" };
    if (c.interviewAt && !c.confirmed) {
      const day = c.interviewAt.slice(0, 10);
      const warn = addWorkdays(day, -w.config.recConfirmBeforeWd, opts);
      if (today >= warn && today <= day) out.push(stamp({ ...base, ruleId: "H2", templateKey: "tplH2", anchor: c.interviewAt, level: 0, urgent: false, payload: { name: c.name, time: c.interviewAt } }, 0, w.now, false, w.config, w.holidays));
    }
    if (c.interviewDate === today && !c.outcome && bkkMinutes(w.now) >= hm(w.config.workEnd)) {
      out.push(stamp({ ...base, ruleId: "H3", templateKey: "tplH3", anchor: today, level: 0, urgent: false, payload: { name: c.name } }, 0, w.now, false, w.config, w.holidays));
    }
    if (c.interviewDate && !c.notified && (c.outcome === "ATTENDED" || c.outcome === "NO_SHOW" || c.outcome === "FAIL")) {
      const due = addWorkdays(c.interviewDate, w.config.recNotifyWd, opts);
      if (today >= due) out.push(stamp({ ...base, ruleId: "H4", templateKey: "tplH4", anchor: c.interviewDate, level: 0, urgent: false, payload: { name: c.name } }, 0, w.now, false, w.config, w.holidays));
    }
    if (c.onboardDate === today && c.arrived === false) {
      out.push(stamp({ ...base, ruleId: "H5", templateKey: "tplH5", anchor: today, level: 0, urgent: false, payload: { name: c.name } }, 0, w.now, false, w.config, w.holidays));
    }
    if (c.talentPool && c.retentionUntil && today >= c.retentionUntil) {
      out.push(stamp({ ...base, ruleId: "H7", templateKey: "tplH7", anchor: c.retentionUntil, recipientRole: "RECRUITER", level: 0, urgent: false, payload: { name: c.name, until: c.retentionUntil } }, 0, w.now, false, w.config, w.holidays));
    }
  }
  return out;
}

export function retentionUntil(consentDate: string, months: number): string {
  const [y, m, d] = consentDate.split("-").map(Number);
  const dt = new Date(Date.UTC(y, m - 1 + months, d));
  return dt.toISOString().slice(0, 10);
}
