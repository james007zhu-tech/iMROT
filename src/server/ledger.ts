/**
 * 帐目明细 (朱总 2026-12-14: "账目明细这个模块为什么不能用？不能记账，也没有记录" → "做"). The cash and bank book:
 * finance writes what no paper of the system already books (bank charges, interest, transfers between our accounts,
 * money from the parent company, rent and utilities paid directly, petty cash …); receipts, supplier payments, expense
 * claims and payroll come in from their own papers (src/server/fin-report.ts `cashMoves`), and the old system's 1,401
 * lines stand before them. Every line counts where an old line counted: the cash journal by account, and the result
 * lines of the finance report by category (src/server/legacy-fin.ts).
 */
import { z } from "zod";
import type { Prisma } from "@prisma/client";
import { prisma } from "@/lib/db";
import { hasRole } from "@/lib/caps";
import { audit } from "@/server/audit";
import { LEDGER_CATEGORIES, REIMBURSE, accountCurrency, cells, columnOf, readAmount, readDay, readReimburse, readType, type Direction } from "@/lib/ledger";
import { guessAccount } from "@/server/fin-report";

const Input = z.object({
  day: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  direction: z.enum(["IN", "OUT"]),
  account: z.string().min(1),
  currency: z.enum(["THB", "CNY", "USD", "EUR", "JPY"]).default("THB"),
  amount: z.number().positive().max(1e11),
  category: z.enum(LEDGER_CATEGORIES),
  sub: z.string().trim().max(80).optional(),
  item: z.string().trim().max(120).optional(),
  payee: z.string().trim().max(200).optional(),
  detail: z.string().trim().max(1000).optional(),
  voucherNo: z.string().trim().max(120).optional(),
  handledBy: z.string().trim().max(80).optional(),
  reimburse: z.enum(REIMBURSE).default("NO"),
  note: z.string().trim().max(1000).optional(),
  attachments: z.array(z.object({ name: z.string(), url: z.string() })).max(20).optional(),
});
export type LedgerInput = z.input<typeof Input>;
const FIELDS = ["day", "direction", "account", "currency", "amount", "category", "sub", "item", "payee", "detail", "voucherNo", "handledBy", "reimburse", "note"] as const;

async function bookkeeper(actorCode: string) {
  const me = await prisma.employee.findUnique({ where: { code: actorCode } });
  if (!me || !me.active || !hasRole(me, "MD", "FINANCE")) throw new Error("LEDGER_FINANCE_ONLY");
  return me;
}
const dayDate = (iso: string) => new Date(`${iso}T00:00:00Z`);
const clean = (v: string | undefined) => (v && v.trim() ? v.trim() : null);

async function checkAccount(entityId: string, account: string, currency: string) {
  const { payAccounts } = await import("@/server/pay");
  const ours = await payAccounts(entityId);
  if (!ours.some((a) => a.id === account)) throw new Error(`LEDGER_ACCOUNT_UNKNOWN:${account}`);
  const c = accountCurrency(account);
  if (c && c !== currency) throw new Error(`LEDGER_ACCOUNT_CURRENCY:${c}`);
}

/**
 * The same money twice? Another line of the book on the same account within a day, or a paper of the system (a receipt
 * in, a supplier payment or a paid claim out) of the same amount and currency within three days.
 */
export async function maybeDuplicate(entityId: string, x: { day: string; direction: Direction; account: string; currency: string; amount: number }, notId?: string): Promise<string | null> {
  const d = dayDate(x.day), near = (n: number) => ({ gte: new Date(d.getTime() - n * 86_400_000), lte: new Date(d.getTime() + (n + 1) * 86_400_000) });
  const same = await prisma.ledgerEntry.findFirst({ where: { entityId, voidedAt: null, direction: x.direction, account: x.account, currency: x.currency, amount: x.amount, day: near(1), ...(notId ? { id: { not: notId } } : {}) }, select: { day: true, payee: true, detail: true } });
  if (same) return `${same.day.toISOString().slice(0, 10)} ${same.payee ?? same.detail ?? ""}`.trim();
  if (x.direction === "IN") {
    const r = await prisma.receipt.findFirst({ where: { voidedAt: null, currency: x.currency, cashAmount: x.amount, receivedAt: near(3), invoice: { serviceOrder: { entityId } } }, select: { no: true } });
    return r?.no ?? null;
  }
  const p = await prisma.supplierPayment.findFirst({ where: { entityId, status: "PAID", amount: x.amount, paidAt: near(3), supplierInvoice: { currency: x.currency } }, select: { no: true } });
  if (p) return p.no;
  const e = await prisma.expenseClaim.findFirst({ where: { entityId, status: "PAID", currency: x.currency, amount: x.amount, paidAt: near(3) }, select: { no: true } });
  return e?.no ?? null;
}

