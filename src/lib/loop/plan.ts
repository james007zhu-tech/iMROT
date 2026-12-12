/**
 * One pass over a snapshot. Scenario rules win over the generic "the date has passed"
 * reminder so the same order does not produce two bells for the same wait.
 */
import { bkkDate } from "./calendar";
import { levelOn, stamp } from "./engine";
import { isTerminal } from "./machines";
import { planCollection } from "./collection";
import { planQuotes } from "./quotes";
import { planRepair } from "./repair";
import { planRecruit } from "./recruit";
import { planSupply } from "./supply";
import { readConfig } from "./config";
import { calOf, type Planned, type World } from "./types";

const HOLIDAYS = ["2026-12-31", "2027-01-01"];

export function world(now: Date, extra: Partial<World> = {}): World {
  return {
    now,
    config: extra.config ?? readConfig(),
    holidays: extra.holidays ?? HOLIDAYS,
    closureOn: extra.closureOn ?? true,
    loops: [], evidence: [], decisions: [], invoices: [], orders: [], costEvents: [], openChanges: [],
    repairs: [], reworks: [], invites: [], purchaseOrders: [], supplierInvoices: [], statements: [], diffs: [],
    candidates: [], supplierQuotes: [], supplierNames: [], customerNames: [],
    ...extra,
  };
}

function planGeneral(w: World): Planned[] {
  const today = bkkDate(w.now);
  const opts = calOf(w.config, w.holidays);
  const out: Planned[] = [];
  for (const loop of w.loops) {
    if (loop.closedAt || isTerminal(loop.type, loop.status)) continue;
    const base = { sourceModel: loop.sourceModel, sourceId: loop.sourceId, loopType: loop.type, subKey: loop.subKey ?? "", ref: loop.sourceId, severity: "WARN" as const };
    const who = loop.lastActorId || loop.createdById ? "OWNER" : "OWNER";
    if (!loop.ownerId || !loop.nextActionDueAt) {
      const anchor = `${loop.ownerId ? "" : "owner"}-${loop.nextActionDueAt ? "" : "due"}`;
      const level = levelOn(loop.openedAt.slice(0, 10), today, [w.config.g1FixWd, w.config.g1FixWd + w.config.escIntervalWd], opts);
      out.push(stamp({ ...base, ruleId: "G1", templateKey: "tplG1", anchor, recipientRole: who, level, urgent: false, payload: { missing: !loop.ownerId && !loop.nextActionDueAt ? "owner,due" : !loop.ownerId ? "owner" : "due", ownerId: loop.ownerId ?? loop.createdById ?? "" } }, level, w.now, false, w.config, w.holidays));
    }
    if (["CUSTOMER", "SUPPLIER", "CANDIDATE"].includes(loop.waitingOn ?? "") && !loop.nextActionDueAt) {
      out.push(stamp({ ...base, ruleId: "G3", templateKey: "tplG3", anchor: loop.waitingOn ?? "wait", recipientRole: who, level: 0, urgent: false, payload: { waiting: loop.waitingOn ?? "", ownerId: loop.ownerId ?? loop.createdById ?? "" } }, 0, w.now, false, w.config, w.holidays));
    }
    if (loop.waitingOn === "DONGSHENG" && !w.decisions.some((d) => d.loopId === loop.id && d.status === "OPEN")) {
      out.push(stamp({ ...base, ruleId: "G6", templateKey: "tplG6", anchor: loop.id, recipientRole: "OWNER", level: 0, urgent: false, payload: { no: loop.sourceId } }, 0, w.now, false, w.config, w.holidays));
    }
    if (loop.nextActionDueAt && today >= loop.nextActionDueAt) {
      const level = levelOn(loop.nextActionDueAt, today, [w.config.escIntervalWd, w.config.escIntervalWd * 2], opts);
      out.push(stamp({ ...base, ruleId: "G2", templateKey: "tplG2", anchor: loop.nextActionDueAt, recipientRole: level >= 2 ? "DONGSHENG" : level === 1 ? "SUPERVISOR" : "OWNER", level, urgent: false, payload: { due: loop.nextActionDueAt, ownerId: loop.ownerId ?? "" } }, level, w.now, false, w.config, w.holidays));
    }
  }
  for (const d of w.decisions) {
    if (d.status === "OPEN") {
      out.push(stamp({ sourceModel: "DecisionRequest", sourceId: d.id, loopType: "DECISION", subKey: "", ref: d.id, ruleId: "D1", templateKey: "tplD1", anchor: d.id, recipientRole: "DONGSHENG", level: 0, urgent: d.urgency === "URGENT", severity: d.urgency === "URGENT" ? "URGENT" : "INFO", payload: { question: d.question ?? "", recommended: d.recommendedOption ?? "", requesterId: d.requesterId } }, 0, w.now, d.urgency === "URGENT", w.config, w.holidays));
      if (d.nextChaseAt && today >= d.nextChaseAt) {
        out.push(stamp({ sourceModel: "DecisionRequest", sourceId: d.id, loopType: "DECISION", subKey: "", ref: d.id, ruleId: "D2", templateKey: "tplD2", anchor: d.nextChaseAt, recipientRole: "REQUESTER", level: 0, urgent: false, severity: "WARN", payload: { question: d.question ?? "", requesterId: d.requesterId } }, 0, w.now, false, w.config, w.holidays));
      }
    }
    if (d.status === "DECIDED") {
      out.push(stamp({ sourceModel: "DecisionRequest", sourceId: d.id, loopType: "DECISION", subKey: "", ref: d.id, ruleId: "D3", templateKey: "tplD3", anchor: d.id, recipientRole: "REQUESTER", level: 0, urgent: true, severity: "INFO", payload: { decision: d.decidedOption ?? "", no: d.sourceId ?? "", requesterId: d.requesterId } }, 0, w.now, true, w.config, w.holidays));
    }
  }
  return out;
}

/** Drop G2 when a scenario rule already names the same record. */
export function planReminders(w: World): Planned[] {
  const general = planGeneral(w);
  const specific = [...planCollection(w), ...planQuotes(w), ...planRepair(w), ...planSupply(w), ...planRecruit(w)];
  const covered = new Set(specific.map((p) => p.sourceId));
  const g2kept = general.filter((p) => p.ruleId !== "G2" || !covered.has(p.sourceId));
  const all = [...g2kept, ...specific];
  const seen = new Set<string>();
  return all.filter((p) => (seen.has(p.dedupeKey) ? false : (seen.add(p.dedupeKey), true)));
}
