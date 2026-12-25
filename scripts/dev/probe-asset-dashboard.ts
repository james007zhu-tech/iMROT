/**
 * 电气设备仪表盘 (朱总 2026-12-25) against a real database: a customer's board counts only that customer's own machines,
 * leaves retired ones out, keeps an unbelievable power figure out of the total, and a filter returns exactly the
 * machines behind the figure. Invented machines only.   npx tsx scripts/dev/probe-asset-dashboard.ts
 */
import { prisma } from "../../src/lib/db";
import { assetFacts, serviceActivity } from "../../src/server/asset-dashboard";
import { summarize } from "../../src/lib/asset-dashboard";

const assert = (c: unknown, m: string) => { if (!c) throw new Error(`DASHBOARD FAIL: ${m}`); console.log("  ok  " + m); };

async function main() {
  const stamp = Date.now().toString().slice(-7), ent = await prisma.legalEntity.findFirstOrThrow();
  await prisma.asset.deleteMany({ where: { code: { startsWith: "ATHDB" } } }); await prisma.plant.deleteMany({ where: { customer: { code: { startsWith: "CTHDB" } } } }); await prisma.customer.deleteMany({ where: { code: { startsWith: "CTHDB" } } }); // what an earlier failed run left behind
  const mk = (n: string) => prisma.customer.create({ data: { code: `CTHDB${stamp}${n}`, name: `Probe Dashboard ${n} ${stamp}`, entityId: ent.id } as never });
  const [a, b] = [await mk("A"), await mk("B")];
  const plant = await prisma.plant.create({ data: { customerId: a.id, code: "P1", name: "Probe plant" } });
  const row = (i: number, customerId: string, over: Record<string, unknown> = {}) => ({ code: `ATHDB${stamp}${i}`, entityId: ent.id, type: "VFD", serialNumber: `DB-${stamp}-${i}`, customerId, status: "IN_SERVICE", ...over });
  await prisma.asset.createMany({ data: [
    row(1, a.id, { plantId: plant.id, location: "Line 1", serialSource: "NAMEPLATE", configuration: { legacy: { type: "LV" }, ratedPowerKw: 75, ratedVoltageV: 380, lifecycleStage: "退市期（不再提供新备件）", priority: "一类（停机直接导致停产）" } }),
    row(2, a.id, { plantId: plant.id, location: "Line 1", serialSource: "INTERNAL", configuration: { legacy: { type: "SV" }, ratedPowerKw: 1.5, lifecycleStage: "活跃期（主推，正式售卖）" } }),
    row(3, a.id, { location: "Line 2", serialSource: "INTERNAL", configuration: { legacy: { type: "SV" }, ratedPowerKw: 45000 } }),
    row(4, a.id, { status: "RETIRED", configuration: { legacy: { type: "LV" }, ratedPowerKw: 11 } }),
    row(5, b.id, { configuration: { legacy: { type: "MV" }, ratedPowerKw: 2240 } }),
  ] as never });
  const fa = await assetFacts([a.id]), fb = await assetFacts([b.id]);
  assert(fa.facts.length === 3 && fb.facts.length === 1 && !fa.facts.some((f) => fb.facts.some((g) => g.id === f.id)), "每个客户只看到自己的设备；已报废的不计入");
  const s = summarize(fa.facts, {});
  assert(s.total === 3 && s.kw === 76.5 && s.kwToCheck === 1 && s.kwKnown === 2, "装机功率只加可信的数；45,000 kW 的伺服进「待核对」，不进总数");
  assert(s.critical === 1 && s.aging === 1 && s.plants === 1 && s.lines === 2 && s.plate === 1, "一类设备、停产型号、分厂数、机台数、铭牌序列号都数对");
  assert(fa.plants.get("P1") === "Probe plant" && s.byPlant.find((r) => r.key === "P1")?.n === 2 && s.byPlant.find((r) => r.key === "-")?.n === 1, "分厂分布：有分厂的归分厂，没分厂的单列");
  const sv = summarize(fa.facts, { cat: "SV", plant: "P1" });
  const got = await prisma.asset.findMany({ where: { id: { in: sv.ids } }, select: { code: true } });
  assert(sv.total === 1 && got.length === 1 && got[0].code === `ATHDB${stamp}2`, "按分厂 + 类别筛选，拿到的就是那一台");
  assert((await assetFacts([])).facts.length === 0, "没有客户身份时什么都不给");
  const act = await serviceActivity([a.id]);
  assert(act.open.length === 0 && act.months.length === 12 && act.months.every((m) => m.n === 0), "没有业务单的客户：未结 0 张，12 个月都是 0");
  await prisma.asset.deleteMany({ where: { customerId: { in: [a.id, b.id] } } }); await prisma.plant.deleteMany({ where: { customerId: a.id } }); await prisma.customer.deleteMany({ where: { id: { in: [a.id, b.id] } } });
  console.log("DASHBOARD PROBE PASSED");
}
main().catch((e) => { console.error(e); process.exit(1); }).finally(() => prisma.$disconnect());
