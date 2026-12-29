/**
 * 芒果 (ESTH26000) keeps the ledger and moves the work (朱总 2026-12-12: "一本账是肯定的"; "一个 agent 应当如何设计？";
 * "给 Agent 一个特殊编号 ESTH26000"). One loop, run on every save (`afterAction`, from `guarded()`), every few minutes
 * (src/instrumentation.ts) and whenever a page finds a person's ledger stale:
 *
 *   1. 护栏 — what waits for an approval and keeps to its rule is approved now, in 芒果's name (src/server/guardrails.ts);
 *      whoever asked gets a receipt;
 *   2. 一本账 — for every person: each next step that is theirs, worked out from the records (the bell's rules in
 *      src/server/notify.ts, and the step every open order stands at in src/server/flow.ts), written as a `Duty`;
 *      ranked by who is waiting, the money, how late, the customer's weight (src/lib/agent.ts `rank`); a duty the
 *      records no longer call for is closed — with who did it and when, from the audit log;
 *   3. 回执 — an approval that closes tells the person who asked for it, at once.
 *
 * The bell, the home page and the "接下来" after a save read this table; nothing is ticked by hand.
 * Everything here is deterministic: the model is not asked what comes next.
 */
import type { Prisma } from "@prisma/client";
import { prisma } from "@/lib/db";
import { MANGO_CODE, rank, type Why } from "@/lib/agent";
import type { Notice } from "@/lib/notify";
import { mango } from "@/server/mango";

const DAY = 86_400_000;
type Person = { id: string; code: string; role: string; extraRoles: string[]; approver: boolean; managerId: string | null; name: string; nameLocal: string | null };
const PERSON = { id: true, code: true, role: true, extraRoles: true, approver: true, managerId: true, name: true, nameLocal: true } as const;
const nameOf = (p: { name: string; nameLocal: string | null; code?: string }) => (p.code === MANGO_CODE ? "芒果" : p.nameLocal || p.name);
const orderOf = (href: string) => /\/service-orders\/([A-Z0-9-]+)/.exec(href)?.[1] ?? null;

/** Customers by their share of the last twelve months' invoiced sales — a big customer's line stands a little higher. */
async function customerWeights(now: Date): Promise<Map<string, number>> {
  const rows = await prisma.invoice.findMany({ where: { cancelledAt: null, issuedAt: { gte: new Date(now.getTime() - 365 * DAY) } }, select: { amountDue: true, serviceOrder: { select: { customer: { select: { name: true } } } } } });
  const by = new Map<string, number>(); let all = 0;
  for (const r of rows) { const v = Number(r.amountDue ?? 0); all += v; const n = r.serviceOrder.customer.name; by.set(n, (by.get(n) ?? 0) + v); }
  return new Map([...by].map(([k, v]) => [k, all > 0 ? v / all : 0]));
}

/** Who acted on a thing since a moment: the latest audit row on the record (or its order), and what they did. */
async function lastActor(refs: string[], since: Date, notId?: string) {
  const a = await prisma.auditLog.findFirst({ where: { target: { in: refs.filter(Boolean) }, at: { gte: since }, ...(notId ? { actorId: { not: notId } } : {}) }, orderBy: { at: "desc" }, select: { action: true, at: true, actor: { select: { code: true, name: true, nameLocal: true } } } });
  return a ? { by: nameOf(a.actor), code: a.actor.code, action: a.action, at: a.at.toISOString() } : null;
}

type Item = Notice & { source: "STEP" | "WATCH"; extraWhy?: Why[] };

