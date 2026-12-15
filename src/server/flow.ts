/**
 * 调度 (朱总 2026-11-30: "靠系统来驱动，而不是靠人来驱动"). The dispatcher reads what the documents prove — nothing is
 * ticked by hand — and from it knows, for every open order, which step it stands at, in whose hands, since when, and
 * whether that is longer than such a step usually takes. Every hour it:
 *   · writes down each step an order entered, with the days expected — and, when the order leaves it, the days it took
 *     (判断对结果: what the system learns from);
 *   · relearns the usual days of every step from the orders themselves and, where they differ from what stands, writes
 *     a new version of the playbook (the one before is kept: a person can take the change back).
 * The playbook is data (model Playbook, rules in src/lib/flow.ts); this file only gathers the facts.
 */
import type { Prisma } from "@prisma/client";
import { prisma } from "@/lib/db";
import { can, hasRole } from "@/lib/caps";
import { orderScope } from "@/server/scope";
import { custodyOf, type PartnerStageKind } from "@/lib/srm";
import { PLAYBOOK_KEYS, SEED, lateness, median, passedSteps, playbookFor, position, relearn, type Change, type Facts, type Holder, type PlaybookKey, type Step } from "@/lib/flow";

const DAY = 86_400_000;
const OPEN = ["RECEIVED", "ASSIGNED", "DIAGNOSING", "QUOTE_PENDING", "IN_PROGRESS", "ACCEPTANCE_PENDING", "ACCEPTED", "INVOICED"] as const;
const min = (ds: (Date | null | undefined)[]) => { const xs = ds.filter((d): d is Date => !!d); return xs.length ? new Date(Math.min(...xs.map((d) => d.getTime()))) : null; };
const max = (ds: (Date | null | undefined)[]) => { const xs = ds.filter((d): d is Date => !!d); return xs.length ? new Date(Math.max(...xs.map((d) => d.getTime()))) : null; };
const person = { select: { id: true, name: true, nameLocal: true, managerId: true } } as const;

const ORDER = {
  id: true, no: true, mode: true, status: true, total: true, reportedAt: true, assigneeId: true, quoteSentAt: true, quoteConfirmedAt: true, closedAt: true,
  customer: { select: { name: true } }, assignee: person, sales: person, createdBy: person,
  acceptance: { select: { acceptedAt: true } },
  inspections: { where: { draft: false }, select: { inspectedAt: true } },
  repairJobs: { select: { finishedAt: true } },
  deliveries: { where: { status: "SIGNED" }, select: { signedAt: true } },
  taxInvoices: { where: { voidedAt: null }, select: { issuedAt: true } },
  invoices: { where: { cancelledAt: null }, select: { issuedAt: true, paidAt: true } },
  documents: { where: { type: "ER", voidedAt: null }, select: { issuedAt: true } },
  inquiries: { where: { kind: "SUBCONTRACT" }, select: { handover: true, supplierId: true, quotes: { select: { createdAt: true, supplier: { select: { name: true } } } } } },
  purchaseOrders: { where: { kind: "SUBCONTRACT", status: { not: "CANCELLED" } }, select: { orderedAt: true, closedAt: true, supplier: { select: { name: true } }, milestones: { orderBy: { at: "asc" }, select: { assetId: true, stage: true, at: true } } } },
  assets: { select: { assetId: true } },
} satisfies Prisma.ServiceOrderSelect;
type Order = Prisma.ServiceOrderGetPayload<{ select: typeof ORDER }>;

/** When the order first reached each status (the machines' STATUS_CHANGED events carry it). */
async function statusTimes(ids: string[]): Promise<Map<string, Record<string, Date>>> {
  const out = new Map<string, Record<string, Date>>();
  if (!ids.length) return out;
  // … and when its first machine was taken in: an ERTH that took in machines of several orders is not the order's own document, its intake events are
  const evs = await prisma.assetEvent.findMany({ where: { type: { in: ["STATUS_CHANGED", "RECEIVED_WORKSHOP"] }, serviceOrderId: { in: ids } }, orderBy: { occurredAt: "asc" }, select: { type: true, serviceOrderId: true, occurredAt: true, payload: true } });
  for (const e of evs) {
    const to = e.type === "RECEIVED_WORKSHOP" ? "_TAKEN_IN" : (e.payload as { orderStatusTo?: string } | null)?.orderStatusTo;
    if (!to || !e.serviceOrderId) continue;
    const m = out.get(e.serviceOrderId) ?? {};
    m[to] ??= e.occurredAt;
    out.set(e.serviceOrderId, m);
  }
  return out;
}

