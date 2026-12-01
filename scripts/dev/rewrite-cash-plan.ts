/**
 * Write a month's cash plan "as the month began" again with the program as it is now. One-off, run by hand:
 *   npx tsx scripts/dev/rewrite-cash-plan.ts 2026-12 ETH2611001
 * Why it exists (2026-12-01): a server process left over from 2026-11-27 wrote December's plan at 00:11 on the code of
 * that day, before the current program did — the learned payments carried no mark and the figures were the ones from
 * before midnight. 朱总 approved writing it again (2026-12-01 07:41). The opening balance finance typed and the time
 * the plan was first written are kept; who asked, and what the plan held before and after, go to the audit log.
 */
import { prisma } from "../../src/lib/db";
import { buildCashPlan } from "../../src/server/cash-plan";

async function main() {
  const [month, actorCode] = process.argv.slice(2);
  if (!/^\d{4}-\d{2}$/.test(month ?? "") || !actorCode) throw new Error("usage: rewrite-cash-plan.ts YYYY-MM <employee code of who approved>");
  const actor = await prisma.employee.findUniqueOrThrow({ where: { code: actorCode } });
  const codes = new Map((await prisma.legalEntity.findMany({ select: { id: true, code: true } })).map((e) => [e.id, e.code]));
  for (const plan of await prisma.cashPlan.findMany({ where: { month } })) {
    const entity = codes.get(plan.entityId) ?? plan.entityId;
    const before = plan.lines as { kind: string; amount: number; learned?: unknown }[];
    const built = await buildCashPlan(plan.entityId, month);
    await prisma.$transaction([
      prisma.cashPlan.update({ where: { id: plan.id }, data: { lines: built.lines as object[], totals: built.totals as object } }),
      prisma.auditLog.create({ data: { actorId: actor.id, action: "CASH_PLAN_REWRITTEN", target: `${entity} ${month}`, detail: { why: "first written by a stale server process", linesBefore: before.length, linesAfter: built.lines.length, outBefore: before.filter((l) => (l as { dir?: string }).dir === "OUT").reduce((s, l) => s + Number(l.amount), 0), totalsAfter: built.totals as object } } }),
    ]);
    console.log(`${entity} ${month}: ${before.length} line(s), ${before.filter((l) => l.learned).length} marked learned → ${built.lines.length} line(s), ${built.lines.filter((l) => l.learned).length} marked learned`);
  }
}
main().catch((e) => { console.error(e); process.exitCode = 1; }).finally(() => prisma.$disconnect());
