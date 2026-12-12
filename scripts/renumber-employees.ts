/**
 * 碳基员工 ECTH / 硅基员工 ESTH (朱总 2026-12-12) — renumber the employee files that still carry an ETH number.
 *
 *   npx tsx scripts/renumber-employees.ts                              # says what would change; changes nothing
 *   npx tsx scripts/renumber-employees.ts --silicon=ETH26011,ETH26012  # the same, with these files as 硅基员工
 *   npx tsx scripts/renumber-employees.ts --silicon=… --apply          # does it (one transaction)
 *
 * Run it once, after the release that brings the new numbers, with the list of 硅基 files the MD has confirmed.
 * Afterwards everyone signs in again. Safe to run twice: files already renumbered are left alone.
 */
import { prisma } from "../src/lib/db";
import { applyRenumber, renumberPlan } from "../src/server/employee-renumber";
import { unreadable } from "../src/lib/employee-renumber";

async function main() {
  const arg = (k: string) => process.argv.find((a) => a.startsWith(`--${k}=`))?.split("=")[1];
  const silicon = (arg("silicon") ?? "").split(",").map((s) => s.trim()).filter(Boolean);
  const plan = await renumberPlan(silicon);
  const odd = unreadable(await prisma.employee.findMany({ select: { code: true, name: true } }));
  if (odd.length) console.log(`Left alone — not an employee number: ${odd.map((o) => `${o.code} ${o.name}`).join("; ")}`);
  if (!plan.length) { console.log("Nothing to renumber: every file already carries an ECTH / ESTH number."); return; }
  console.log(`${plan.length} file(s):`);
  for (const p of plan) console.log(`  ${p.from.padEnd(11)} → ${p.to}  ${p.kind === "SILICON" ? "硅基" : "碳基"}${p.kind === "CARBON" && !p.kept ? "  (three digits changed)" : ""}  ${p.name}`);
  if (!process.argv.includes("--apply")) { console.log("\nNothing was changed. Add --apply to do it."); return; }
  const md = await prisma.employee.findFirstOrThrow({ where: { active: true, OR: [{ role: "MD" }, { extraRoles: { has: "MD" } }] }, orderBy: { code: "asc" } });
  const r = await applyRenumber({ actorCode: md.code, silicon });
  console.log(`\nDone: ${r.plan.length} file(s) renumbered. Text rewritten in:`);
  for (const [col, n] of Object.entries(r.changed)) console.log(`  ${col}: ${n} row(s)`);
}
main().catch((e) => { console.error(e.message ?? e); process.exit(1); }).finally(() => prisma.$disconnect());