/** What the documents of one order prove, each with its date. */
export function factsOf(o: Order, st: Record<string, Date> = {}): Facts {
  const hand = o.inquiries.map((q) => (q.handover as { at?: string } | null)?.at).filter(Boolean).map((s) => new Date(s as string)).filter((d) => !Number.isNaN(d.getTime()));
  const ms = o.purchaseOrders.flatMap((p) => p.milestones);
  const custody = o.assets.map((a) => custodyOf(ms.filter((m) => m.assetId === a.assetId).map((m) => m.stage as PartnerStageKind)));
  const back = o.assets.length > 0 && o.purchaseOrders.length > 0 && custody.every((c) => c === "RETURNED" || c === "PASSED");
  const passed = o.assets.length > 0 && o.purchaseOrders.length > 0 && custody.every((c) => c === "PASSED");
  const jobs = o.repairJobs;
  return {
    start: o.reportedAt,
    received: min([...o.documents.map((d) => d.issuedAt), st._TAKEN_IN]),
    assigned: o.assigneeId ? (st.ASSIGNED ?? min(o.inspections.map((i) => i.inspectedAt)) ?? o.reportedAt) : null,
    inspected: min(o.inspections.map((i) => i.inspectedAt)),
    quoted: o.quoteSentAt,
    customerPo: o.quoteConfirmedAt,
    handover: min([...hand, ...ms.filter((m) => m.stage === "SENT").map((m) => m.at)]),
    partnerQuoted: min(o.inquiries.flatMap((q) => q.quotes.map((x) => x.createdAt))),
    poth: min(o.purchaseOrders.map((p) => p.orderedAt)),
    returned: back ? max(ms.filter((m) => m.stage === "RETURNED").map((m) => m.at)) : null,
    retested: passed ? max(ms.filter((m) => m.stage === "RETEST_PASSED").map((m) => m.at)) : null,
    repaired: st.ACCEPTANCE_PENDING ?? (jobs.length && jobs.every((j) => j.finishedAt) ? max(jobs.map((j) => j.finishedAt)) : null),
    delivered: min(o.deliveries.map((d) => d.signedAt)),
    accepted: o.acceptance?.acceptedAt ?? st.ACCEPTED ?? null,
    invoiced: min(o.taxInvoices.map((t) => t.issuedAt)) ?? min(o.invoices.map((i) => i.issuedAt)),
    paid: o.invoices.length && o.invoices.every((i) => i.paidAt) ? max(o.invoices.map((i) => i.paidAt)) : null,
    supplierPaid: o.purchaseOrders.length && o.purchaseOrders.every((p) => p.closedAt) ? max(o.purchaseOrders.map((p) => p.closedAt)) : null,
  };
}

// ───────────── the playbooks ─────────────

export interface PlaybookRow { id: string; key: PlaybookKey; version: number; steps: Step[]; changes: Change[] | null; by: string; createdAt: Date }
const asRow = (p: { id: string; key: string; version: number; steps: unknown; changes: unknown; by: string; createdAt: Date }): PlaybookRow => ({ ...p, key: p.key as PlaybookKey, steps: p.steps as Step[], changes: (p.changes as Change[] | null) ?? null });

/** The playbooks that stand now, by key. The first call writes version 1 of each from the seed. */
export async function playbooks(): Promise<Record<PlaybookKey, PlaybookRow>> {
  let rows = await prisma.playbook.findMany({ where: { active: true } });
  const missing = PLAYBOOK_KEYS.filter((k) => !rows.some((r) => r.key === k));
  if (missing.length) {
    await prisma.playbook.createMany({ data: missing.map((k) => ({ key: k, version: 1, steps: SEED[k] as unknown as Prisma.InputJsonValue, by: "SEED" })), skipDuplicates: true });
    rows = await prisma.playbook.findMany({ where: { active: true } });
  }
  return Object.fromEntries(PLAYBOOK_KEYS.map((k) => [k, asRow(rows.filter((r) => r.key === k).sort((a, b) => b.version - a.version)[0])])) as Record<PlaybookKey, PlaybookRow>;
}

// ───────────── where every order stands ─────────────

