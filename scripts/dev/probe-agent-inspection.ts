/**
 * 检测单和料号走工作钥匙 (硅基员工反馈 2026-12-23): a bot finds a part however its number is written, sees the stock, writes
 * an inspection as a draft, continues it, issues it with 所需物料与人工, and corrects the issued one — with the page's rules.
 * Invented companies and parts only.
 *   set -a && . ./.env && set +a && npx tsx scripts/dev/probe-agent-inspection.ts
 */
import { prisma } from "../../src/lib/db";
import { onboardAsset } from "../../src/server/alm";
import { createCustomerAtIntake } from "../../src/server/crm";
import { receiveEquipment } from "../../src/server/slm-docs";
import { partIdsMatching, recordStockDoc, squashPartNo } from "../../src/server/scm";
import { routeIntake, setRoutingRule } from "../../src/server/intake-route";
import { callTool, toolList } from "../../src/server/agent-api";
import type { AgentWho } from "../../src/server/agent-keys";

const assert = (c: unknown, m: string) => { if (!c) throw new Error(`AGENT-INSPECTION FAIL: ${m}`); console.log("  ok  " + m); };
const refused = async (run: () => Promise<unknown>) => { try { await run(); return ""; } catch (e) { return (e as Error).message; } };
const stamp = String(Date.now()).slice(-6);

