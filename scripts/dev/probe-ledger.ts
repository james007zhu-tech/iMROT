/**
 * 帐目明细 against a real database (朱总 2026-12-14 "做"): only finance and the MD write; a line counts in the cash journal
 * under its account and in the finance report under its category; the same money twice is caught; a correction keeps
 * what was there and must be checked again by somebody else; a void keeps the line out of every sum; a pasted sheet is
 * previewed, written, and not written twice.
 *   npx tsx scripts/dev/probe-ledger.ts
 */
import { prisma } from "../../src/lib/db";
import { bookEntry, correctEntry, importLedger, ledgerHints, reviewEntry, voidEntry } from "../../src/server/ledger";
import { cashJournal, financeReport } from "../../src/server/fin-report";
import { payAccounts } from "../../src/server/pay";
import { readDay, readType } from "../../src/lib/ledger";

const assert = (c: unknown, m: string) => { if (!c) throw new Error(`LEDGER FAIL: ${m}`); console.log("  ok  " + m); };
async function refused(f: () => Promise<unknown>, re: RegExp, m: string) {
  try { await f(); } catch (e) { assert(re.test((e as Error).message), `${m} (${(e as Error).message.slice(0, 80)})`); return; }
  throw new Error(`LEDGER FAIL: ${m} — was not refused`);
}

