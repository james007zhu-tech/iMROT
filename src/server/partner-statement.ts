/**
 * 月度对账 (朱总 2026-12-24: "每月5日前按每一台自动对账，发给双方签字"). One statement per partner and month:
 *   · a row per machine the partner finished and our sales accepted (the 完成 of its present stay, verdict OK) up to the
 *     end of that month and not yet on an earlier statement — so nothing is ever left between two months;
 *   · the amount is the machine's own line of the partner's quote we took (the trip's freight share is in it); where no
 *     price can be read the row says so and the two sides settle it before signing — nothing is guessed;
 *   · written by the system from the 1st (hourly pass, `autoPartnerStatements`); the partner sees it in its portal and
 *     signs with its own sign-in, or says what it does not agree with; we sign as the MD or finance. An objection is
 *     answered by writing the statement again (`rewriteStatement`): the signatures start over.
 * The statement names machines by our label and serial number only — never a customer, our order or our price.
 */
import { prisma } from "@/lib/db";
import { audit } from "@/server/audit";
import { hasRole } from "@/lib/caps";
import { CHOICE_TEXT, type RepairChoice } from "@/lib/price-list";
import { lastPeriod, periodEnd, periodOk, statementState, type StatementLine, type StatementState } from "@/lib/partner-statement";
import { evidenceState, partnerDone, cycleOf } from "@/server/partner-flow";

const round2 = (n: number) => Math.round(n * 100) / 100;
type QLine = { lineNo: number; unitPrice: number; items?: { choice: string; label?: string }[] };

/** Every machine this partner has finished (accepted by our sales) before `until`, with its price. */
async function finishedMachines(supplierId: string, until: Date): Promise<StatementLine[]> {
  const pos = await prisma.purchaseOrder.findMany({
    where: { supplierId, kind: "SUBCONTRACT", status: { notIn: ["DRAFT", "CANCELLED"] } }, orderBy: { orderedAt: "asc" },
    select: { no: true, lines: true, milestones: { orderBy: { at: "asc" }, select: { assetId: true, stage: true, at: true, checkResult: true } }, inquiry: { select: { no: true, lines: true, quotes: { where: { supplierId }, orderBy: { createdAt: "desc" }, select: { selected: true, lines: true } } } } },
  });
  const ids = [...new Set(pos.flatMap((p) => p.milestones.map((m) => m.assetId)).filter((x): x is string => !!x))];
  const assets = new Map((ids.length ? await prisma.asset.findMany({ where: { id: { in: ids } }, select: { id: true, code: true, serialNumber: true } }) : []).map((a) => [a.id, a]));
  const out: StatementLine[] = [];
  for (const po of pos) {
    const machines = [...new Set(po.milestones.map((m) => m.assetId).filter((x): x is string => !!x))];
    for (const id of machines) {
      const a = assets.get(id); if (!a) continue;
      const ms = po.milestones.filter((m) => m.assetId === id), stages = ms.map((m) => m.stage as string);
      const verdict = evidenceState(ms, id);
      if (!partnerDone(stages) || verdict === "REDO" || verdict === "WAITING") continue;
      const stay = ms.slice(ms.length - cycleOf(stages).length);
      const done = stay.filter((m) => m.stage === "COMPLETED" || m.stage === "RETEST_PASSED").at(-1);
      if (!done || done.at >= until) continue;
      const il = ((po.inquiry?.lines as { lineNo: number; description: string; assetCode?: string }[] | null) ?? []).find((l) => l.assetCode === a.code);
      const quote = po.inquiry?.quotes.find((q) => q.selected) ?? po.inquiry?.quotes[0];
      const ql = il ? ((quote?.lines as unknown as QLine[] | null) ?? []).find((l) => l.lineNo === il.lineNo) : undefined;
      const poLines = (po.lines as { description?: string; amount?: number }[] | null) ?? [];
      const byPo = poLines.find((l) => a.serialNumber && (l.description ?? "").includes(a.serialNumber)) ?? (poLines.length === 1 && machines.length === 1 ? poLines[0] : undefined);
      const amount = ql?.unitPrice != null ? Number(ql.unitPrice) : byPo?.amount != null ? Number(byPo.amount) : null;
      const scope = (ql?.items ?? []).map((i) => (i.choice === "other" ? i.label ?? "" : CHOICE_TEXT[i.choice as RepairChoice]?.en ?? i.choice)).filter(Boolean).join("; ");
      out.push({ assetCode: a.code, serial: a.serialNumber ?? "", description: (il?.description ?? "").split(" — ")[0].slice(0, 160), scope, poNo: po.no, prNo: po.inquiry?.no ?? null, doneAt: done.at.toISOString(), amount: amount == null ? 0 : round2(amount), ...(amount == null ? { unpriced: true } : {}) });
    }
  }
  return out.sort((x, y) => x.doneAt.localeCompare(y.doneAt));
}
const keyOf = (l: { assetCode: string; poNo: string }) => `${l.poNo}|${l.assetCode}`;
/** The rows of one period: finished before its end and on no other statement of this partner. */
async function rowsFor(supplierId: string, period: string): Promise<StatementLine[]> {
  const others = await prisma.partnerStatement.findMany({ where: { supplierId, period: { not: period } }, select: { lines: true } });
  const taken = new Set(others.flatMap((s) => (s.lines as unknown as StatementLine[]).map(keyOf)));
  return (await finishedMachines(supplierId, periodEnd(period))).filter((l) => !taken.has(keyOf(l)));
}
const totalOf = (rows: StatementLine[]) => round2(rows.reduce((s, l) => s + l.amount, 0));