async function main() {
  const md = await prisma.employee.findFirstOrThrow({ where: { role: "MD", active: true }, orderBy: { code: "asc" } });
  const eng = await prisma.employee.findFirstOrThrow({ where: { role: "ENGINEER", active: true, kind: "CARBON" } });
  const mk = async (role: "SALES" | "FINANCE", n: number) => { const e = await prisma.employee.create({ data: { code: `ESTH96${n}${stamp.slice(-4)}`, entityId: md.entityId, name: `Probe ${role} bot ${stamp}`, email: `bot-i-${role}-${n}-${stamp}@example.test`, role, kind: "SILICON", passwordHash: "!" } as never }); return { id: e.id, code: e.code, name: e.name, role: e.role, extraRoles: e.extraRoles, position: null, keyId: "probe" } satisfies AgentWho; };
  const kam = await mk("SALES", 1), other = await mk("SALES", 2), fin = await mk("FINANCE", 3);
  const call = async <T = Record<string, unknown>>(who: AgentWho, name: string, input: Record<string, unknown>) => (await callTool(who, name, input)).result as T;
  const rules = await prisma.repairRoutingRule.findMany();
  await setRoutingRule({ actorCode: md.code, assetType: "VFD", mode: "SELF" });
  try {
    console.log("1. 料号检索：空格和符号不挡路");
    const mod = await prisma.part.create({ data: { binLocation: "T-01", sku: `DAN-SKKT ${stamp}/16 E`, vendorPartNo: `SKKT ${stamp}/16 E`, name: "Thyristor module", lastCost: 4200 } });
    const fan = await prisma.part.create({ data: { binLocation: "T-01", sku: `PRB-FAN-${stamp}`, vendorPartNo: `FAN-${stamp}`, name: "Cooling fan 24 V", lastCost: 300 } });
    await recordStockDoc({ actorCode: md.code, direction: "IN", lines: [{ partSku: mod.sku, qty: 3, unitCost: 4200 }], supplierRef: "opening" });
    assert(squashPartNo("DAN-SKKT 570/16 E") === "DANSKKT57016E", "去掉空格和符号后再比");
    assert((await partIdsMatching(`SKKT${stamp}`)).includes(mod.id) && (await partIdsMatching(`skkt ${stamp}`)).includes(mod.id) && (await partIdsMatching(`SKKT-${stamp}/16E`)).includes(mod.id), `搜 SKKT${stamp} 找得到 ${mod.sku}`);
    assert(!(await partIdsMatching(`SKKT${stamp}99`)).includes(mod.id), "不是同一个号的搜不到");
    const hit = await call<{ sku: string; onHand: number; lastCost?: number }[]>(kam, "search_parts", { q: `SKKT${stamp}` });
    assert(hit.length === 1 && hit[0].sku === mod.sku && hit[0].onHand === 3 && !("lastCost" in hit[0]), "接口查得到，带现有库存 3；销售看不到成本");
    assert(toolList().filter((t) => ["search_parts", "get_inspection", "save_inspection", "amend_inspection"].includes(t.name)).length === 4, "四个工具都在清单里");

    console.log("2. 检测单：草稿、接着写、正式出单");
    const c = await createCustomerAtIntake({ actorCode: eng.code, name: `Probe Inspect ${stamp} Co., Ltd.` });
    await prisma.customer.update({ where: { id: c.id }, data: { siliconId: kam.id, taxId: `0105${stamp}9911`, branchCode: "00000" } });
    const a = await onboardAsset({ createdByEmployeeCode: eng.code, type: "VFD", serialNumber: `AI${stamp}-1`, customerId: c.id });
    const ev = await receiveEquipment({ actorCode: eng.code, items: [{ assetCode: a.code, fault: "F30001" }] });
    const no = (await routeIntake({ erNo: ev.sourceDocNo!, actorCode: eng.code })).routed[0].orderNo;
    assert((await refused(() => call(fin, "save_inspection", { order: no, assetCode: a.code, findings: "x" }))) === "REPORTS_NOT_YOUR_ROLE", "财务的钥匙不能写检测单");
    assert((await refused(() => call(other, "save_inspection", { order: no, assetCode: a.code, findings: "x" }))).startsWith("AGENT_NOT_YOUR_ORDER"), "别的 KAM 写不了这家客户的单");
    const d1 = await call<{ no: string; draft: boolean; needs: { partSku?: string; onHand?: number; short?: number }[] }>(kam, "save_inspection", { order: no, assetCode: a.code, engineer: eng.code, findings: "thyristor module shorted", needs: [{ kind: "PART", partSku: `SKKT${stamp}/16E`, description: "Thyristor module", qty: 5 }] });
    assert(d1.draft && d1.needs[0].onHand === 3 && d1.needs[0].short === 2, "草稿存下了；需要 5 个、库存 3 个、缺 2 个，当场告知");
    assert((await prisma.document.count({ where: { no: d1.no } })) === 0, "草稿不出单号登记，业务单不往前走");
    assert((await refused(() => call(kam, "save_inspection", { order: no, assetCode: a.code, draft: false, findings: "thyristor module shorted" }))) === "INTH_PLAN_REQUIRED", "自修单正式出检测单必须写维修方案");
    assert((await refused(() => call(kam, "amend_inspection", { no: d1.no, findings: "x" }))).startsWith("REPORT_IS_DRAFT"), "草稿不能走“修改”，接着写就行");
    const d2 = await call<{ no: string; draft: boolean; estimatedCost: number; quoteDrafted: boolean; needs: { short?: number }[] }>(kam, "save_inspection", { order: no, assetCode: a.code, engineer: eng.code, draft: false, findings: "thyristor module shorted, fan worn", probableCause: "overload", recommendation: "repair", repairPlan: "replace 2 modules and the fan",
      needs: [{ kind: "PART", partSku: mod.sku, description: "Thyristor module", qty: 2 }, { kind: "PART", partSku: fan.sku, description: "Cooling fan", qty: 1, unitCost: 300 }, { kind: "LABOUR", description: "Bench repair and test", qty: 4, unit: "h", unitCost: 250 }] });
    assert(d2.no === d1.no && !d2.draft && d2.estimatedCost === 2 * 4200 + 300 + 1000, "同一个单号正式出单；预估成本 = 物料 + 人工");
    assert(d2.needs[0].short === 0 && d2.needs[1].short === 1 && d2.quoteDrafted, "模块库里够，风扇缺 1 个；报价草稿自动写出");
    assert((await refused(() => call(kam, "save_inspection", { order: no, assetCode: a.code, findings: "again" }))) === `INTH_EXISTS:${d1.no}`, "同一台设备不出第二张检测单");

    console.log("3. 读和改");
    const r = await call<{ draft: boolean; findings: string; needs: unknown[]; engineer: string }>(kam, "get_inspection", { order: no, assetCode: a.code });
    assert(!r.draft && r.needs.length === 3 && r.engineer.startsWith(eng.code), "按业务单和设备读得到，检测人是指定的工程师");
    assert((await refused(() => call(kam, "amend_inspection", { no: d1.no, findings: "x" }))).startsWith("REPORT_AMEND_ROLE"), "已出的检测单只有 MD 和工程师能改：销售的钥匙被拒（原有规矩）");
    await prisma.employee.update({ where: { id: kam.id }, data: { extraRoles: ["ENGINEER"] } }); kam.extraRoles = ["ENGINEER"];
    const am = await call<{ needs: { partSku?: string; qty: number }[]; estimatedCost: number }>(kam, "amend_inspection", { no: d1.no, findings: "thyristor module shorted, fan worn, DC link capacitor swollen", needs: [{ kind: "PART", partSku: mod.sku, description: "Thyristor module", qty: 2 }, { kind: "PART", partSku: fan.sku, description: "Cooling fan", qty: 1, unitCost: 300 }, { kind: "PART", description: "DC link capacitor 4700 uF", qty: 2, unitCost: 800 }, { kind: "LABOUR", description: "Bench repair and test", qty: 5, unit: "h", unitCost: 250 }] });
    const after = await call<{ findings: string; probableCause: string; repairPlan: string; needs: unknown[] }>(kam, "get_inspection", { no: d1.no });
    assert(am.needs.length === 4 && after.findings.includes("capacitor") && after.probableCause === "overload" && after.repairPlan === "replace 2 modules and the fan", "后来发现的加进同一张检测单；没发的字段原样留着");
    assert((await refused(() => call(other, "get_inspection", { no: d1.no }))).startsWith("AGENT_NOT_YOUR_ORDER") && (await refused(() => call(kam, "get_inspection", { no: "INTH99999999" }))) === "INTH_NOT_FOUND", "别的 KAM 读不了；不存在的单号说查无此单");
    console.log("AGENT-INSPECTION OK");
  } finally {
    await prisma.repairRoutingRule.deleteMany(); if (rules.length) await prisma.repairRoutingRule.createMany({ data: rules });
  }
}
main().catch((e) => { console.error(e.message ?? e); process.exit(1); }).finally(() => prisma.$disconnect());