async function main() {
  const md = await prisma.employee.findFirstOrThrow({ where: { role: "MD", active: true } });
  const fin = await prisma.employee.findFirst({ where: { active: true, kind: "CARBON", entityId: md.entityId, OR: [{ role: "FINANCE" }, { extraRoles: { has: "FINANCE" } }], NOT: { role: "MD" } } });
  const eng = await prisma.employee.findFirstOrThrow({ where: { active: true, kind: "CARBON", role: "ENGINEER", NOT: { extraRoles: { has: "FINANCE" } } } });
  const writer = fin ?? md;
  const accounts = await payAccounts(md.entityId);
  const bank = accounts.find((a) => /-THB-/.test(a.id)) ?? accounts.find((a) => a.id === "CASH")!;
  const month = "2031-03", day = `${month}-0${1 + (Date.now() % 8)}`; // a month of its own, far from anything real
  const range = { from: `${month}-01`, to: `${month}-31` };
  const amt = 1000 + (Date.now() % 9000) / 100;

  console.log("1. 谁能记、记什么");
  assert(readType("支出-泰铢").direction === "OUT" && readType("收入-美元").currency === "USD" && readDay("1/12/2569") === "2026-12-01" && readDay("46000") === "2025-12-09", "the old sheet's words are read (支出-泰铢, Buddhist year, Excel day numbers)");
  await refused(() => bookEntry({ actorCode: eng.code, day, direction: "OUT", account: bank.id, amount: 10, category: "财务费用" }), /LEDGER_FINANCE_ONLY/, "an engineer does not write in the book");
  await refused(() => bookEntry({ actorCode: writer.code, day, direction: "OUT", account: "NOPE-THB-0000", amount: 10, category: "财务费用" }), /LEDGER_ACCOUNT_UNKNOWN/, "only the company's own accounts");
  if (bank.id !== "CASH") await refused(() => bookEntry({ actorCode: writer.code, day, direction: "OUT", account: bank.id, currency: "USD", amount: 10, category: "财务费用" }), /LEDGER_ACCOUNT_CURRENCY/, "a THB account takes THB");
  const before = await financeReport(md.entityId, range, { withPayroll: true, includeTest: true });
  const e = await bookEntry({ actorCode: writer.code, day, direction: "OUT", account: bank.id, amount: amt, category: "财务费用", sub: "银行手续费", payee: "Probe Bank", detail: "transfer fee (probe)" });
  assert(e.id && e.createdBy === writer.code && !e.reviewedAt, `written by ${writer.code}, not yet checked`);

  console.log("2. 记了就算数");
  const j = await cashJournal(md.entityId, range, { withPayroll: true, includeTest: true });
  const acc = j.accounts.find((a) => a.account === bank.id);
  assert(acc && acc.rows.some((r) => r.href === `/finance/ledger/${e.id}` && Math.abs(r.outAmt - amt) < 0.005), `in the cash journal under ${bank.label}`);
  const after = await financeReport(md.entityId, range, { withPayroll: true, includeTest: true });
  assert(Math.abs(after.total.expenses - before.total.expenses - amt) < 0.01, `in the finance report as an expense (+${amt.toFixed(2)})`);

  console.log("3. 同一笔钱记两次");
  await refused(() => bookEntry({ actorCode: writer.code, day, direction: "OUT", account: bank.id, amount: amt, category: "财务费用" }), /LEDGER_MAYBE_DUPLICATE/, "the same amount on the same account the same day is held");
  const twin = await bookEntry({ actorCode: writer.code, day, direction: "OUT", account: bank.id, amount: amt, category: "财务费用", notDuplicate: true, detail: "second fee, really (probe)" });
  assert(twin.id !== e.id, "written once the person says it is another movement");
  const rc = await prisma.receipt.findFirst({ where: { voidedAt: null, invoice: { serviceOrder: { entityId: md.entityId } } }, select: { no: true, receivedAt: true, cashAmount: true, currency: true } });
  if (rc) {
    const d = new Date(rc.receivedAt.getTime() + 7 * 3600_000).toISOString().slice(0, 10);
    const cashAcc = rc.currency === "THB" ? bank.id : "CASH";
    await refused(() => bookEntry({ actorCode: writer.code, day: d, direction: "IN", account: cashAcc, currency: rc.currency as "THB", amount: Number(rc.cashAmount), category: "主营业务收入" }), new RegExp(`LEDGER_MAYBE_DUPLICATE:${rc.no}`), `a customer's money already received on ${rc.no} is not written again`);
  }

  console.log("4. 改、复核、作废");
  const c1 = await correctEntry({ id: e.id, actorCode: writer.code, day, direction: "OUT", account: bank.id, amount: amt + 5, category: "财务费用", sub: "银行手续费", payee: "Probe Bank", detail: "transfer fee (probe)" });
  const h = (c1.history as { changes: Record<string, [string, string]> }[]).at(-1)!;
  assert(h.changes.amount && h.changes.amount[0] === amt.toFixed(2) && !c1.reviewedAt, `the change is kept (${h.changes.amount.join(" → ")}) and must be checked again`);
  await refused(() => reviewEntry({ id: e.id, actorCode: writer.code }), /LEDGER_REVIEW_OTHER/, "who wrote it does not check it");
  const checker = writer.code === md.code ? fin : md;
  if (checker) { await reviewEntry({ id: e.id, actorCode: checker.code }); assert((await prisma.ledgerEntry.findUniqueOrThrow({ where: { id: e.id } })).reviewedBy === checker.code, `checked by ${checker.code}`); }
  await refused(() => voidEntry({ id: twin.id, actorCode: writer.code, reason: " " }), /LEDGER_VOID_REASON/, "a void needs its reason");
  await voidEntry({ id: twin.id, actorCode: writer.code, reason: "probe: written twice" });
  const j2 = await cashJournal(md.entityId, range, { withPayroll: true, includeTest: true });
  assert(!j2.accounts.some((a) => a.rows.some((r) => r.href === `/finance/ledger/${twin.id}`)) && (await prisma.ledgerEntry.count({ where: { id: twin.id } })) === 1, "a voided line is out of every sum, and still there");

  console.log("5. 从表格导入");
  const sheet = [
    "日期\t收支类型\t收支账户\t类别\t子类别\t金额\t对方单位\t明细\t是否需要报销",
    `${month}-10\t支出-泰铢\t${bank.id === "CASH" ? "现金" : bank.label.includes("开泰") ? "开泰银行" : "中行"}\t运营费用\t办公费\t1,234.50\tProbe Shop\tpaper (probe)\t已报销`,
    `${month}-11\t收入-泰铢\t现金\t其他收入\t利息\t12.30\t\tinterest (probe)\t非报销`,
    `bad day\t支出-泰铢\t现金\t运营费用\t\t10\t\t\t`,
    `${month}-12\t支出-泰铢\t现金\t不存在的类别\t\t10\t\t\t`,
  ].join("\n");
  const p1 = await importLedger({ actorCode: writer.code, text: sheet });
  assert(p1.rows.length === 4 && p1.rows.filter((r) => r.ok).length === 2 && p1.rows[2].problems.includes("day") && p1.rows[3].problems.includes("category") && p1.written === 0, "preview: 2 rows good, a bad date and an unknown category named, nothing written");
  assert(p1.rows[0].v?.amount === 1234.5 && p1.rows[0].v?.reimburse === "DONE", "1,234.50 and 已报销 read right");
  const p2 = await importLedger({ actorCode: writer.code, text: sheet, commit: true });
  assert(p2.written === 2, "commit: the 2 good rows written");
  const p3 = await importLedger({ actorCode: writer.code, text: sheet });
  assert(p3.rows.filter((r) => r.ok).length === 0 && p3.rows.slice(0, 2).every((r) => r.dup), "the same sheet again: already in the book, nothing to write");
  const hints = await ledgerHints(md.entityId);
  assert((hints.subs["财务费用"] ?? []).includes("银行手续费"), "what was written comes back as a suggestion");

  // leave the probe's month out of anybody's way
  for (const x of await prisma.ledgerEntry.findMany({ where: { day: { gte: new Date(`${month}-01T00:00:00Z`), lte: new Date(`${month}-31T00:00:00Z`) }, voidedAt: null } })) await voidEntry({ id: x.id, actorCode: writer.code, reason: "probe clean-up" });
  console.log("LEDGER OK");
}

main().catch((e) => { console.error(e); process.exitCode = 1; }).finally(() => prisma.$disconnect());
