/**
 * 账期申请、本客户开票回款只读、招待归客户 against a real database (朱总 2026-12-30, rulings A and E).
 *   npx tsx scripts/dev/probe-kam-money.ts
 */
import { prisma } from "../../src/lib/db";
import { allocateNumber } from "../../src/lib/numbering-db";
import { callTool } from "../../src/server/agent-api";
import { askCustomerTerm, decideCustomerTerm } from "../../src/server/crm";
import { customerMoney } from "../../src/server/customer-money";
import { fileExpense } from "../../src/server/expense";
import { noticesFor } from "../../src/server/notify";

const assert = (c: unknown, m: string) => { if (!c) throw new Error(`KAM-MONEY FAIL: ${m}`); console.log("  ok  " + m); };
const fails = async (f: () => Promise<unknown>) => f().then(() => "ran", (e) => (e as Error).message);

async function main() {
  const md = await prisma.employee.findFirstOrThrow({ where: { role: "MD", active: true }, orderBy: { code: "asc" } });
  const sales = await prisma.employee.findFirstOrThrow({ where: { role: "SALES", active: true, kind: "CARBON" } });
  const bot = await prisma.employee.findFirstOrThrow({ where: { role: "SALES", active: true, kind: "SILICON" } });
  const eng = await prisma.employee.findFirstOrThrow({ where: { role: "ENGINEER", active: true, kind: "CARBON" } });
  const stamp = Date.now().toString().slice(-7);
  const c = await prisma.$transaction(async (tx) => tx.customer.create({ data: { code: await allocateNumber(tx, { prefix: "C", createdByEmployeeCode: md.code, entityId: md.entityId }), entityId: md.entityId, name: `Probe Money ${stamp} Co., Ltd.`, paymentTermDays: 30 } }));

  console.log("1. 账期: a salesperson asks, the MD decides (ruling E)");
  assert((await fails(() => askCustomerTerm({ actorCode: bot.code, code: c.code, days: 60, reason: "customer's standard" }))) === "TERM_ASK_PEOPLE_ONLY", "a 硅基员工 may not ask");
  assert((await fails(() => askCustomerTerm({ actorCode: eng.code, code: c.code, days: 60, reason: "customer's standard" }))) === "NO_PERMISSION", "an engineer may not ask");
  assert((await fails(() => askCustomerTerm({ actorCode: sales.code, code: c.code, days: 60, reason: "" }))) === "TERM_ASK_REASON_REQUIRED", "the reason is required");
  assert((await fails(() => askCustomerTerm({ actorCode: sales.code, code: c.code, days: 30, reason: "same as now" }))) === "TERM_ASK_SAME", "asking for the term it has is refused");
  await askCustomerTerm({ actorCode: sales.code, code: c.code, days: 60, reason: "their purchasing rule is 60 days for all suppliers" });
  let now = await prisma.customer.findUniqueOrThrow({ where: { id: c.id } });
  assert(now.paymentTermDays === 30 && (now.termAsk as { days?: number }).days === 60, "asked: the term is still 30 days");
  assert((await noticesFor(md, new Date(), { all: true })).some((n) => n.kind === "termAsk" && n.ref === c.code), "the MD is told");
  assert((await fails(() => decideCustomerTerm({ actorCode: sales.code, code: c.code, approve: true }))) === "TERM_ASK_MD_ONLY", "Sales cannot approve its own ask");
  assert((await decideCustomerTerm({ actorCode: md.code, code: c.code, approve: false })).state === "REFUSED" && (await prisma.customer.findUniqueOrThrow({ where: { id: c.id } })).paymentTermDays === 30, "refused: nothing changes, the ask is taken off");
  await askCustomerTerm({ actorCode: sales.code, code: c.code, days: 45, reason: "agreed 45 days in the framework contract" });
  const ok = await decideCustomerTerm({ actorCode: md.code, code: c.code, approve: true });
  now = await prisma.customer.findUniqueOrThrow({ where: { id: c.id } });
  assert(ok.state === "APPROVED" && now.paymentTermDays === 45 && now.termAsk == null, "approved: 45 days from now on");
  assert((await prisma.auditLog.count({ where: { target: c.code, action: { in: ["CUSTOMER_TERMS_ASKED", "CUSTOMER_TERMS_ASK_APPROVED", "CUSTOMER_TERMS_ASK_REFUSED", "CUSTOMER_TERMS"] } } })) === 5, "every ask, answer and the change itself are in the audit log");

  console.log("2. 本客户的开票、回款、应收 — read-only (ruling A)");
  const withInv = await prisma.invoice.findFirstOrThrow({ where: { cancelledAt: null }, orderBy: { issuedAt: "desc" }, select: { serviceOrder: { select: { customer: { select: { id: true, code: true } } } } } });
  const cust = withInv.serviceOrder.customer;
  const m = await customerMoney({ actorCode: md.code, customerCode: cust.code });
  const raw = await prisma.invoice.findMany({ where: { cancelledAt: null, serviceOrder: { customerId: cust.id } }, select: { amountDue: true, paidAmount: true, whtAmount: true } });
  const sum = (f: (r: (typeof raw)[number]) => number) => Math.round(raw.reduce((s, r) => s + f(r), 0) * 100) / 100;
  assert(m.invoices.length === raw.length && m.totals.invoiced === sum((r) => Number(r.amountDue)) && m.totals.received === sum((r) => Number(r.paidAmount ?? 0)), `${cust.code}: ${m.invoices.length} invoices, invoiced ${m.totals.invoiced}, received ${m.totals.received} — the same as the records`);
  assert(Math.abs(m.totals.outstanding - sum((r) => Math.max(0, Number(r.amountDue) - Number(r.paidAmount ?? 0) - Number(r.whtAmount ?? 0)))) < 0.01 && m.totals.overdue <= m.totals.outstanding, `outstanding ${m.totals.outstanding}, of which overdue ${m.totals.overdue}`);
  assert(!JSON.stringify(m).match(/cost|margin|commission|supplier/i), "no cost, margin, commission or supplier figure is in it");
  assert((await fails(() => customerMoney({ actorCode: eng.code, customerCode: cust.code }))) === "NO_PERMISSION", "an engineer may not read it");
  const kamOf = await prisma.customer.findFirst({ where: { siliconId: bot.id }, select: { code: true } });
  const notMine = await prisma.customer.findFirstOrThrow({ where: { NOT: { siliconId: bot.id } }, select: { code: true } });
  const who = { id: bot.id, code: bot.code, role: bot.role, name: bot.name } as Parameters<typeof callTool>[0];
  assert((await fails(() => callTool(who, "get_customer_money", { customer: notMine.code }))).startsWith("CUSTOMER_NOT_YOURS"), "a 硅基 KAM cannot read another customer's money");
  if (kamOf) { const t = (await callTool(who, "get_customer_money", { customer: kamOf.code })) as { result: { customer: string } }; assert(t.result.customer === kamOf.code, "…and reads its own customer's"); }
  assert((await fails(() => callTool(who, "ledger_options", {}))) === "LEDGER_FINANCE_ONLY", "the ledger stays finance-only");

  console.log("3. 招待 names its customer and is claimed by a person (ruling A)");
  const base = { spentOn: new Date(Date.now() - 86_400_000), description: "dinner with the maintenance team", amount: 1800, currency: "THB" };
  assert((await fails(() => fileExpense({ ...base, actorCode: sales.code, category: "ENTERTAIN" }))) === "EXPENSE_ENTERTAIN_NEEDS_CUSTOMER", "hospitality without a customer is refused");
  assert((await fails(() => fileExpense({ ...base, actorCode: bot.code, category: "ENTERTAIN", customerCode: c.code }))) === "EXPENSE_ENTERTAIN_PEOPLE_ONLY", "a 硅基员工 cannot file hospitality");
  const claim = await fileExpense({ ...base, actorCode: sales.code, category: "ENTERTAIN", customerCode: c.code });
  assert(claim.customerId === c.id && claim.status === "PENDING", "a salesperson files it for the customer; it waits for approval like every claim");
  const other = await fileExpense({ ...base, actorCode: sales.code, category: "FUEL", description: "fuel", amount: 500 });
  assert(other.customerId === null, "other categories need no customer");
  await prisma.expenseClaim.deleteMany({ where: { id: { in: [claim.id, other.id] } } });
  console.log("KAM-MONEY OK");
}
main().catch((e) => { console.error(e.message ?? e); process.exitCode = 1; }).finally(() => prisma.$disconnect());