/** Everything that is this person's turn now. */
async function itemsFor(p: Person, steps: Awaited<ReturnType<typeof import("@/server/flow").openSteps>>, now: Date): Promise<Item[]> {
  const { noticesFor } = await import("@/server/notify");
  const mine = steps.filter((r) => r.ownerId === p.id && r.holder !== "SYSTEM");
  const owned = new Set(mine.map((r) => r.no));
  // a step that stands too long is said once — as the step itself, with its lateness — to whoever holds it; leads and the MD still hear of it as before
  const notes = (await noticesFor(p as Parameters<typeof noticesFor>[0], now, { all: true })).filter((n) => !(n.kind === "flowStuck" && owned.has(n.ref)));
  const named = new Set(notes.flatMap((n) => [n.ref, orderOf(n.href)]).filter(Boolean) as string[]);
  const out: Item[] = notes.map((n) => ({ ...n, source: "STEP" as const }));
  for (const r of mine) {
    if (named.has(r.no)) continue; // the bell already names this order for this person: one line, not two
    const outside = r.holder === "SUPPLIER" || r.holder === "CUSTOMER";
    const days = Math.round(r.usual - r.daysIn);
    out.push({ id: `step_${r.step}:${r.no}`, kind: `step_${r.step}`, level: days < 0 ? "late" : "soon", days, ref: r.no, who: outside ? `${r.customer} · ${r.holderName}` : r.customer, href: r.href, amount: r.total || undefined,
      source: outside && days >= 0 ? "WATCH" : "STEP", extraWhy: [{ k: outside ? "waitsOn" : "stepIn", n: Math.round(r.daysIn * 10) / 10, v: outside ? r.holderName : String(r.usual) }] });
  }
  return oneLinePerOrder(out);
}

/**
 * 一张单子一行 (朱总 2026-12-14: the same order stood two or three times on the MD's list — margin to approve, stuck at a
 * step, waiting for the customer). The lines about one order become one: the one that asks most of this person stands
 * (an approval before work, work before what is only to know, then the latest), the others go into its reasons.
 */
const WEIGHT = (n: Item) => (n.kind === "marginApproval" || n.kind === "termsRelease" ? 0 : n.source === "WATCH" ? 2 : 1);
export function oneLinePerOrder(items: Item[]): Item[] {
  const byOrder = new Map<string, Item[]>(), rest: Item[] = [];
  for (const n of items) {
    const o = orderOf(n.href) ?? (/^[A-Z]{2,5}\d{9,}$/.test(n.ref) && n.href.startsWith("/service-orders/") ? n.ref : null);
    if (!o) { rest.push(n); continue; }
    byOrder.set(o, [...(byOrder.get(o) ?? []), n]);
  }
  for (const list of byOrder.values()) {
    const sorted = [...list].sort((a, b) => WEIGHT(a) - WEIGHT(b) || a.days - b.days);
    const [head, ...others] = sorted;
    rest.push(others.length ? { ...head, days: Math.min(...list.map((x) => x.days)), extraWhy: [...others.map((x) => ({ k: "also", v: x.kind })), ...(head.extraWhy ?? [])] } : head);
  }
  return rest;
}

const locks = new Map<string, Promise<unknown>>();
const synced = new Map<string, number>();

/**
 * Bring one person's ledger in line with the records. New duties are written with what made them this person's turn;
 * duties no longer called for are closed with who did it. Never runs twice at once for the same person.
 */
