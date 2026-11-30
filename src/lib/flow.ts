/**
 * 调度 — the pure part (朱总 2026-11-30: "靠系统来驱动，而不是靠人来驱动"; "剧本是数据，不是程序").
 *
 * A playbook is a list of steps. A step is done when the fact it names has a date — a document issued, a signature in,
 * money arrived — never because somebody ticked it. Where an order stands = its first step that is not done; how long
 * it has stood there = since the latest fact before it. How long a step usually takes is not written by anyone: it is
 * the median of what the orders themselves took (relearn), and a step that takes much longer than usual is chased.
 *
 * The seeds below are only where the learning starts. Holders follow 朱总's five places where a person is needed:
 *   1 线下物流 · 2 和人谈 · 3 钱（付不付、哪天付、怎么收）· 4 政府 · 5 设备归属 — plus HANDS (拆、量、修、测) and SIGN
 *   (不可逆: 开税票).
 */
export type Holder = "SYSTEM" | "ENGINEER" | "SALES" | "PURCHASING" | "FINANCE" | "MD" | "LOGISTICS" | "SUPPLIER" | "CUSTOMER";
export type Cat = 1 | 2 | 3 | 4 | 5 | "HANDS" | "SIGN";
export interface Step {
  key: string;
  /** the fact that proves the step is done */
  done: string;
  holder: Holder;
  /** SUPPLIER / CUSTOMER hold it outside the company: who of ours watches and chases */
  chaser?: Holder;
  cat?: Cat;
  /** the step only exists when this fact is there (a delivery only when a machine was taken in) */
  when?: string;
  /** not every order has it: skipped while it has not happened */
  optional?: boolean;
  /** usual days in this step — the seed, then the median learned from the orders */
  days: number;
  /** how many orders the days were learned from (absent = still the seed) */
  n?: number;
  /** a person put these days back: the system does not learn this step again */
  held?: boolean;
}
export interface PlaybookData { key: string; version: number; steps: Step[] }
export type Facts = Record<string, Date | null | undefined>;

const DAY = 86_400_000;
const r1 = (n: number) => Math.round(n * 10) / 10;

export const PLAYBOOK_KEYS = ["PARTNER_REPAIR", "REPAIR", "MAINTENANCE", "TRADE", "GENERIC"] as const;
export type PlaybookKey = (typeof PLAYBOOK_KEYS)[number];

/** Which playbook an order of this mode runs on. */
export function playbookFor(mode: string | null | undefined): PlaybookKey {
  return mode === "PARTNER_REPAIR" ? "PARTNER_REPAIR" : mode === "REPAIR" ? "REPAIR" : mode === "MAINTENANCE" ? "MAINTENANCE" : mode === "DOMESTIC_TRADE" ? "TRADE" : "GENERIC";
}

const tail: Step[] = [
  { key: "accept", done: "accepted", holder: "CUSTOMER", chaser: "SALES", days: 3 },
  { key: "invoice", done: "invoiced", holder: "FINANCE", cat: "SIGN", days: 1 },
  { key: "collect", done: "paid", holder: "CUSTOMER", chaser: "FINANCE", cat: 3, days: 30 },
];

