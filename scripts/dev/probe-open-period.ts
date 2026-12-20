/**
 * 月底前全开 (朱总 2026-12-19): every carbon employee gets the business roles; the signatures stay; it ends by itself.
 *   npx tsx scripts/dev/probe-open-period.ts
 */
import { prisma } from "../../src/lib/db";
import { can, hasRole, menuAllows } from "../../src/lib/caps";
import { closeAll, closeIfDue, openAll } from "../../src/server/open-period";
import { createEmployee } from "../../src/server/opd";
import { setRole } from "../../src/server/perm";

const assert = (c: unknown, m: string) => { if (!c) throw new Error(`OPEN FAIL: ${m}`); console.log("  ok  " + m); };
async function main() {
  const md = await prisma.employee.findUniqueOrThrow({ where: { code: "ECTH26001" } });
  const s = Date.now().toString().slice(-6);
  const eng = await createEmployee({ actorCode: md.code, entityCode: "DCiT", name: `Open Eng ${s}`, role: "ENGINEER", email: `oe${s}@dcit.test`, password: "probe123" });
  const fin = await createEmployee({ actorCode: md.code, entityCode: "DCiT", name: `Open Fin ${s}`, role: "FINANCE", email: `of${s}@dcit.test`, password: "probe123" });
  const bot = await createEmployee({ actorCode: md.code, entityCode: "DCiT", name: `Open Bot ${s}`, role: "ENGINEER", kind: "SILICON" } as never);
  await closeAll(md.code);
  const until = new Date(Date.now() + 86400_000);
  await openAll(md.code, until);
  const get = (code: string) => prisma.employee.findUniqueOrThrow({ where: { code } });
  let e = await get(eng.code), f = await get(fin.code);
  assert(hasRole(e, "SALES") && hasRole(e, "PURCHASING") && can.editPrice(e) && can.cost(e) && menuAllows(e, "purchaseOrders") && menuAllows(e, "customers"), "an engineer now quotes, buys and sees every business page");
  assert(!can.invoice(e) && !can.margin(e) && !hasRole(e, "FINANCE", "HR", "MD") && !can.staff(e) && !menuAllows(e, "cashPlan") && !menuAllows(e, "ledger"), "but signs nothing: no tax invoice, no margin, no finance pages, no HR, nobody else's file or salary");
  assert(hasRole(f, "SALES", "ENGINEER") && can.invoice(f), "finance does business too, and still issues the tax invoices");
  { const b = await get(bot.code); assert(!!b.openUntil && b.extraRoles.length > 0 && !b.extraRoles.includes("FINANCE") && !b.extraRoles.includes("MD"), `a silicon employee is opened the same way (朱总 2026-12-20): ${b.role} + ${b.extraRoles.join(", ")} — no finance, no MD`); }
  assert((await get(md.code)).openUntil === null, "the MD is untouched");
  // the MD changes a person's own roles during the period: kept for afterwards, the business roles stay on top
  await setRole(md.code, eng.code, "ENGINEER", ["HR"]);
  e = await get(eng.code);
  assert(hasRole(e, "HR") && hasRole(e, "SALES") && e.openBefore.join() === "HR", "a role the MD adds during the period is the person's own");
  // the day passes
  await prisma.employee.updateMany({ where: { openUntil: { not: null } }, data: { openUntil: new Date(Date.now() - 1000) } });
  const back = await closeIfDue(await get(eng.code));
  assert(back.extraRoles.join() === "HR" && !hasRole(back, "SALES") && (await get(eng.code)).openUntil === null, "after the day the engineer is back to their own roles (with the HR the MD gave)");
  await closeAll(md.code);
  assert((await get(fin.code)).extraRoles.length === 0, "ended early: everyone back");
  console.log("OPEN-PERIOD PROBE PASSED");
}
main().then(() => process.exit(0)).catch((e) => { console.error(e); process.exit(1); });