export async function syncPerson(p: Person, ctx?: { steps?: Awaited<ReturnType<typeof import("@/server/flow").openSteps>>; weights?: Map<string, number>; now?: Date }): Promise<{ opened: number; closed: number }> {
  const prev = locks.get(p.id);
  const run = (async () => {
    if (prev) await prev.catch(() => {});
    const now = ctx?.now ?? new Date();
    const { openSteps } = await import("@/server/flow");
    const [steps, weights] = await Promise.all([ctx?.steps ?? openSteps(now), ctx?.weights ?? customerWeights(now)]);
    const items = await itemsFor(p, steps, now);
    const open = await prisma.duty.findMany({ where: { employeeId: p.id, closedAt: null, source: { in: ["STEP", "WATCH"] } } });
    const byKey = new Map(open.map((d) => [d.key, d]));
    let opened = 0, closed = 0;
    const seen = new Set<string>();
    for (const n of items) {
      if (seen.has(n.id)) continue;
      seen.add(n.id);
      const r = rank({ kind: n.kind, days: n.days, amount: n.amount, weight: n.who ? weights.get(n.who.split(" · ")[0]) : 0, source: n.source });
      const why = [...(n.hold ?? []).map((v) => ({ k: "hold", v })), ...(n.extraWhy ?? []), ...r.why].slice(0, 5);
      const data = { kind: n.kind, ref: n.ref, who: n.who ?? null, href: n.href, days: n.days, amount: n.amount ?? null, score: r.score, lane: r.lane, source: n.source, why: why as unknown as Prisma.InputJsonValue };
      const had = byKey.get(n.id);
      if (had) {
        if (had.days !== data.days || had.score !== data.score || had.lane !== data.lane || had.who !== data.who || had.href !== data.href || JSON.stringify(had.why) !== JSON.stringify(why)) await prisma.duty.update({ where: { id: had.id }, data });
        continue;
      }
      const cause = await lastActor([n.ref, orderOf(n.href) ?? ""], new Date(now.getTime() - 30 * 60_000), p.id);
      await prisma.duty.create({ data: { ...data, employeeId: p.id, key: n.id, cause: cause ? (cause as unknown as Prisma.InputJsonValue) : undefined, openedAt: now } });
      opened++;
    }
    for (const d of open) {
      if (seen.has(d.key)) continue;
      const by = await lastActor([d.ref, orderOf(d.href) ?? ""], new Date(d.openedAt.getTime() - 60_000));
      await prisma.duty.update({ where: { id: d.id }, data: { closedAt: now, closedBy: by?.by ?? null, closedHow: by?.action ?? null } });
      closed++;
      if (by) await receiptFor(d.kind, d.ref, by, now).catch((e) => console.warn(`[agent] receipt ${d.key}: ${(e as Error).message.slice(0, 120)}`));
    }
    synced.set(p.id, Date.now());
    return { opened, closed };
  })();
  locks.set(p.id, run);
  try { return await run; } finally { if (locks.get(p.id) === run) locks.delete(p.id); }
}

/**
 * 回执: an approval was decided — tell whoever asked for it, as a line of its own that says who decided and when. The
 * MD's 批准 no longer vanishes without the other side hearing of it (朱总 2026-12-12 "批准完之后…没有明确的发生状态的改变").
 */