/** 记一笔. `notDuplicate`: the person has seen the possible duplicate and says it is another movement. */
export async function bookEntry(input: LedgerInput & { actorCode: string; notDuplicate?: boolean; source?: "MANUAL" | "IMPORT" }) {
  const me = await bookkeeper(input.actorCode);
  const v = Input.parse(input);
  await checkAccount(me.entityId, v.account, v.currency);
  if (!input.notDuplicate) { const dup = await maybeDuplicate(me.entityId, v); if (dup) throw new Error(`LEDGER_MAYBE_DUPLICATE:${dup}`); }
  const e = await prisma.ledgerEntry.create({ data: {
    entityId: me.entityId, day: dayDate(v.day), direction: v.direction, account: v.account, currency: v.currency, amount: v.amount, category: v.category,
    sub: clean(v.sub), item: clean(v.item), payee: clean(v.payee), detail: clean(v.detail), voucherNo: clean(v.voucherNo), handledBy: clean(v.handledBy), reimburse: v.reimburse, note: clean(v.note),
    attachments: v.attachments?.length ? (v.attachments as unknown as Prisma.InputJsonValue) : undefined, source: input.source ?? "MANUAL", createdBy: me.code,
  } });
  if (input.source !== "IMPORT") await audit(me.id, "LEDGER_BOOKED", e.id, { day: v.day, direction: v.direction, account: v.account, amount: v.amount, currency: v.currency, category: v.category });
  return e;
}

/** 改一笔: the line keeps its place; what changed, by whom and when, is kept; a checked line has to be checked again. */
export async function correctEntry(input: LedgerInput & { id: string; actorCode: string; notDuplicate?: boolean }) {
  const me = await bookkeeper(input.actorCode);
  const old = await prisma.ledgerEntry.findUnique({ where: { id: input.id } });
  if (!old || old.entityId !== me.entityId) throw new Error("NOT_FOUND");
  if (old.voidedAt) throw new Error("LEDGER_VOIDED");
  const v = Input.parse(input);
  await checkAccount(me.entityId, v.account, v.currency);
  if (!input.notDuplicate) { const dup = await maybeDuplicate(me.entityId, v, old.id); if (dup) throw new Error(`LEDGER_MAYBE_DUPLICATE:${dup}`); }
  const before: Record<string, string> = { day: old.day.toISOString().slice(0, 10), direction: old.direction, account: old.account, currency: old.currency, amount: Number(old.amount).toFixed(2), category: old.category, sub: old.sub ?? "", item: old.item ?? "", payee: old.payee ?? "", detail: old.detail ?? "", voucherNo: old.voucherNo ?? "", handledBy: old.handledBy ?? "", reimburse: old.reimburse, note: old.note ?? "" };
  const after: Record<string, string> = { day: v.day, direction: v.direction, account: v.account, currency: v.currency, amount: v.amount.toFixed(2), category: v.category, sub: clean(v.sub) ?? "", item: clean(v.item) ?? "", payee: clean(v.payee) ?? "", detail: clean(v.detail) ?? "", voucherNo: clean(v.voucherNo) ?? "", handledBy: clean(v.handledBy) ?? "", reimburse: v.reimburse, note: clean(v.note) ?? "" };
  const changes = Object.fromEntries(FIELDS.filter((k) => before[k] !== after[k]).map((k) => [k, [before[k], after[k]]]));
  const added = input.attachments?.length ? input.attachments : [];
  if (!Object.keys(changes).length && !added.length) return old;
  const history = [...((old.history as unknown[]) ?? []), { at: new Date().toISOString(), by: me.code, changes, ...(added.length ? { added: added.map((a) => a.name) } : {}) }];
  const e = await prisma.ledgerEntry.update({ where: { id: old.id }, data: {
    day: dayDate(v.day), direction: v.direction, account: v.account, currency: v.currency, amount: v.amount, category: v.category,
    sub: clean(v.sub), item: clean(v.item), payee: clean(v.payee), detail: clean(v.detail), voucherNo: clean(v.voucherNo), handledBy: clean(v.handledBy), reimburse: v.reimburse, note: clean(v.note),
    attachments: [...((old.attachments as { name: string; url: string }[] | null) ?? []), ...added] as unknown as Prisma.InputJsonValue,
    updatedBy: me.code, history: history as unknown as Prisma.InputJsonValue, ...(Object.keys(changes).length ? { reviewedBy: null, reviewedAt: null } : {}),
  } });
  await audit(me.id, "LEDGER_CORRECTED", e.id, { changes });
  return e;
}