/** Write the statement of a period for one partner — once; nothing when no machine was finished. */
export async function writeStatement(supplierId: string, period: string) {
  if (!periodOk(period)) throw new Error(`STATEMENT_PERIOD:${period}`);
  if (await prisma.partnerStatement.findUnique({ where: { supplierId_period: { supplierId, period } } })) return null;
  const rows = await rowsFor(supplierId, period);
  if (!rows.length) return null;
  const s = await prisma.supplier.findUniqueOrThrow({ where: { id: supplierId }, select: { code: true, currency: true } });
  return prisma.partnerStatement.create({ data: { no: `${s.code ?? supplierId.slice(-6)}-${period}`, supplierId, period, currency: s.currency ?? "THB", lines: rows, total: totalOf(rows) } });
}
/** The hourly pass: from the 1st (Bangkok) last month's statement of every partner is written. Idempotent. */
export async function autoPartnerStatements(today = new Date()): Promise<string[]> {
  const period = lastPeriod(today), out: string[] = [];
  for (const p of await prisma.supplier.findMany({ where: { isPartner: true, active: true }, select: { id: true } })) { const s = await writeStatement(p.id, period); if (s) out.push(s.no); }
  return out;
}
const SHOW = { no: true, period: true, currency: true, lines: true, total: true, version: true, partnerSignedAt: true, partnerSignedBy: true, partnerNote: true, disputedAt: true, ourSignedAt: true, ourSignedBy: true, createdAt: true } as const;
const shape = <T extends { lines: unknown; total: unknown; partnerSignedAt: Date | null; ourSignedAt: Date | null; disputedAt: Date | null }>(s: T): Omit<T, "lines" | "total"> & { lines: StatementLine[]; total: number; state: StatementState } => ({ ...s, lines: s.lines as unknown as StatementLine[], total: Number(s.total), state: statementState(s) });
export async function statementsOf(supplierId: string) { return (await prisma.partnerStatement.findMany({ where: { supplierId }, orderBy: { period: "desc" }, select: SHOW })).map(shape); }
export async function statementOf(supplierId: string, period: string) {
  const s = await prisma.partnerStatement.findUnique({ where: { supplierId_period: { supplierId, period } }, select: { ...SHOW, supplier: { select: { name: true, code: true } } } });
  if (!s) return null;
  const ours = s.ourSignedBy ? await prisma.employee.findUnique({ where: { code: s.ourSignedBy }, select: { name: true } }) : null;
  return { ...shape(s), ourSignedName: ours?.name ?? s.ourSignedBy };
}
export type Statement = NonNullable<Awaited<ReturnType<typeof statementOf>>>;