/** Version 1 of every playbook: what we know today (流程 2026-11-08, 供应商门户 2026-11-30). Expected to be wrong in places. */
export const SEED: Record<PlaybookKey, Step[]> = {
  PARTNER_REPAIR: [
    { key: "receive", done: "received", holder: "LOGISTICS", cat: 1, days: 2 },
    { key: "handover", done: "handover", holder: "LOGISTICS", cat: 1, days: 2 },
    { key: "partnerQuote", done: "partnerQuoted", holder: "SUPPLIER", chaser: "PURCHASING", days: 5 },
    { key: "quote", done: "quoted", holder: "SALES", days: 1 },
    { key: "customerPo", done: "customerPo", holder: "CUSTOMER", chaser: "SALES", days: 7 },
    { key: "poth", done: "poth", holder: "SYSTEM", days: 0.5 },
    { key: "partnerRepair", done: "returned", holder: "SUPPLIER", chaser: "PURCHASING", days: 14 },
    { key: "retest", done: "retested", holder: "ENGINEER", cat: "HANDS", days: 1 },
    { key: "deliver", done: "delivered", holder: "LOGISTICS", cat: 1, days: 2 },
    ...tail,
    { key: "paySupplier", done: "supplierPaid", holder: "MD", cat: 3, days: 15 },
  ],
  REPAIR: [
    { key: "receive", done: "received", holder: "LOGISTICS", cat: 1, optional: true, days: 2 },
    { key: "assign", done: "assigned", holder: "SALES", days: 0.5 },
    { key: "inspect", done: "inspected", holder: "ENGINEER", cat: "HANDS", days: 2 },
    { key: "quote", done: "quoted", holder: "SALES", days: 1 },
    { key: "customerPo", done: "customerPo", holder: "CUSTOMER", chaser: "SALES", days: 7 },
    { key: "repair", done: "repaired", holder: "ENGINEER", cat: "HANDS", days: 5 },
    { key: "deliver", done: "delivered", holder: "LOGISTICS", cat: 1, when: "received", days: 2 },
    ...tail,
  ],
  MAINTENANCE: [
    { key: "quote", done: "quoted", holder: "SALES", optional: true, days: 1 },
    { key: "customerPo", done: "customerPo", holder: "CUSTOMER", chaser: "SALES", optional: true, days: 7 },
    { key: "maintain", done: "repaired", holder: "ENGINEER", cat: "HANDS", days: 7 },
    ...tail,
  ],
  TRADE: [
    { key: "quote", done: "quoted", holder: "SALES", days: 1 },
    { key: "customerPo", done: "customerPo", holder: "CUSTOMER", chaser: "SALES", days: 7 },
    { key: "deliver", done: "delivered", holder: "LOGISTICS", cat: 1, days: 7 },
    { key: "invoice", done: "invoiced", holder: "FINANCE", cat: "SIGN", days: 1 },
    { key: "collect", done: "paid", holder: "CUSTOMER", chaser: "FINANCE", cat: 3, days: 30 },
  ],
  GENERIC: [
    { key: "quote", done: "quoted", holder: "SALES", days: 2 },
    { key: "customerPo", done: "customerPo", holder: "CUSTOMER", chaser: "SALES", days: 10 },
    { key: "work", done: "accepted", holder: "SALES", days: 20 },
    { key: "invoice", done: "invoiced", holder: "FINANCE", cat: "SIGN", days: 1 },
    { key: "collect", done: "paid", holder: "CUSTOMER", chaser: "FINANCE", cat: 3, days: 30 },
  ],
};

export interface Passed { key: string; at: Date; days: number }
export interface Position { index: number; step: Step; since: Date; daysIn: number; passed: Passed[] }

const applies = (s: Step, f: Facts) => !s.when || !!f[s.when];

/** The steps an order has been through, each with the days it took (from the latest fact before it; never negative). */
export function passedSteps(steps: Step[], facts: Facts): Passed[] {
  const out: Passed[] = [];
  let last = facts.start ?? null;
  for (const s of steps) {
    const at = facts[s.done];
    if (!at || !applies(s, facts)) continue;
    out.push({ key: s.key, at, days: last ? Math.max(0, r1((at.getTime() - last.getTime()) / DAY)) : 0 });
    if (!last || at > last) last = at;
  }
  return out;
}

/** Where the order stands now: its first step that applies and is not done. null = through every step. */
export function position(steps: Step[], facts: Facts, now = new Date()): Position | null {
  let last = facts.start ?? now;
  const passed = passedSteps(steps, facts);
  for (let i = 0; i < steps.length; i++) {
    const s = steps[i];
    if (!applies(s, facts)) continue;
    const at = facts[s.done];
    if (at) { if (at > last) last = at; continue; }
    // a step not every order has is passed over once the order has moved beyond it, or while nothing says it is due
    if (s.optional) continue;
    return { index: i, step: s, since: last, daysIn: Math.max(0, r1((now.getTime() - last.getTime()) / DAY)), passed };
  }
  return null;
}

/** 0 fine · 1 remind who holds it · 2 tell their lead · 3 tell the MD — by how far beyond the usual days it has stood. */
export function lateness(daysIn: number, usual: number): 0 | 1 | 2 | 3 {
  const u = Math.max(usual, 0.5);
  if (daysIn < Math.max(1, u * 1.5)) return 0;
  if (daysIn < Math.max(2, u * 2.5)) return 1;
  if (daysIn < Math.max(4, u * 4)) return 2;
  return 3;
}

export function median(xs: number[]): number {
  if (!xs.length) return 0;
  const s = [...xs].sort((a, b) => a - b), m = s.length >> 1;
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
}

export interface Change { step: string; from: number; to: number; n: number }
/**
 * The usual days of each step, from what the orders took. A step keeps what stands until at least `minN` orders have
 * been through it; a change of less than half a day (or a tenth, for long steps) is noise and changes nothing.
 */
export function relearn(steps: Step[], samples: Record<string, number[]>, minN = 3): { steps: Step[]; changes: Change[] } {
  const changes: Change[] = [];
  const next = steps.map((s) => {
    const xs = samples[s.key] ?? [];
    if (s.held || xs.length < minN) return s;
    const to = Math.max(0.5, Math.round(median(xs) * 2) / 2);
    if (Math.abs(to - s.days) < Math.max(0.5, s.days * 0.1)) return s.n === xs.length ? s : { ...s, n: xs.length };
    changes.push({ step: s.key, from: s.days, to, n: xs.length });
    return { ...s, days: to, n: xs.length };
  });
  return { steps: next, changes };
}
