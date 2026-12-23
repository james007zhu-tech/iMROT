/**
 * 改错的口子 + 请购单 + 料号建档 (朱总 / 硅基员工 2026-12-23, AGENTS rule 112): the order's reported problem, a machine's
 * location and model, one machine taken off an order (and off its ERTH), a quote line deleted, a part opened, a PRTH written
 * from material lines, the head office's project number — through the work key, each by the page's own function.
 * Run: npx tsx scripts/dev/probe-corrections.ts   (local test database only)
 */
import { prisma } from "../../src/lib/db";
import { onboardAsset } from "../../src/server/alm";
import { createCustomerAtIntake } from "../../src/server/crm";
import { receiveEquipment } from "../../src/server/slm-docs";
import { routeIntake, setRoutingRule } from "../../src/server/intake-route";
import { callTool, toolList } from "../../src/server/agent-api";
import { buildFields } from "../../src/server/reports";
import { sealState } from "../../src/server/seal";
import type { AgentWho } from "../../src/server/agent-keys";

const assert = (c: unknown, m: string) => { if (!c) throw new Error(`CORRECTIONS FAIL: ${m}`); console.log("  ok  " + m); };
const refused = async (run: () => Promise<unknown>) => { try { await run(); return ""; } catch (e) { return (e as Error).message; } };
const stamp = String(Date.now()).slice(-6);