export interface FlowRow {
  no: string; customer: string; mode: string; playbook: PlaybookKey; step: string; cat: Step["cat"]; holder: Holder;
  /** who it waits for, as shown: one of ours, or the supplier / customer outside */
  holderName: string;
  /** who of ours has to move it or chase it */
  ownerId: string | null; ownerName: string; leadId: string | null;
  since: Date; daysIn: number; usual: number; n?: number; late: 0 | 1 | 2 | 3; href: string;
  /** the order's total — the money waiting behind the step (ranks it in the ledger) */
  total: number;
}

const PAGE: Record<string, string> = { receive: "receive", handover: "partner", partnerQuote: "partner", poth: "partner", partnerRepair: "partner", retest: "partner", quote: "quote", customerPo: "confirm", assign: "assign", inspect: "inspect", repair: "repair", maintain: "maintain", deliver: "deliver", accept: "accept", invoice: "invoice", collect: "payment" };
export const flowHref = (no: string, step: string) => (step === "paySupplier" ? "/finance/payables" : PAGE[step] ? `/service-orders/${no}/${PAGE[step]}` : `/service-orders/${no}`);

type Staff = { id: string; name: string; nameLocal: string | null; managerId: string | null; role: string; extraRoles: string[] };
const nameOf = (p: { name: string; nameLocal: string | null } | null | undefined) => (p ? p.nameLocal || p.name : "");

function owner(o: Order, h: Holder | "L2C", staff: Staff[]): { id: string | null; name: string; leadId: string | null } {
  const of = (p: { id: string; name: string; nameLocal: string | null; managerId: string | null } | null | undefined) => (p ? { id: p.id, name: nameOf(p), leadId: p.managerId } : null);
  const byRole = (r: string) => of(staff.find((s) => s.role === r) ?? staff.find((s) => s.extraRoles.includes(r)));
  const sales = of(o.sales) ?? of(o.createdBy);
  // L2C (朱总 2026-12-15): invoicing and collecting are the order's Sales person's — the one on the order, else whoever
  // opened it when that is a Sales person; an order with nobody in Sales on it stays with finance
  const inSales = (p: { id: string } | null | undefined) => !!p && staff.some((x) => x.id === p.id && (x.role === "SALES" || x.extraRoles.includes("SALES")));
  if (h === "L2C") return (inSales(o.sales) ? of(o.sales) : inSales(o.createdBy) ? of(o.createdBy) : null) ?? byRole("FINANCE") ?? byRole("MD") ?? { id: null, name: "", leadId: null };
  const got = h === "ENGINEER" ? of(o.assignee) ?? sales : h === "SALES" ? sales : h === "PURCHASING" || h === "LOGISTICS" ? byRole("PURCHASING") ?? sales : h === "FINANCE" ? byRole("FINANCE") : h === "MD" ? byRole("MD") : null;
  return got ?? byRole("MD") ?? { id: null, name: "", leadId: null };
}

function rowOf(o: Order, st: Record<string, Date> | undefined, books: Record<PlaybookKey, PlaybookRow>, staff: Staff[], now: Date): FlowRow | null {
  const key = playbookFor(o.mode), steps = books[key].steps;
  const pos = position(steps, factsOf(o, st), now);
  if (!pos) return null;
  // 开票、收款 belong to L2C, whatever an older playbook version still says (FINANCE): the order's Sales person owns them
  const l2c = pos.step.key === "invoice" || pos.step.key === "collect";
  const s0 = pos.step, mine = owner(o, l2c ? "L2C" : s0.chaser ?? s0.holder, staff);
  const s = l2c ? { ...s0, ...(s0.key === "invoice" ? { holder: "SALES" as Holder } : { chaser: "SALES" as Holder }) } : s0;
  const outside = s.holder === "SUPPLIER" ? o.purchaseOrders[0]?.supplier.name ?? o.inquiries.flatMap((q) => q.quotes)[0]?.supplier.name ?? (o.inquiries[0]?.handover as { supplierName?: string } | null)?.supplierName ?? "" : s.holder === "CUSTOMER" ? o.customer.name : "";
  return { no: o.no, customer: o.customer.name, mode: o.mode, playbook: key, step: s.key, cat: s.cat, holder: s.holder, holderName: outside || mine.name, ownerId: mine.id, ownerName: mine.name, leadId: mine.leadId,
    since: pos.since, daysIn: pos.daysIn, usual: s.days, n: s.n, late: s.holder === "SYSTEM" ? 0 : lateness(pos.daysIn, s.days), href: flowHref(o.no, s.key), total: Number(o.total ?? 0) };
}