/**
 * 纠偏 (财务反馈 2026-12-20): change a few words of a line — 是否报销, 类别, 备注 … — without sending the whole line again.
 * The same road as correctEntry: finance and the MD only, the change is kept in the line's history and the audit, a
 * changed line waits for 复核 again. Day, direction, account, currency and amount are not changed here (use the line's page).
 */
export const PATCHABLE = ["category", "sub", "item", "payee", "detail", "voucherNo", "handledBy", "reimburse", "note"] as const;
export async function patchEntry(input: { id: string; actorCode: string } & Partial<Record<(typeof PATCHABLE)[number], string | null>>) {
  const me = await bookkeeper(input.actorCode);
  const old = await prisma.ledgerEntry.findUnique({ where: { id: input.id } });
  if (!old || old.entityId !== me.entityId) throw new Error("NOT_FOUND");
  const given = PATCHABLE.filter((k) => input[k] !== undefined);
  if (!given.length) throw new Error("LEDGER_NOTHING_TO_CHANGE");
  const now: Record<string, string | undefined> = { category: old.category, sub: old.sub ?? undefined, item: old.item ?? undefined, payee: old.payee ?? undefined, detail: old.detail ?? undefined, voucherNo: old.voucherNo ?? undefined, handledBy: old.handledBy ?? undefined, reimburse: old.reimburse, note: old.note ?? undefined };
  for (const k of given) now[k] = input[k] == null || input[k] === "" ? undefined : String(input[k]);
  return correctEntry({ ...(now as unknown as LedgerInput), day: old.day.toISOString().slice(0, 10), direction: old.direction as "IN" | "OUT", account: old.account, currency: old.currency as LedgerInput["currency"], amount: Number(old.amount), id: old.id, actorCode: input.actorCode, notDuplicate: true });
}

/** 复核: somebody other than who wrote or last changed the line looks at it against the slip and says it is right. */
export async function reviewEntry(input: { id: string; actorCode: string }) {
  const me = await bookkeeper(input.actorCode);
  const e = await prisma.ledgerEntry.findUnique({ where: { id: input.id } });
  if (!e || e.entityId !== me.entityId) throw new Error("NOT_FOUND");
  if (e.voidedAt) throw new Error("LEDGER_VOIDED");
  if (e.createdBy === me.code || e.updatedBy === me.code) throw new Error("LEDGER_REVIEW_OTHER");
  await prisma.ledgerEntry.update({ where: { id: e.id }, data: { reviewedBy: me.code, reviewedAt: new Date() } });
  await audit(me.id, "LEDGER_REVIEWED", e.id);
}

/** 作废: the line stays, struck through and out of every sum, with who did it and why. Nothing is deleted. */
export async function voidEntry(input: { id: string; actorCode: string; reason: string }) {
  const me = await bookkeeper(input.actorCode);
  const reason = input.reason?.trim();
  if (!reason) throw new Error("LEDGER_VOID_REASON");
  const e = await prisma.ledgerEntry.findUnique({ where: { id: input.id } });
  if (!e || e.entityId !== me.entityId) throw new Error("NOT_FOUND");
  if (e.voidedAt) return e;
  const r = await prisma.ledgerEntry.update({ where: { id: e.id }, data: { voidedAt: new Date(), voidedBy: me.code, voidReason: reason.slice(0, 300) } });
  await audit(me.id, "LEDGER_VOIDED", e.id, { reason });
  return r;
}