async function main() {
  const md = await prisma.employee.findFirstOrThrow({ where: { role: "MD", active: true }, orderBy: { code: "asc" } });
  const eng = await prisma.employee.findFirstOrThrow({ where: { role: "ENGINEER", active: true, kind: "CARBON" } });
  const mk = async (role: "SALES" | "FINANCE", n: number) => { const e = await prisma.employee.create({ data: { code: `ESTH95${n}${stamp.slice(-4)}`, entityId: md.entityId, name: `Probe ${role} bot ${n} ${stamp}`, email: `bot-c-${role}-${n}-${stamp}@example.test`, role, kind: "SILICON", passwordHash: "!" } as never }); return { id: e.id, code: e.code, name: e.name, role: e.role, extraRoles: [], position: null, keyId: "probe" } as AgentWho; };
  const kam = await mk("SALES", 1), other = await mk("SALES", 2), fin = await mk("FINANCE", 3);
  const call = async <T = Record<string, unknown>>(who: AgentWho, name: string, input: Record<string, unknown>) => (await callTool(who, name, input)).result as T;
  const rules = await prisma.repairRoutingRule.findMany();
  await setRoutingRule({ actorCode: md.code, assetType: "VFD", mode: "SELF" });
  try {
    const names = ["update_order", "update_asset", "remove_machine_from_order", "remove_quote_line", "create_part", "create_purchase_request", "set_order_project", "get_document_pdf"];
    assert(names.every((n) => toolList().some((t) => t.name === n)), "八个新工具都在清单里");
    const c = await createCustomerAtIntake({ actorCode: eng.code, name: `Probe Correct ${stamp} Co., Ltd.` });
    await prisma.customer.update({ where: { id: c.id }, data: { siliconId: kam.id, salesId: kam.id } });
    const a1 = await onboardAsset({ createdByEmployeeCode: eng.code, type: "VFD", serialNumber: `CR${stamp}-1`, customerId: c.id });
    const a2 = await onboardAsset({ createdByEmployeeCode: eng.code, type: "VFD", serialNumber: `CR${stamp}-2`, customerId: c.id });
    const ev = await receiveEquipment({ actorCode: eng.code, items: [{ assetCode: a1.code, fault: "F30001" }, { assetCode: a2.code, fault: "no display" }] });
    const er = ev.sourceDocNo!;
    const no = (await routeIntake({ erNo: er, actorCode: eng.code })).routed[0].orderNo;
    const order = () => prisma.serviceOrder.findUniqueOrThrow({ where: { no }, include: { assets: { include: { asset: { select: { code: true } } } }, lines: { orderBy: { lineNo: "asc" } } } });
    assert((await order()).assets.length === 2, `${no} 上有两台设备，同一张 ${er}`);

    console.log("1. 故障现象");
    const u1 = await call<{ changed: string[] }>(kam, "update_order", { no, reportedSymptom: "Trips on overcurrent at start", reportedAlarm: "F30001", productionImpact: "stopped" });
    const o1 = await order();
    assert(u1.changed.length === 3 && o1.reportedSymptom === "Trips on overcurrent at start" && o1.reportedAlarm === "F30001" && o1.productionImpact === "STOPPED", "三项都改了");
    assert((await call<{ changed: string[] }>(kam, "update_order", { no, reportedAlarm: "F30001" })).changed.length === 0, "没变的不写");
    assert((await refused(() => call(kam, "update_order", { no, reportedSymptom: "  " }))) === "ORDER_SYMPTOM_REQUIRED", "故障现象不能清空");
    assert((await refused(() => call(other, "update_order", { no, reportedSymptom: "x" }))) !== "", "别的 KAM 改不了这家客户的单");
    assert((await refused(() => call(fin, "update_order", { no, reportedSymptom: "x" }))) === "NO_PERMISSION", "财务不改故障现象");
    assert((await prisma.auditLog.count({ where: { action: "ORDER_REPORT_CORRECTED", target: no } })) === 1, "改前改后记在操作记录里");

    console.log("2. 设备位置和型号");
    const ua = await call<{ changed: string[]; location: string; modelId: string | null; modelCreated: boolean; model: { code: string; brand: string } | null }>(kam, "update_asset", { assetCode: a1.code, location: "Mixing line 2 / MCC-4", brand: "PROBECO", series: `PX${stamp}`, modelCode: `PX${stamp}-4300-H3`, powerKw: 22, voltageV: 400 });
    assert(ua.changed.includes("location") && ua.changed.includes("model") && ua.location === "Mixing line 2 / MCC-4" && !!ua.modelId && ua.modelCreated && ua.model?.code === `PX${stamp}-4300-H3`, "位置改了；库里没有的型号带品牌和系列就建出来，modelId 不再是空");
    assert((await prisma.assetEvent.count({ where: { assetId: a1.id, type: "TRANSFERRED" } })) === 1, "位置变化在设备履历里留了一条（从哪到哪）");
    const ub = await call<{ changed: string[]; modelId: string | null; modelCreated: boolean }>(kam, "update_asset", { assetCode: a2.code, modelCode: `PX${stamp}-4300-H3` });
    assert(ub.modelId === ua.modelId && !ub.modelCreated, "第二台用同一个型号：不再建第二个");
    assert((await refused(() => call(kam, "update_asset", { assetCode: a2.code, modelCode: `NOPE-${stamp}` }))).startsWith("MODEL_NEEDS_BRAND_SERIES"), "库里没有、又没给品牌系列：说明原因，不乱建");
    assert((await refused(() => call(other, "update_asset", { assetCode: a1.code, location: "x" }))).startsWith("ASSET_NOT_FOUND"), "别的 KAM 碰不到这家客户的设备");

    console.log("3. 删报价行、移除单台设备");
    const { setQuoteLines } = await import("../../src/server/slm-docs");
    await prisma.serviceOrder.update({ where: { no }, data: { modeSetAt: new Date(), modeSetBy: md.code } });
    await setQuoteLines({ serviceOrderNo: no, actorCode: md.code, hold: true, lines: [
      { assetCode: a1.code, description: "Replace IGBT module", qty: 1, unit: "job", unitPrice: 9000, unitCost: 4000, leadDays: 5, customerDocNo: "CGSQ-1" },
      { assetCode: a1.code, description: "Replace cooling fan", qty: 1, unit: "job", unitPrice: 1500, unitCost: 500, leadDays: 3 },
      { assetCode: a2.code, description: "Replace control board", qty: 1, unit: "job", unitPrice: 7000, unitCost: 3000 }] });
    assert((await refused(() => call(kam, "remove_machine_from_order", { no, assetCode: a2.code, reason: "belongs to another job" }))).startsWith("MACHINE_HAS_QUOTE_LINES"), "还有报价行的设备不让移除");
    assert((await refused(() => call(kam, "remove_quote_line", { no, lineNos: [9] }))).startsWith("QUOTE_LINE_NOT_FOUND"), "没有这一行：说没有");
    const rq = await call<{ removed: { lineNo: number }[]; linesLeft: number; total: number }>(kam, "remove_quote_line", { no, lineNos: [3] });
    const o3 = await order();
    assert(rq.linesLeft === 2 && o3.lines.length === 2 && o3.lines[0].customerDocNo === "CGSQ-1" && o3.lines[0].leadDays === 5 && Number(o3.lines[0].unitCost) === 4000 && Number(o3.lines[1].unitPrice) === 1500, "删了第 3 行；留下的行价格、成本、工期、客户单号都没动");
    assert(Math.abs(Number(o3.subtotal) - 10500) < 0.01, "合计重算成 10,500");
    assert((await refused(() => call(kam, "remove_machine_from_order", { no, assetCode: a2.code, reason: "x" }))) === "REMOVE_REASON_REQUIRED", "移除要写原因");
    const rm = await call<{ removed: string; machinesLeft: string[]; offReceipt: string[] }>(kam, "remove_machine_from_order", { no, assetCode: a2.code, reason: "entered on the receipt by mistake", offReceipt: true });
    const o4 = await order();
    assert(rm.removed === a2.code && o4.assets.length === 1 && o4.assets[0].asset.code === a1.code && rm.offReceipt[0] === er, "设备离开了这张单，同时移出了接收单");
    const evs = await prisma.assetEvent.findMany({ where: { assetId: a2.id }, orderBy: { occurredAt: "asc" } });
    assert(!evs.some((e) => e.type === "RECEIVED_WORKSHOP") && evs.some((e) => (e.payload as { correction?: string } | null)?.correction === "OFF_RECEIPT" && ((e.payload as { was?: { sourceDocNo?: string } }).was?.sourceDocNo === er)), "接收记录没有删：留在设备履历里，写明原来是哪张接收单、为什么移出");
    const erFields = (await buildFields(er)).values as Record<string, unknown>;
    assert(!JSON.stringify(erFields).includes(a2.code) && JSON.stringify(erFields).includes(a1.code), "接收单再导出只剩留下的那台");
    assert((await prisma.document.findUniqueOrThrow({ where: { no: er } })).serviceOrderId === o4.id, "接收单还挂在原业务单上");
    assert((await refused(() => call(kam, "remove_machine_from_order", { no, assetCode: a1.code, reason: "last one" }))).startsWith("ORDER_NEEDS_MACHINE"), "最后一台不能移除");
    const { openOrderFor } = await import("../../src/server/asset-first");
    assert(!(await openOrderFor(prisma, a2.id)), "被移除的设备不在任何未结业务单上，可以挂到别的单");

    console.log("4. Prepared by 取销售负责人");
    const pb = (await buildFields(no, "04")).values as Record<string, unknown>;
    assert(pb.PREPARED_BY === kam.name, `报价单的 Prepared by 是这张单的销售负责人（${kam.name}），不是谁点的导出`);
    const st = await sealState(no, "04");
    assert(!st.ok && st.reason === "SEAL_NO_SIGNATURE" && st.who === kam.name, "签章版等的是销售负责人自己的签名");

    console.log("5. 料号建档、请购单、行级币种、总部项目号");
    const p1 = await call<{ created: boolean; sku: string; partId: string }>(kam, "create_part", { vendorPartNo: `SC-N7P(24V)-${stamp}`, name: "Contactor 24 V coil" });
    const p2 = await call<{ created: boolean; sku: string; partId: string }>(kam, "create_part", { vendorPartNo: `scn7p24v${stamp}`, name: "same again" });
    assert(p1.created && p1.sku === `GEN-SC-N7P(24V)-${stamp}` && !p2.created && p2.partId === p1.partId, "新料号建出来；换个写法再建，回的是同一个，不建第二个");
    assert((await refused(() => call(fin, "create_part", { vendorPartNo: `X-${stamp}`, name: "x" }))) === "NO_PERMISSION", "财务不建料号");
    assert((await refused(() => call(kam, "create_purchase_request", { orderNo: no, items: [{ description: "Something without a part", qty: 1 }] }))).startsWith("BUY_NEEDS_SKU"), "没有料号的行：说是哪一行，不出单");
    const before = await order();
    const pr = await call<{ no: string; status: string; order: string; neededBy: string; lines: { partSku: string; estUnitCost: number; currency: string; neededBy: string; condition: string }[] }>(kam, "create_purchase_request", { orderNo: no, items: [{ partSku: p1.sku, description: "Contactor 24 V coil", qty: 2, unit: "pcs", condition: "new", estUnitCost: 1140, currency: "cny", neededBy: "2026-12-30", sourceUrl: "https://example.test/item/1", note: "probe" }] });
    const after = await order();
    assert(/^(TEST-)?PRTH/.test(pr.no) && pr.order === no && pr.neededBy === "2026-12-30" && pr.lines[0].estUnitCost === 1140 && pr.lines[0].currency === "CNY" && pr.lines[0].condition === "NEW", `${pr.no} 出来了：没有检测单也行，保留人民币估价和需求日`);
    assert(after.status === before.status && after.quoteSentAt?.getTime() === before.quoteSentAt?.getTime() && after.lines.length === before.lines.length, "业务单没动，没有触发对客报价");
    const rfq = JSON.stringify((await buildFields(pr.no)).values);
    assert(!rfq.includes("1140") && !rfq.includes("example.test") && !rfq.includes(c.name), "发给供应商的询价单上没有我们的估价、来源链接和客户名");
    const pdf = await call<{ url: string }>(kam, "get_document_pdf", { no: pr.no });
    assert(pdf.url === `/api/agent/v1/documents/${pr.no}?format=pdf`, "PDF 的地址拿得到");
    const ins = await call<{ no: string; needs: { unitCost?: number; origUnitCost?: number; currency?: string }[] }>(kam, "save_inspection", { order: no, assetCode: a1.code, engineer: eng.code, findings: "IGBT shorted", needs: [{ kind: "PART", partSku: p1.sku, description: "Contactor", qty: 1, unitCost: 108, currency: "CNY" }, { kind: "LABOUR", description: "Repair", qty: 2, unitCost: 300 }] });
    const n0 = ins.needs[0], n1 = ins.needs[1];
    assert(n0.currency === "CNY" && n0.origUnitCost === 108 && n0.unitCost! > 108 * 3 && n0.unitCost! < 108 * 7 && n1.unitCost === 300 && !n1.currency, `人民币 108 换成了泰铢 ${n0.unitCost}，原币种单价留着；没写币种的行照旧`);
    const ep = await call<{ erpProjectNo: string }>(kam, "set_order_project", { no, erpProjectNo: "DCTG2612220389" });
    assert(ep.erpProjectNo === "DCTG2612220389" && (await order()).erpProjectNo === "DCTG2612220389", "总部项目号写上了");
    assert(!JSON.stringify((await buildFields(no, "04")).values).includes("DCTG2612220389"), "总部项目号不印在给客户的报价单上");
    assert((await refused(() => call(kam, "set_order_project", { no, erpProjectNo: "bad no!" }))) === "ERP_PROJECT_NO_BAD", "项目号格式不对的不收");

    console.log("6. 已经收到业务单上的设备，不再报“没有接收单”");
    const a3 = await onboardAsset({ createdByEmployeeCode: eng.code, type: "VFD", serialNumber: `CR${stamp}-3`, customerId: c.id });
    await (await import("../../src/server/slm")).addMachinesToOrder({ no, actorCode: eng.code, assetCodes: [a3.code] });
    await receiveEquipment({ actorCode: eng.code, serviceOrderNo: no, items: [{ assetCode: a3.code, fault: "late arrival" }] });
    const { routeBatch } = await import("../../src/server/equipment-intake");
    const why = await refused(() => routeBatch({ assetCodes: [a3.code], route: "REPAIR" }, { employeeCode: eng.code } as never));
    assert(why.startsWith(`ROUTE_ALREADY_ON_ORDER:${no}:`), "说的是“已经在业务单上”，带单号");
    const d3 = await call<{ no: string; draft: boolean }>(kam, "save_inspection", { order: no, assetCode: a3.code, engineer: eng.code, findings: "to be inspected" });
    assert(d3.draft && /INTH/.test(d3.no), `在那张单上直接出了检测单草稿 ${d3.no}`);
  } finally {
    await prisma.repairRoutingRule.deleteMany(); if (rules.length) await prisma.repairRoutingRule.createMany({ data: rules });
  }
  console.log("CORRECTIONS PROBE OK");
}
main().then(() => process.exit(0), (e) => { console.error((e as Error).message ?? e); process.exit(1); });
