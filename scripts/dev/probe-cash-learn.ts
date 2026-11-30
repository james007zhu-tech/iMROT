/**
 * 现金计划的学习 (朱总 2026-11-30) against a real database: an old cash book (invented, dated 2019 so it stands apart from
 * everything else in the test database) teaches the fixed payments; the plan carries them marked as learned; what a
 * person stops or corrects stays theirs; a payment that ends is switched off.
 *   npx tsx scripts/dev/probe-cash-learn.ts
 */
import { prisma } from "../../src/lib/db";
import { buildCashPlan, learnCashHabits, saveRecurring, stopRecurring } from "../../src/server/cash-plan";

const assert = (c: unknown, m: string) => { if (!c) throw new Error(`CASH LEARN FAIL: ${m}`); console.log("  ok  " + m); };

async function main() {
  const md = await prisma.employee.findUniqueOrThrow({ where: { code: "ETH2611001" } });
  const entity = await prisma.legalEntity.findUniqueOrThrow({ where: { countryCode: "TH" } });
  const tag = `probe-cash-${Date.now()}`;
  const clean = async () => { await prisma.legacyDoc.deleteMany({ where: { legacyId: { startsWith: "probe-cash-" } } }); await prisma.recurringPayment.deleteMany({ where: { entityId: entity.id, startMonth: { lt: "2020-01" } } }); await prisma.flowEvent.deleteMany({ where: { kind: "CASH", detail: { path: ["month"], string_starts_with: "2019" } } }); };
  await clean();
  let n = 0;
  const pay = (day: string, category: string, sub: string, amount: number, payee: string) => prisma.legacyDoc.create({ data: { legacyId: `${tag}-${n++}`, kind: "LEDGER", form: "明细账", docDate: new Date(`${day}T00:00:00Z`), amount, currency: "THB", refs: [],
    data: { fields: [["收支类型", "支出-泰铢"], ["类别", category], ["子类别", sub], ["金额", String(amount)], ["对方单位", payee], ["明细", ""], ["收支账户", "KBANK"]] } } });
  for (const m of ["2019-01", "2019-02", "2019-03", "2019-04", "2019-05", "2019-06"]) {
    for (const d of ["03", "09", "14", "19", "24"]) await pay(`${m}-${d}`, "运营费用", "燃油费", 800 + Number(d) * 10 + Number(m.slice(5)) * 7, "PTT");
    await pay(`${m}-${m === "2019-02" ? "28" : "30"}`, "运营费用", "房租", 18000, m < "2019-04" ? "Landlord" : "LANDLORD CO.");
    await pay(`${m}-${m === "2019-02" ? "27" : "29"}`, "运营成本", "工资", 80000 + Number(m.slice(5)) * 1000, "staff");
    if (m !== "2019-03") await pay(`${m}-15`, "税金", "税金", 6000 + Number(m.slice(5)) * 500, "RD");
    if (m < "2019-04") await pay(`${m}-05`, "运营费用", "房租", 14000, "Old room");
  }

  // a line somebody saved without a date: it has no month, and must not stop the learning
  await prisma.legacyDoc.create({ data: { legacyId: `${tag}-nodate`, kind: "LEDGER", form: "明细账", docDate: null, amount: 500, currency: "THB", refs: [], data: { fields: [["收支类型", "支出-泰铢"], ["类别", "运营费用"], ["子类别", "房租"], ["金额", "500"]] } } });

  console.log("从流水里学");
  const first = await learnCashHabits(entity.id, "2019-07"); if (process.env.DEBUG_CASH) console.log(first);
  const rows = await prisma.recurringPayment.findMany({ where: { entityId: entity.id, startMonth: "2019-07" } });
  const rent = rows.find((r) => Number(r.amount) === 18000)!;
  assert(first.filter((f) => f.what === "NEW").length === 4 && rows.length === 4 && rows.every((r) => r.source === "LEARNED" && r.active), "学到 4 笔：房租、工资、税、日常费用");
  assert(rent.dayOfMonth === 31 && rent.payee === "LANDLORD CO." && rent.purpose === "房租" && ((rent.basis as { months: string[] }).months.length === 6), "房租 18,000，月底付，认金额不认收款人的写法");
  assert(!rows.some((r) => Number(r.amount) === 14000), "三月以后不再付的那间房，不进计划");
  const wages = rows.find((r) => (r.basis as { kind: string }).kind === "PAYROLL")!;
  assert(Number(wages.amount) === 85000 && Number(wages.amountMin) === 84000 && Number(wages.amountMax) === 86000 && wages.dayOfMonth === 29, "工资：近三个月的中间数和范围，29 日付");
  assert((await learnCashHabits(entity.id, "2019-07")).length === 0 && (await prisma.recurringPayment.count({ where: { entityId: entity.id, startMonth: "2019-07" } })) === 4, "再学一次，没有新东西就什么都不改");

  console.log("进计划");
  const plan = await buildCashPlan(entity.id, "2019-07");
  const learned = plan.lines.filter((l) => l.learned); if (process.env.DEBUG_CASH) console.log(JSON.stringify(plan.lines.map((l) => [l.date, l.kind, l.amount, l.estimate, l.learned])));
  const r = learned.find((l) => l.learned!.kind === "FIXED")!;
  assert(r.date === "2019-07-31" && r.amount === 18000 && r.fixed && !r.estimate, "房租排在 7 月 31 日，算确定的");
  assert(learned.filter((l) => l.estimate && l.learned!.low != null && l.learned!.kind !== "PAYROLL").length === 2 && learned.find((l) => l.learned!.kind === "TAX")!.date === "2019-07-15", "税和日常费用是估计，带着范围");
  const own = plan.lines.some((l) => l.kind === "PAYROLL"), fromBook = learned.some((l) => l.learned!.kind === "PAYROLL");
  assert(own !== fromBook, own ? "系统自己有工资数（薪资档案）时，流水学到的工资让位，不重复算" : "系统没有工资数时，用流水学到的工资");

  console.log("人改过的归人；停付的自己关掉");
  await saveRecurring(entity.id, md, rent.id, { payee: "LANDLORD CO.", purpose: "房租", amount: 19000, dayOfMonth: 28, startMonth: "2019-07" });
  await stopRecurring(md, rows.find((x) => (x.basis as { kind: string }).kind === "EVERYDAY")!.id);
  await pay("2019-07-30", "运营费用", "房租", 18000, "LANDLORD CO.");
  for (const d of ["03", "09", "14", "19", "24"]) await pay(`2019-07-${d}`, "运营费用", "燃油费", 900, "PTT");
  await pay("2019-07-29", "运营成本", "工资", 90000, "staff");
  const again = await learnCashHabits(entity.id, "2019-08");
  const now = await prisma.recurringPayment.findMany({ where: { entityId: entity.id, startMonth: { lt: "2020-01" } } });
  assert(Number(now.find((x) => x.id === rent.id)!.amount) === 19000 && now.find((x) => x.id === rent.id)!.source === "MANUAL" && now.filter((x) => (x.basis as { key?: string } | null)?.key === (rent.basis as { key: string }).key).length === 1, "财务改过的房租不再被系统改，也不重复建");
  assert(!now.find((x) => (x.basis as { kind: string }).kind === "EVERYDAY")!.active, "财务停掉的那一行不会被重新打开");
  assert(again.some((c) => c.what === "CHANGED" && c.kind === "PAYROLL") && Number(now.find((x) => (x.basis as { kind: string }).kind === "PAYROLL")!.amount) === 86000, "工资跟着新的一个月更新");
  assert((await prisma.flowEvent.count({ where: { kind: "CASH", detail: { path: ["month"], string_starts_with: "2019" } } })) === 2, "每次学到东西都记了一笔");
  await clean();
  console.log("CASH LEARN PASSED");
}
main().catch(async (e) => { console.error(e); process.exitCode = 1; }).finally(() => prisma.$disconnect());