export async function receiptFor(kind: string, ref: string, by: { by: string; code: string; action: string; at: string }, now = new Date()) {
  let to: { code?: string | null; id?: string | null } | null = null, href = "", who = by.by;
  if (kind === "poApprove") { const po = await prisma.purchaseOrder.findUnique({ where: { no: ref }, select: { approvalAskedBy: true, approvedAt: true, approvalNote: true } }); if (!po) return; to = { code: po.approvalAskedBy }; href = `/purchasing/orders/${ref}`; kind = po.approvedAt ? "poApproved" : "poRefused"; if (!po.approvedAt && po.approvalNote) who = `${by.by} · ${po.approvalNote}`; }
  else if (kind === "payApprove") { const p = await prisma.supplierPayment.findUnique({ where: { no: ref }, select: { id: true, requestedBy: true, status: true, decisionNote: true } }); if (!p) return; to = { code: p.requestedBy }; href = `/finance/payables#${ref}`; kind = p.status === "REJECTED" ? "payRefused" : "payApproved"; if (p.status === "REJECTED" && p.decisionNote) who = `${by.by} · ${p.decisionNote}`; }
  else if (kind === "rcApprove") { const r = await prisma.receiptRequest.findFirst({ where: { invoice: { no: ref } }, orderBy: { requestedAt: "desc" }, select: { requestedBy: true, status: true, invoice: { select: { serviceOrder: { select: { no: true } } } } } }); if (!r) return; to = { code: r.requestedBy }; href = `/service-orders/${r.invoice.serviceOrder.no}/payment`; kind = r.status === "REJECTED" ? "rcRefused" : "rcApproved"; }
  else if (kind === "marginApproval" || kind === "termsRelease") { const o = await prisma.serviceOrder.findUnique({ where: { no: ref }, select: { salesId: true, createdById: true, marginApproval: true } }); if (!o) return; to = { id: o.salesId ?? o.createdById }; href = `/service-orders/${ref}/quote`; kind = kind === "termsRelease" ? "termsReleased" : o.marginApproval === "REJECTED" ? "marginRefused" : "marginApproved"; }
  else if (kind === "expenseApprove") { const c = await prisma.expenseClaim.findFirst({ where: { no: ref }, select: { employeeId: true, status: true } }); if (!c) return; to = { id: c.employeeId }; href = "/finance/expenses"; kind = c.status === "REJECTED" ? "expenseRefused" : "expenseApproved"; }
  else return;
  const p = to.id ? await prisma.employee.findUnique({ where: { id: to.id }, select: { id: true, code: true, active: true } }) : to.code ? await prisma.employee.findUnique({ where: { code: to.code }, select: { id: true, code: true, active: true } }) : null;
  if (!p || !p.active || p.code === by.code) return; // nobody to tell, or they decided it themselves
  const key = `rcpt_${kind}:${ref}`;
  if (await prisma.duty.findFirst({ where: { employeeId: p.id, key, closedAt: null } })) return;
  const r = rank({ kind: `rcpt_${kind}`, days: 0, source: "RECEIPT" });
  await prisma.duty.create({ data: { employeeId: p.id, key, source: "RECEIPT", kind: `rcpt_${kind}`, ref, who, href, days: 0, score: r.score, lane: "KNOW", why: [{ k: "by", v: by.by }] as unknown as Prisma.InputJsonValue, cause: by as unknown as Prisma.InputJsonValue, openedAt: now } });
}

// ───────────── the loop ─────────────

let running: Promise<void> | null = null, again = false, timer: ReturnType<typeof setTimeout> | null = null;

/** The whole pass: guardrails, then every person's ledger. One at a time; a nudge during a pass makes one more pass. */
export async function sweep(now = new Date()): Promise<{ approved: number; opened: number; closed: number }> {
  const t0 = Date.now();
  const totals = { approved: 0, opened: 0, closed: 0 };
  await mango();
  const { runGuardrails } = await import("@/server/guardrails");
  for (const a of await runGuardrails(now).catch((e) => { console.error("[agent] guardrails", e); return []; })) if (a.approved) totals.approved++; // receipts are written by the guardrails themselves
  // 24 小时比价到点 (rule 132): the draft POTH nobody handed on goes to the MD as it stands
  await (await import("@/server/parts-desk")).closeCompares(now).catch((e) => console.warn(`[agent] compares: ${(e as Error).message.slice(0, 160)}`));
  const { openSteps, forgetFlow } = await import("@/server/flow");
  forgetFlow();
  const [steps, weights, people] = await Promise.all([openSteps(now), customerWeights(now), prisma.employee.findMany({ where: { active: true, kind: "CARBON" }, select: PERSON })]);
  for (const p of people) {
    try { const r = await syncPerson(p, { steps, weights, now }); totals.opened += r.opened; totals.closed += r.closed; }
    catch (e) { console.warn(`[agent] ledger ${p.code}: ${(e as Error).message.slice(0, 160)}`); }
  }
  // a receipt is read in a click; one nobody opened goes after three days
  await prisma.duty.updateMany({ where: { source: "RECEIPT", closedAt: null, openedAt: { lt: new Date(now.getTime() - 3 * DAY) } }, data: { closedAt: now, closedHow: "EXPIRED" } });
  const { forgetNotices } = await import("@/server/notify");
  forgetNotices();
  if (totals.approved || Date.now() - t0 > 5000) console.log(`[agent] sweep ${Date.now() - t0} ms: approved ${totals.approved}, opened ${totals.opened}, closed ${totals.closed}`);
  return totals;
}

