/**
 * Pure engine: dedupe keys, the lease, shadow vs live, quiet hours, batching, channel failure.
 * The database runner calls these and does not decide the rules itself.
 */
import { atBkk, bkkDate, bkkMinutes, hm, isWorkTime, nextWorkStart, workdaysBetween, type CalendarOpts } from "./calendar";
import type { LoopConfig } from "./config";
import { calOf, type Planned } from "./types";

export function dedupeKey(ruleId: string, sourceId: string, anchor: string, level: number): string {
  return `${ruleId}:${sourceId}:${anchor}:L${level}`;
}

export function levelOn(sinceDate: string, today: string, steps: number[], opts: CalendarOpts): number {
  const wd = Math.max(0, workdaysBetween(sinceDate, today, opts));
  let level = 0;
  for (let i = 0; i < steps.length; i++) if (wd >= steps[i]) level = i + 1;
  return level;
}

export interface Lease { key: string; holder: string; until: number }

/** One holder at a time. The same holder may renew. An expired lease can be taken. */
export function claimLease(rows: Lease[], key: string, holder: string, now: number, leaseMs: number): { ok: boolean; rows: Lease[] } {
  const cur = rows.find((r) => r.key === key);
  if (cur && cur.holder !== holder && cur.until > now) return { ok: false, rows };
  const next = { key, holder, until: now + leaseMs };
  const rest = rows.filter((r) => r.key !== key);
  return { ok: true, rows: [...rest, next] };
}

export interface ExistingEvent { dedupeKey: string; status: string }

/**
 * Create a row only when the key has never been seen. A SHADOW row is not promoted
 * when the switch turns on — yesterday's shadow run is not delivered late.
 * A key that is no longer planned, and still open, is resolved.
 */
export function reconcile(existing: ExistingEvent[], planned: { dedupeKey: string }[], mode: "shadow" | "on"): { create: string[]; resolve: string[] } {
  const have = new Set(existing.map((e) => e.dedupeKey));
  const want = new Set(planned.map((p) => p.dedupeKey));
  const open = new Set(["SHADOW", "PENDING", "SENT", "ACKED", "SNOOZED"]);
  return {
    create: planned.filter((p) => !have.has(p.dedupeKey)).map((p) => p.dedupeKey),
    resolve: existing.filter((e) => open.has(e.status) && !want.has(e.dedupeKey)).map((e) => e.dedupeKey),
  };
}

export function statusForNew(mode: "shadow" | "on"): "SHADOW" | "PENDING" {
  return mode === "on" ? "PENDING" : "SHADOW";
}

/** Switching to live leaves historical SHADOW rows where they are. */
export function afterGoLive<T extends { status: string }>(events: T[]): T[] {
  return events.map((e) => ({ ...e }));
}

export function dueInstant(now: Date, urgent: boolean, cfg: LoopConfig, holidays: string[]): Date {
  const opts = calOf(cfg, holidays);
  if (!isWorkTime(now, opts)) {
    if (urgent && cfg.offhoursUrgent) return now;
    return nextWorkStart(now, opts);
  }
  if (urgent) return now;
  return nextBatchInstant(now, cfg, opts);
}

function nextBatchInstant(now: Date, cfg: LoopConfig, opts: CalendarOpts): Date {
  const date = bkkDate(now);
  const mins = bkkMinutes(now);
  const times = [...cfg.batchTimes].sort((a, b) => hm(a) - hm(b));
  const next = times.find((t) => hm(t) > mins);
  if (next && isWorkTime(atBkk(date, next), opts)) return atBkk(date, next);
  return nextWorkStart(atBkk(date, cfg.workEnd), opts);
}

export function slotKey(dueAtIso: string, cfg: LoopConfig): string {
  const d = new Date(dueAtIso);
  return `${bkkDate(d)}T${String(bkkMinutes(d)).padStart(4, "0")}`;
}

export function batchGroups<T extends { recipientId: string; dueAt: string; id: string }>(items: T[], cfg: LoopConfig): { key: string; ids: string[] }[] {
  const map = new Map<string, string[]>();
  for (const it of items) {
    const key = `${it.recipientId}:${slotKey(it.dueAt, cfg)}`;
    map.set(key, [...(map.get(key) ?? []), it.id]);
  }
  return [...map.entries()].map(([key, ids]) => ({ key, ids }));
}

export function noteAttempt(attempts: number, channelOk: boolean): { attempts: number; status: "SENT" | "FAILED" | "QUEUED"; inAppKept: true } {
  if (channelOk) return { attempts: attempts + 1, status: "SENT", inAppKept: true };
  const n = attempts + 1;
  return { attempts: n, status: n >= 3 ? "FAILED" : "QUEUED", inAppKept: true };
}

export function cancelOnClose<T extends { loopId?: string | null; status: string }>(events: T[], closedLoopIds: string[]): T[] {
  const ids = new Set(closedLoopIds);
  const open = new Set(["SHADOW", "PENDING", "SENT", "ACKED", "SNOOZED"]);
  return events.map((e) => (e.loopId && ids.has(e.loopId) && open.has(e.status) ? { ...e, status: "CANCELLED" } : e));
}

/** Old bell kinds that the new rules replace, once the engine is live. Shadow does not touch the bell. */
const LEGACY: Record<string, string> = {
  quoteWaiting: "quote",
  receivable: "collect",
  payable: "pay",
  toInvoice: "invoice",
  toInvoiceLate: "invoice",
  toInvoiceUrgent: "invoice",
  flowStuck: "flow",
};
const LOOP_GROUP: Record<string, string> = {
  Q3: "quote", Q4: "quote", Q6: "quote", Q1: "quote",
  "COL-N0": "collect", "COL-N0b": "collect", "COL-N1": "collect", "COL-N2": "collect", "COL-N2b": "collect", "COL-N3": "collect", "COL-P": "collect",
  P4: "pay",
  R4: "invoice",
  G2: "flow", R2: "flow", R3: "flow", O1: "flow", O2: "flow", O3: "flow",
};

export function suppressLegacy<T extends { kind: string; ref: string }>(notices: T[], loop: { ruleId: string; ref: string }[], mode: "off" | "shadow" | "on"): T[] {
  if (mode !== "on") return notices;
  return notices.filter((n) => {
    const g = LEGACY[n.kind];
    if (!g) return true;
    return !loop.some((l) => l.ref === n.ref && LOOP_GROUP[l.ruleId] === g);
  });
}

export function stamp(p: Omit<Planned, "dedupeKey" | "dueAt"> & { anchor: string }, level: number, now: Date, urgent: boolean, cfg: LoopConfig, holidays: string[]): Planned {
  return { ...p, level, urgent, dedupeKey: dedupeKey(p.ruleId, p.sourceId, p.anchor, level), dueAt: dueInstant(now, urgent, cfg, holidays).toISOString() };
}