type Me = { supplierId: string; login: string; name: string; admin: string | null };
/** The partner signs: its own person, with its own sign-in — never the MD standing in at its door. */
export async function signStatementAsPartner(me: Me, period: string, name: string) {
  if (me.admin) throw new Error("STATEMENT_SIGN_OWN");
  const s = await prisma.partnerStatement.findUnique({ where: { supplierId_period: { supplierId: me.supplierId, period } } });
  if (!s) throw new Error("STATEMENT_UNKNOWN");
  if (s.partnerSignedAt) throw new Error("STATEMENT_SIGNED");
  if ((s.lines as unknown as StatementLine[]).some((l) => l.unpriced)) throw new Error("STATEMENT_UNPRICED");
  const by = name.trim().slice(0, 80) || me.name;
  await prisma.partnerStatement.update({ where: { id: s.id }, data: { partnerSignedAt: new Date(), partnerSignedBy: by, partnerLogin: me.login, disputedAt: null } });
  await audit((await desk()).id, "STATEMENT_PARTNER_SIGNED", s.no, { by: me.login, name: by, version: s.version });
}
/** 有异议: the partner says what is wrong; the statement waits for us to write it again. */
export async function disputeStatement(me: Me, period: string, note: string) {
  if (me.admin) throw new Error("STATEMENT_SIGN_OWN");
  const s = await prisma.partnerStatement.findUnique({ where: { supplierId_period: { supplierId: me.supplierId, period } } });
  if (!s) throw new Error("STATEMENT_UNKNOWN");
  if (s.partnerSignedAt) throw new Error("STATEMENT_SIGNED");
  if (!note.trim()) throw new Error("STATEMENT_NOTE");
  await prisma.partnerStatement.update({ where: { id: s.id }, data: { disputedAt: new Date(), partnerNote: note.trim().slice(0, 1000) } });
  await audit((await desk()).id, "STATEMENT_DISPUTED", s.no, { by: me.login, note: note.trim().slice(0, 200) });
}
async function ours(actorCode: string, ...roles: ("MD" | "FINANCE" | "PURCHASING")[]) {
  const actor = await prisma.employee.findUniqueOrThrow({ where: { code: actorCode } });
  if (!actor.active || !hasRole(actor, ...roles)) throw new Error("NO_PERMISSION");
  return actor;
}
/** We sign: the MD or finance. A statement with a machine that has no price, or one the partner objects to, is not signed. */
export async function signStatementAsUs(input: { actorCode: string; supplierId: string; period: string }) {
  const actor = await ours(input.actorCode, "MD", "FINANCE");
  const s = await prisma.partnerStatement.findUnique({ where: { supplierId_period: { supplierId: input.supplierId, period: input.period } } });
  if (!s) throw new Error("STATEMENT_UNKNOWN");
  if (s.ourSignedAt) throw new Error("STATEMENT_SIGNED");
  if ((s.lines as unknown as StatementLine[]).some((l) => l.unpriced)) throw new Error("STATEMENT_UNPRICED");
  if (s.disputedAt && !s.partnerSignedAt) throw new Error("STATEMENT_IS_DISPUTED");
  await prisma.partnerStatement.update({ where: { id: s.id }, data: { ourSignedAt: new Date(), ourSignedBy: actor.code } });
  await audit(actor.id, "STATEMENT_SIGNED", s.no, { version: s.version });
}
/** Written again from what the papers say now (after an objection, a corrected price, a verdict): both signatures start over. Not once both have signed. */
export async function rewriteStatement(input: { actorCode: string; supplierId: string; period: string }) {
  const actor = await ours(input.actorCode, "MD", "FINANCE", "PURCHASING");
  const s = await prisma.partnerStatement.findUnique({ where: { supplierId_period: { supplierId: input.supplierId, period: input.period } } });
  if (!s) throw new Error("STATEMENT_UNKNOWN");
  if (s.partnerSignedAt && s.ourSignedAt) throw new Error("STATEMENT_SIGNED");
  const rows = await rowsFor(input.supplierId, input.period);
  await prisma.partnerStatement.update({ where: { id: s.id }, data: { lines: rows, total: totalOf(rows), version: s.version + 1, partnerSignedAt: null, partnerSignedBy: null, partnerLogin: null, disputedAt: null, ourSignedAt: null, ourSignedBy: null } });
  await audit(actor.id, "STATEMENT_REWRITTEN", s.no, { version: s.version + 1, machines: rows.length, total: totalOf(rows) });
}
/** For the bell: statements that wait for our signature, or that the partner objects to. */
export async function statementsWaitingForUs() {
  return prisma.partnerStatement.findMany({ where: { ourSignedAt: null }, orderBy: { period: "asc" }, select: { no: true, period: true, disputedAt: true, partnerSignedAt: true, supplier: { select: { code: true, name: true } } } });
}
async function desk() { return prisma.employee.findFirstOrThrow({ where: { active: true, role: "MD" }, orderBy: { code: "asc" } }); }