/** What the form offers as the person types: the sub-categories and items under each category, the payees and who handled money — from the old book and the new one. */
export async function ledgerHints(entityId: string) {
  const { legacyFinance } = await import("@/server/legacy-fin");
  const [old, mine] = await Promise.all([legacyFinance(entityId, null, null, { oldOnly: true }), prisma.ledgerEntry.findMany({ where: { entityId, voidedAt: null }, select: { category: true, sub: true, item: true, payee: true, handledBy: true }, orderBy: { day: "desc" }, take: 2000 })]);
  const subs = new Map<string, Map<string, number>>(), payees = new Map<string, number>(), hands = new Map<string, number>();
  const bump = (m: Map<string, number>, k?: string | null) => { if (k && k.trim() && !/未分类/.test(k)) m.set(k.trim(), (m.get(k.trim()) ?? 0) + 1); };
  for (const x of [...old.cash.map((c) => ({ category: c.category, sub: c.sub, payee: c.payee, handledBy: null as string | null })), ...mine]) {
    if (!subs.has(x.category)) subs.set(x.category, new Map());
    bump(subs.get(x.category)!, x.sub); bump(payees, x.payee); bump(hands, x.handledBy);
  }
  const top = (m: Map<string, number>, n: number) => [...m].sort((a, b) => b[1] - a[1]).slice(0, n).map(([k]) => k);
  return { subs: Object.fromEntries([...subs].map(([k, m]) => [k, top(m, 60)])), payees: top(payees, 300), hands: top(hands, 40) };
}

// ───────────── 导入：把 Excel 里记的贴进来 ─────────────

export type ImportRow = { line: number; ok: boolean; problems: string[]; dup?: string; v?: LedgerInput };

/**
 * A sheet pasted from Excel (or a CSV) with the old columns — 日期, 收支类型, 收支账户, 类别, 子类别, 孙类别, 金额, 对方单位,
 * 明细, 发票/凭证号码, 经办人, 是否需要报销, 备注 — read row by row. Nothing is written unless `commit`; a row that has
 * a problem, or that is already in the book, is skipped and said.
 */
export async function importLedger(input: { actorCode: string; text: string; commit?: boolean }): Promise<{ rows: ImportRow[]; written: number }> {
  const me = await bookkeeper(input.actorCode);
  const sheet = cells(input.text);
  if (sheet.length < 2) throw new Error("LEDGER_IMPORT_EMPTY");
  const cols = sheet[0].map(columnOf);
  if (!cols.includes("day") || !cols.includes("amount")) throw new Error("LEDGER_IMPORT_HEADINGS");
  const { payAccounts } = await import("@/server/pay");
  const ours = await payAccounts(me.entityId);
  const rows: ImportRow[] = [];
  for (let i = 1; i < sheet.length; i++) {
    const r: Record<string, string> = {};
    sheet[i].forEach((c, j) => { const k = cols[j]; if (k && !r[k]) r[k] = c; });
    const problems: string[] = [];
    const day = readDay(r.day ?? ""); if (!day) problems.push("day");
    const t = readType(r.type ?? "");
    const direction = t.direction ?? (/收入|income|รายรับ/i.test(r.category ?? "") ? "IN" : null);
    if (!direction) problems.push("type");
    const currency = (r.currency ? r.currency.toUpperCase().replace("RMB", "CNY") : null) ?? t.currency ?? "THB";
    const accText = r.account ?? "";
    const account = /现金|cash|เงินสด/i.test(accText) && !/备用|petty/i.test(accText) ? "CASH" : /备用金|petty/i.test(accText) ? "PETTY_CASH" : guessAccount(accText, currency, ours);
    if (!account) problems.push("account");
    const amount = readAmount(r.amount ?? "");
    if (!(amount > 0)) problems.push("amount");
    const category = (r.category ?? "").trim();
    if (!(LEDGER_CATEGORIES as readonly string[]).includes(category)) problems.push("category");
    const v: LedgerInput = { day: day ?? "", direction: (direction ?? "OUT") as Direction, account, currency: currency as "THB", amount, category: category as (typeof LEDGER_CATEGORIES)[number],
      sub: r.sub, item: r.item, payee: r.payee, detail: r.detail, voucherNo: r.voucherNo, handledBy: r.handledBy, reimburse: readReimburse(r.reimburse ?? ""), note: r.note };
    if (!problems.length) { const c = accountCurrency(account); if (c && c !== currency) problems.push("currency"); }
    const dup = problems.length ? undefined : (await maybeDuplicate(me.entityId, v as { day: string; direction: Direction; account: string; currency: string; amount: number })) ?? undefined;
    rows.push({ line: i + 1, ok: !problems.length && !dup, problems, dup, v });
  }
  let written = 0;
  if (input.commit) {
    for (const r of rows.filter((x) => x.ok)) { await bookEntry({ ...r.v!, actorCode: me.code, notDuplicate: true, source: "IMPORT" }); written++; }
    await audit(me.id, "LEDGER_IMPORTED", me.entityId, { rows: rows.length, written });
  }
  return { rows, written };
}