async function staffList(): Promise<Staff[]> {
  return prisma.employee.findMany({ where: { active: true }, orderBy: { code: "asc" }, select: { id: true, name: true, nameLocal: true, managerId: true, role: true, extraRoles: true } }) as Promise<Staff[]>;
}

/** Every open order: where it stands. Kept for a minute — the bell of every page reads it. */
let kept: { at: number; rows: Promise<FlowRow[]> } | null = null;
async function allRows(now = new Date()): Promise<FlowRow[]> {
  if (kept && Date.now() - kept.at < 60_000) return kept.rows;
  const rows = (async () => {
    const [orders, books, staff] = await Promise.all([prisma.serviceOrder.findMany({ where: { status: { in: [...OPEN] } }, select: ORDER, take: 2000 }), playbooks(), staffList()]);
    const st = await statusTimes(orders.map((o) => o.id));
    return orders.map((o) => rowOf(o, st.get(o.id), books, staff, now)).filter((r): r is FlowRow => !!r).sort((a, b) => b.late - a.late || b.daysIn / Math.max(b.usual, 0.5) - a.daysIn / Math.max(a.usual, 0.5));
  })();
  kept = { at: Date.now(), rows };
  rows.catch(() => { kept = null; });
  return rows;
}
export function forgetFlow() { kept = null; }
/** Every open order with the step it stands at — for 芒果's ledger (src/server/agent.ts), not limited to what one person may see. */
export const openSteps = (now = new Date()) => allRows(now);

/** The open orders the person may see: where each stands. Longest overdue first. */
export async function flowBoard(me: { id: string; role: string; extraRoles?: string[] | null }, now = new Date()): Promise<FlowRow[]> {
  const rows = await allRows(now);
  if (hasRole(me, "MD") || can.allOrders(me)) return rows;
  const mine = new Set((await prisma.serviceOrder.findMany({ where: { status: { in: [...OPEN] }, ...(await orderScope(me as Parameters<typeof orderScope>[0])) }, select: { no: true } })).map((o) => o.no));
  return rows.filter((r) => mine.has(r.no));
}

/** For the bell: the steps standing too long that this person holds, leads or (the MD) must hear about. Steps the bell already names are left out. */
const BELL_HAS = new Set(["assign", "customerPo", "collect", "paySupplier"]);
export async function flowNotices(me: { id: string; role: string; extraRoles?: string[] | null }, now = new Date()): Promise<FlowRow[]> {
  const md = hasRole(me, "MD");
  return (await allRows(now)).filter((r) => !BELL_HAS.has(r.step) && ((r.late >= 1 && r.ownerId === me.id) || (r.late >= 2 && r.leadId === me.id) || (r.late >= 3 && md))).slice(0, 30);
}

// ───────────── the hourly run ─────────────

const real = { NOT: { no: { startsWith: "TEST-" } } } satisfies Prisma.ServiceOrderWhereInput; // 测试号段 teaches nothing

/** Write down the step each open order stands at; close the step it left with the days it took. */
export async function syncSteps(now = new Date()): Promise<{ entered: number; left: number }> {
  const [orders, books, staff, open] = await Promise.all([
    prisma.serviceOrder.findMany({ where: { status: { in: [...OPEN] } }, select: ORDER, take: 2000 }), playbooks(), staffList(),
    prisma.flowEvent.findMany({ where: { kind: "ENTER", endedAt: null }, select: { id: true, serviceOrderId: true, step: true, at: true } }),
  ]);
  const st = await statusTimes(orders.map((o) => o.id));
  const standing = new Map(open.map((e) => [e.serviceOrderId!, e]));
  let entered = 0, left = 0;
  const close = (e: { id: string; at: Date }, at: Date) => prisma.flowEvent.update({ where: { id: e.id }, data: { endedAt: at, actualDays: Math.max(0, Math.round(((at.getTime() - e.at.getTime()) / DAY) * 100) / 100) } });
  for (const o of orders) {
    const r = rowOf(o, st.get(o.id), books, staff, now), was = standing.get(o.id);
    standing.delete(o.id);
    if (was && r?.step === was.step) continue;
    if (was) { await close(was, r ? (r.since > was.at ? r.since : now) : now); left++; }
    if (r) { await prisma.flowEvent.create({ data: { kind: "ENTER", at: r.since, serviceOrderId: o.id, playbook: r.playbook, step: r.step, holderId: r.ownerId, expectedDays: r.usual, detail: { no: o.no, version: books[r.playbook].version, holder: r.holder } } }); entered++; }
  }
  for (const e of standing.values()) { await close(e, now); left++; } // the order is closed, declined or cancelled
  return { entered, left };
}

