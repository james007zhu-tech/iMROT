/**
 * 账期 can be changed (朱总 2026-12-22): MD and finance, audited; invoices already issued keep their due date.
 *   set -a && . ./.env && set +a && npx tsx scripts/dev/probe-customer-terms.ts
 */
import { prisma } from "../../src/lib/db";
import { createCustomerAtIntake, setCustomerTerms } from "../../src/server/crm";

const assert = (ok: unknown, what: string) => { if (!ok) throw new Error(`TERMS FAIL: ${what}`); console.log(`  ok  ${what}`); };
const fails = async (f: () => Promise<unknown>) => f().then(() => "ran", (e) => (e as Error).message.split(":")[0]);
async function main() {
  const md = await prisma.employee.findFirstOrThrow({ where: { role: "MD", active: true, kind: "CARBON" } });
  const fin = await prisma.employee.findFirstOrThrow({ where: { role: "FINANCE", active: true } });
  const sales = await prisma.employee.findFirstOrThrow({ where: { role: "SALES", active: true, extraRoles: { isEmpty: true } } });
  const c = await createCustomerAtIntake({ actorCode: md.code, name: `Probe Terms ${Date.now()} Customer Co., Ltd.` });
  const now = () => prisma.customer.findUniqueOrThrow({ where: { code: c.code } });
  assert((await now()).paymentTermDays === 30, "新客户默认 30 天");
  assert((await fails(() => setCustomerTerms({ actorCode: sales.code, code: c.code, paymentTermDays: 90 }))) === "NO_PERMISSION" && (await now()).paymentTermDays === 30, "销售不能改账期");
  for (const bad of [-1, 366, 45.5, NaN]) assert((await fails(() => setCustomerTerms({ actorCode: md.code, code: c.code, paymentTermDays: bad }))) === "TERM_DAYS_BAD", `不合理的天数被拒：${bad}`);
  const r = await setCustomerTerms({ actorCode: md.code, code: c.code, paymentTermDays: 60 });
  assert((await now()).paymentTermDays === 60 && JSON.stringify(r.changes) === JSON.stringify({ paymentTermDays: [30, 60] }), "MD 改成 60 天");
  await setCustomerTerms({ actorCode: fin.code, code: c.code, paymentTermDays: 45, monthlyStatement: true });
  const x = await now();
  assert(x.paymentTermDays === 45 && x.monthlyStatement, "财务改成 45 天并标为月结");
  const same = await setCustomerTerms({ actorCode: md.code, code: c.code, paymentTermDays: 45 });
  const logs = await prisma.auditLog.findMany({ where: { action: "CUSTOMER_TERMS", target: c.code }, orderBy: { at: "asc" } });
  assert(!Object.keys(same.changes).length && logs.length === 2 && logs[0].actorId === md.id && logs[1].actorId === fin.id, "没有变化不记审计；两次改动各有一条，写明是谁");
  assert((await fails(() => setCustomerTerms({ actorCode: md.code, code: "CTH0000000", paymentTermDays: 30 }))) === "CUSTOMER_NOT_FOUND", "不存在的客户");
  console.log("CUSTOMER-TERMS OK");
}
main().catch((e) => { console.error(e); process.exit(1); }).finally(() => prisma.$disconnect());