/** Something changed: run a pass soon (two seconds, so a burst of saves makes one pass). Safe to call anywhere. */
export function nudge() {
  if (process.env.AGENT === "off") return;
  if (timer) return;
  timer = setTimeout(() => {
    timer = null;
    if (running) { again = true; return; }
    running = sweep().then(() => {}).catch((e) => console.error("[agent] sweep failed", e)).finally(() => { running = null; if (again) { again = false; nudge(); } });
  }, 2000);
}

/**
 * After a person saved or approved something (`guarded()`): their own ledger at once — so the line they just dealt with
 * is closed on the page they land on — and a pass for everyone else in two seconds.
 */
export async function afterAction(code: string) {
  if (process.env.AGENT === "off") return;
  const p = await prisma.employee.findUnique({ where: { code }, select: { ...PERSON, active: true, kind: true } });
  nudge();
  if (!p || !p.active || p.kind !== "CARBON") return;
  // the guardrails first, so that what this save made approvable is approved before the page is drawn
  const { runGuardrails } = await import("@/server/guardrails");
  await Promise.race([runGuardrails().catch(() => []), new Promise<[]>((r) => setTimeout(() => r([]), 2500))]);
  const { forgetFlow } = await import("@/server/flow");
  forgetFlow();
  // the page waits for this person's own ledger at most 2.5 s; past that it finishes in the background
  await Promise.race([syncPerson(p), new Promise((r) => setTimeout(r, 2500))]);
}

/** One person's ledger as the pages show it: what is open, best first, and what was done today. */
export async function ledgerFor(me: Person & { active?: boolean }) {
  if (process.env.AGENT !== "off" && (!synced.has(me.id) || Date.now() - (synced.get(me.id) ?? 0) > 120_000)) await syncPerson(me).catch((e) => console.warn(`[agent] ledger ${me.code}: ${(e as Error).message.slice(0, 160)}`));
  const today = new Date(new Date().toLocaleDateString("en-CA", { timeZone: "Asia/Bangkok" }) + "T00:00:00+07:00");
  const [open, done] = await Promise.all([
    prisma.duty.findMany({ where: { employeeId: me.id, closedAt: null }, orderBy: [{ score: "desc" }, { openedAt: "asc" }], take: 200 }),
    prisma.duty.findMany({ where: { employeeId: me.id, closedAt: { gte: today }, closedHow: { not: "EXPIRED" }, source: { not: "RECEIPT" } }, orderBy: { closedAt: "desc" }, take: 40 }),
  ]);
  return { open, done };
}
export type LedgerDuty = Awaited<ReturnType<typeof ledgerFor>>["open"][number];

/** What 芒果 did on its own today (the MD checks it, does not approve it). */
export async function mangoToday() {
  const m = await mango();
  const today = new Date(new Date().toLocaleDateString("en-CA", { timeZone: "Asia/Bangkok" }) + "T00:00:00+07:00");
  return prisma.auditLog.findMany({ where: { actorId: m.id, at: { gte: today } }, orderBy: { at: "desc" }, take: 100, select: { action: true, target: true, at: true, detail: true } });
}

/** A line opened from the bell: seen; a receipt is read and done. */
export async function openDuty(id: string, employeeId: string): Promise<string | null> {
  const d = await prisma.duty.findUnique({ where: { id } });
  if (!d || d.employeeId !== employeeId) return null;
  await prisma.duty.update({ where: { id }, data: { seenAt: d.seenAt ?? new Date(), ...(d.source === "RECEIPT" && !d.closedAt ? { closedAt: new Date(), closedHow: "READ" } : {}) } });
  return d.href;
}