/** Relearn the usual days of every step from the orders of the last year. A playbook that changes gets a new version. */
export async function learnPlaybooks(now = new Date()): Promise<{ key: PlaybookKey; version: number; changes: Change[] }[]> {
  const orders = await prisma.serviceOrder.findMany({ where: { reportedAt: { gte: new Date(now.getTime() - 365 * DAY) }, status: { notIn: ["CANCELLED"] }, ...real }, select: ORDER, take: 5000 });
  const [st, books] = await Promise.all([statusTimes(orders.map((o) => o.id)), playbooks()]);
  const samples: Record<string, Record<string, number[]>> = {};
  for (const o of orders) {
    const key = playbookFor(o.mode);
    // a person's step that follows the one before within the hour was typed in one sitting (old jobs entered after the fact): it says nothing about how long the step takes
    for (const p of passedSteps(books[key].steps, factsOf(o, st.get(o.id)))) if (p.days > 0 || books[key].steps.find((s) => s.key === p.key)?.holder === "SYSTEM") ((samples[key] ??= {})[p.key] ??= []).push(p.days);
  }
  const out: { key: PlaybookKey; version: number; changes: Change[] }[] = [];
  for (const key of PLAYBOOK_KEYS) {
    const cur = books[key], { steps, changes } = relearn(cur.steps, samples[key] ?? {}, 5);
    if (!changes.length) {
      if (JSON.stringify(steps) !== JSON.stringify(cur.steps)) await prisma.playbook.update({ where: { id: cur.id }, data: { steps: steps as unknown as Prisma.InputJsonValue } }); // only the counts moved
      continue;
    }
    const version = cur.version + 1;
    await prisma.$transaction([
      prisma.playbook.updateMany({ where: { key, active: true }, data: { active: false } }),
      prisma.playbook.create({ data: { key, version, steps: steps as unknown as Prisma.InputJsonValue, changes: changes as unknown as Prisma.InputJsonValue, by: "SYSTEM" } }),
      prisma.flowEvent.create({ data: { kind: "LEARN", playbook: key, detail: { version, changes } as unknown as Prisma.InputJsonValue } }),
    ]);
    out.push({ key, version, changes });
  }
  return out;
}

/** A person takes the last change back: the version before stands again (the newer one is kept, switched off). */
export async function takeBackPlaybook(key: string, actorCode: string) {
  const actor = await prisma.employee.findUniqueOrThrow({ where: { code: actorCode } });
  if (!hasRole(actor, "MD")) throw new Error("FORBIDDEN");
  const all = await prisma.playbook.findMany({ where: { key }, orderBy: { version: "desc" } });
  const cur = all.find((p) => p.active), before = cur ? all.find((p) => p.version < cur.version) : null;
  const undone = (cur?.changes as unknown as Change[] | null) ?? [];
  if (!cur || !before || !undone.length) throw new Error("PLAYBOOK_NO_EARLIER");
  // what a person put back stands as a new version, and those steps are held: the next run does not repeat the change
  const version = all[0].version + 1, was = new Map((before.steps as unknown as Step[]).map((s) => [s.key, s]));
  const steps = (cur.steps as unknown as Step[]).map((s) => (undone.some((c) => c.step === s.key) ? { ...s, days: was.get(s.key)?.days ?? s.days, n: undefined, held: true } : s));
  await prisma.$transaction([
    prisma.playbook.updateMany({ where: { key, active: true }, data: { active: false } }),
    prisma.playbook.create({ data: { key, version, steps: steps as unknown as Prisma.InputJsonValue, changes: undone.map((c) => ({ step: c.step, from: c.to, to: c.from, n: c.n })) as unknown as Prisma.InputJsonValue, by: actor.code } }),
    prisma.auditLog.create({ data: { actorId: actor.id, action: "PLAYBOOK_TAKEN_BACK", target: key, detail: { from: cur.version, to: version } } }),
  ]);
  return version;
}

