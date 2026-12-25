/**
 * 分厂整理 (朱总 2026-12-25) against a real database: a customer's plant list is rewritten in one go — codes swapped,
 * duplicates merged with everything that hangs on them, new plants added, nothing left out by accident, MD only,
 * audited. Invented customer only.   npx tsx scripts/dev/probe-plant-layout.ts
 */
import { prisma } from "../../src/lib/db";
import { arrangePlants } from "../../src/server/crm";

const assert = (c: unknown, m: string) => { if (!c) throw new Error(`PLANT-LAYOUT FAIL: ${m}`); console.log("  ok  " + m); };
const refused = async (run: () => Promise<unknown>) => { try { await run(); return ""; } catch (e) { return (e as Error).message; } };

async function main() {
  const stamp = Date.now().toString().slice(-7), ent = await prisma.legalEntity.findFirstOrThrow();
  const one = (role: string) => prisma.employee.findFirstOrThrow({ where: { role: role as never, active: true, extraRoles: { isEmpty: true } } });
  const [md, sales] = [await one("MD"), await one("SALES")];
  const c = await prisma.customer.create({ data: { code: `CTHPL${stamp}`, name: `Probe Plants ${stamp}`, entityId: ent.id } as never });
  const mk = (code: string, name: string) => prisma.plant.create({ data: { customerId: c.id, code, name } });
  const [p1, p5, p6, p7, p8, p9] = [await mk("P1", "Plant one"), await mk("P5", "Utilities"), await mk("P6", "Moto dept"), await mk("P7", "Rough"), await mk("P8", "Moto divison"), await mk("P9", "Moto division")];
  const asset = (i: number, plantId: string) => ({ code: `ATHPL${stamp}${i}`, entityId: ent.id, type: "VFD", serialNumber: `PL-${stamp}-${i}`, customerId: c.id, plantId, status: "IN_SERVICE" });
  await prisma.asset.createMany({ data: [asset(1, p1.id), asset(2, p5.id), asset(3, p5.id), asset(4, p6.id), asset(5, p7.id), asset(6, p8.id), asset(7, p9.id)] as never });
  const k = await prisma.contact.create({ data: { customerId: c.id, plantId: p8.id, name: "Probe contact" } as never });
  const layout = [{ code: "P1", name: "Plant one", from: ["P1"] }, { code: "P5", name: "Moto dept", from: ["P6", "P8", "P9"] }, { code: "P6", name: "Mixing shop" }, { code: "P7", name: "Utilities", from: ["P5"] }, { code: "P8", name: "Finishing shop" }, { code: "P9", name: "Rough", from: ["P7"] }];
  assert((await refused(() => arrangePlants({ actorCode: sales.code, customerCode: c.code, plants: layout }))) === "NO_PERMISSION", "只有 MD 能整理分厂");
  assert((await refused(() => arrangePlants({ actorCode: md.code, customerCode: c.code, plants: layout.filter((p) => p.code !== "P9") }))) === "PLANT_LEFT_OUT:P7", "漏掉一个现有分厂就拒绝，不会悄悄丢掉或覆盖");
  assert((await refused(() => arrangePlants({ actorCode: md.code, customerCode: c.code, plants: [...layout.slice(0, 5), { code: "P9", name: "Rough", from: ["P7", "P6"] }] }))) === "PLANT_USED_TWICE:P6", "一个现有分厂不能归到两处");
  assert((await prisma.plant.count({ where: { customerId: c.id } })) === 6 && (await prisma.asset.count({ where: { plantId: p5.id } })) === 2, "被拒绝时什么都没动");
  const done = await arrangePlants({ actorCode: md.code, customerCode: c.code, plants: layout });
  const now = Object.fromEntries(done.plants.map((p) => [p.code, `${p.name}:${p._count.assets}`]));
  assert(JSON.stringify(now) === JSON.stringify({ P1: "Plant one:1", P5: "Moto dept:3", P6: "Mixing shop:0", P7: "Utilities:2", P8: "Finishing shop:0", P9: "Rough:1" }), "整理后：编号互换到位，三个重复名称并成一个，两个新分厂是空的，没点到的设备原样跟着走");
  assert((await prisma.asset.findUniqueOrThrow({ where: { code: `ATHPL${stamp}2` }, include: { plant: true } })).plant?.code === "P7" && (await prisma.asset.findUniqueOrThrow({ where: { code: `ATHPL${stamp}6` }, include: { plant: true } })).plant?.code === "P5", "设备跟着自己的分厂走：原 P5 的到了 P7，并掉的那台到了 P5");
  assert((await prisma.contact.findUniqueOrThrow({ where: { id: k.id }, include: { plant: true } })).plant?.code === "P5" && done.moved.length === 2 && done.moved.every((m) => m.assets === 1), "联系人也一起并过去；并了几台记得清楚");
  const log = await prisma.auditLog.findFirstOrThrow({ where: { action: "PLANT_LAYOUT_SET", target: c.code } });
  const d = log.detail as { before: unknown[]; after: unknown[]; moved: unknown[] };
  assert(log.actorId === md.id && d.before.length === 6 && d.after.length === 6 && d.moved.length === 2, "记审计：谁改的、改前改后、并了什么");
  await arrangePlants({ actorCode: md.code, customerCode: c.code, plants: done.plants.map((p) => ({ code: p.code, name: p.name, from: [p.code] })) });
  assert((await prisma.plant.count({ where: { customerId: c.id } })) === 6, "原样再写一遍不出错、不多不少");
  await prisma.auditLog.deleteMany({ where: { action: "PLANT_LAYOUT_SET", target: c.code } }); await prisma.asset.deleteMany({ where: { customerId: c.id } }); await prisma.contact.deleteMany({ where: { customerId: c.id } }); await prisma.plant.deleteMany({ where: { customerId: c.id } }); await prisma.customer.delete({ where: { id: c.id } });
  console.log("PLANT-LAYOUT PROBE PASSED");
}
main().catch((e) => { console.error(e); process.exit(1); }).finally(() => prisma.$disconnect());
