/**
 * 库位 (朱总 2026-12-02) against a real database: who may set a part's place, how it is written, and that every change
 * is audited. Invented parts only.   npx tsx scripts/dev/probe-bin.ts
 */
import { prisma } from "../../src/lib/db";
import { createPart, setPartBin } from "../../src/server/scm";

const assert = (c: unknown, m: string) => { if (!c) throw new Error(`BIN FAIL: ${m}`); console.log("  ok  " + m); };
const refused = async (run: () => Promise<unknown>) => { try { await run(); return ""; } catch (e) { return (e as Error).message.split(":")[0]; } };

async function main() {
  const one = (role: string) => prisma.employee.findFirstOrThrow({ where: { role: role as never, active: true, extraRoles: { isEmpty: true } } });
  const [pur, eng, sales, fin] = await Promise.all([one("PURCHASING"), one("ENGINEER"), one("SALES"), one("FINANCE")]);
  const stamp = Date.now().toString().slice(-7);
  const a = await createPart({ vendorPartNo: `PROBE-BIN-${stamp}-A`, name: "Probe contactor", binLocation: " a-03-2 " });
  const b = await createPart({ vendorPartNo: `PROBE-BIN-${stamp}-B`, name: "Probe relay" });
  assert(a.binLocation === "A-03-2" && b.binLocation === null, "新建物料时可以填库位，写法统一成大写、去空格；不填就是没有库位");
  await setPartBin({ sku: b.sku, actorCode: eng.code, binLocation: "b-10-1" });
  await setPartBin({ sku: a.sku, actorCode: pur.code, binLocation: "A-04-1" });
  assert((await prisma.part.findUniqueOrThrow({ where: { id: b.id } })).binLocation === "B-10-1" && (await prisma.part.findUniqueOrThrow({ where: { id: a.id } })).binLocation === "A-04-1", "工程师和采购都能改库位");
  assert((await refused(() => setPartBin({ sku: a.sku, actorCode: sales.code, binLocation: "X-1" }))) === "NO_PERMISSION" && (await refused(() => setPartBin({ sku: a.sku, actorCode: fin.code, binLocation: "X-1" }))) === "NO_PERMISSION" && (await refused(() => setPartBin({ sku: a.sku, actorCode: pur.code, binLocation: "X".repeat(41) }))) === "BIN_TOO_LONG", "销售、财务不能改库位；太长的拒绝");
  const logs = await prisma.auditLog.findMany({ where: { action: "PART_BIN_SET", target: a.sku } });
  assert(logs.length === 1 && (logs[0].detail as { from: string; to: string }).from === "A-03-2" && (logs[0].detail as { to: string }).to === "A-04-1", "改库位记审计：从哪到哪");
  await setPartBin({ sku: a.sku, actorCode: pur.code, binLocation: "a-04-1" });
  assert((await prisma.auditLog.count({ where: { action: "PART_BIN_SET", target: a.sku } })) === 1, "没变化的保存不重复记");
  await setPartBin({ sku: a.sku, actorCode: pur.code, binLocation: "" });
  assert((await prisma.part.findUniqueOrThrow({ where: { id: a.id } })).binLocation === null, "清空 = 没有库位");
  console.log("BIN PASSED");
}
main().catch((e) => { console.error(e); process.exitCode = 1; }).finally(() => prisma.$disconnect());