/** One run of the dispatcher (hourly from the server's start hook). */
export async function flowTick() {
  const s = await syncSteps();
  const learned = await learnPlaybooks();
  forgetFlow();
  return { ...s, learned };
}

// ───────────── what the system did lately, and the scoreboard ─────────────

export async function recentFlowEvents(days = 14) {
  return prisma.flowEvent.findMany({ where: { kind: { in: ["LEARN", "CASH"] }, at: { gte: new Date(Date.now() - days * DAY) } }, orderBy: { at: "desc" }, take: 30 });
}

export interface Score { doorDays: number | null; doorN: number; rework: number | null; reworkN: number; margin: number | null; marginN: number; collectDays: number | null; collectN: number; taken: number; offered: number; stepsRight: number | null; stepsN: number }
/** 记分牌 (朱总 2026-11-30): 进门到交付的天数、返修率、毛利、回款天数、它自己的成绩. The last 90 days; MD only (the caller checks). */
export async function scoreboard(now = new Date()): Promise<Score> {
  const from = new Date(now.getTime() - 90 * DAY);
  const [done, paid, acts, steps] = await Promise.all([
    prisma.serviceOrder.findMany({ where: { acceptance: { acceptedAt: { gte: from } }, ...real }, select: { id: true, mode: true, currency: true, reportedAt: true, subtotal: true, costTotal: true, acceptance: { select: { acceptedAt: true } }, deliveries: { where: { status: "SIGNED" }, select: { signedAt: true } }, documents: { where: { type: "ER", voidedAt: null }, select: { issuedAt: true } }, assets: { select: { assetId: true } } } }),
    prisma.invoice.findMany({ where: { paidAt: { gte: from }, cancelledAt: null, serviceOrder: real }, select: { issuedAt: true, paidAt: true } }),
    prisma.aiAction.groupBy({ by: ["status"], where: { createdAt: { gte: from } }, _count: true }),
    prisma.flowEvent.findMany({ where: { kind: "ENTER", endedAt: { gte: from }, expectedDays: { not: null } }, select: { expectedDays: true, actualDays: true } }),
  ]);
  const repairs = done.filter((o) => o.mode === "REPAIR" || o.mode === "PARTNER_REPAIR");
  const door = repairs.map((o) => { const a = min(o.documents.map((d) => d.issuedAt)) ?? o.reportedAt, b = min(o.deliveries.map((d) => d.signedAt)) ?? o.acceptance!.acceptedAt!; return Math.max(0, (b.getTime() - a.getTime()) / DAY); });
  // 返修: the same machine reported again within 90 days of the acceptance
  let again = 0;
  for (const o of repairs) {
    const ids = o.assets.map((a) => a.assetId), at = o.acceptance!.acceptedAt!;
    if (ids.length && (await prisma.serviceOrder.count({ where: { id: { not: o.id }, mode: { in: ["REPAIR", "PARTNER_REPAIR"] }, reportedAt: { gt: at, lte: new Date(at.getTime() + 90 * DAY) }, assets: { some: { assetId: { in: ids } } } } }))) again++;
  }
  const thb = done.filter((o) => o.currency === "THB" && o.subtotal != null && o.costTotal != null && Number(o.subtotal) > 0);
  const sub = thb.reduce((s, o) => s + Number(o.subtotal), 0), cost = thb.reduce((s, o) => s + Number(o.costTotal), 0);
  const count = (s: string) => acts.find((a) => a.status === s)?._count ?? 0;
  const close = steps.filter((e) => e.actualDays != null);
  return {
    doorDays: door.length ? Math.round(median(door) * 10) / 10 : null, doorN: door.length,
    rework: repairs.length ? again / repairs.length : null, reworkN: repairs.length,
    margin: sub > 0 ? (sub - cost) / sub : null, marginN: thb.length,
    collectDays: paid.length ? Math.round(median(paid.map((i) => Math.max(0, (i.paidAt!.getTime() - i.issuedAt.getTime()) / DAY))) * 10) / 10 : null, collectN: paid.length,
    taken: count("DONE"), offered: count("DONE") + count("CANCELLED") + count("FAILED"),
    // 判断对结果: of the steps that ended, how many took no longer than one and a half times the days expected
    stepsRight: close.length ? close.filter((e) => Number(e.actualDays) <= Math.max(1, Number(e.expectedDays) * 1.5)).length / close.length : null, stepsN: close.length,
  };
}
