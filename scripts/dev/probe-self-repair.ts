/**
 * 流程简化 第 5 步 (开发说明 §5.1, 验收 9–10): our own repair after the customer accepted — the RPTH is opened by the
 * system, the parts are checked against the store, 开始维修 waits for them, and the engineer's finished report brings
 * the DNTH and the IVTH.
 *   set -a && . ./.env && set +a && BUSINESS_CLOSURE=on npx tsx scripts/dev/probe-self-repair.ts
 */
import { prisma } from "../../src/lib/db";
import { onboardAsset } from "../../src/server/alm";
import { createCustomerAtIntake } from "../../src/server/crm";
import { createInspection, createRepairJob, receiveEquipment, setQuoteLines } from "../../src/server/slm-docs";
import { confirmCustomerPo } from "../../src/server/slm";
import { recordStockDoc } from "../../src/server/scm";
import { askForParts, materialsOf, startRepair } from "../../src/server/repair-start";
import { repairLeads, routeIntake, setRepairLead, setRoutingRule } from "../../src/server/intake-route";
import { noticesFor } from "../../src/server/notify";

const assert = (ok: unknown, what: string) => { if (!ok) throw new Error(`SELF-REPAIR FAIL: ${what}`); console.log(`  ok  ${what}`); };
const fails = async (f: () => Promise<unknown>) => f().then(() => "ran", (e) => (e as Error).message.split(":")[0]);
const stamp = String(Date.now()).slice(-6);

async function main() {
  const md = await prisma.employee.findFirstOrThrow({ where: { role: "MD", active: true } });
  const engs = await prisma.employee.findMany({ where: { role: "ENGINEER", active: true, kind: "CARBON" }, take: 2, orderBy: { code: "asc" } });
  const eng = engs[0], other = engs[1];
  const sales = await prisma.employee.findFirstOrThrow({ where: { role: "SALES", active: true, kind: "CARBON" } });
  const before = await prisma.repairRoutingRule.findMany();
  const leadsBefore = (await repairLeads()).map((l) => l.code);
  for (const l of leadsBefore) await setRepairLead({ actorCode: md.code, employeeCode: l, on: false });
  await setRoutingRule({ actorCode: md.code, assetType: "VFD", mode: "SELF" });
  await setRepairLead({ actorCode: md.code, employeeCode: eng.code, on: true });
  try {
    const c = await createCustomerAtIntake({ actorCode: eng.code, name: `Probe SelfRepair ${stamp} Co., Ltd.` });
    await prisma.customer.update({ where: { id: c.id }, data: { salesId: sales.id, taxId: `0105${stamp}9911`, branchCode: "00000" } });
    const fan = await prisma.part.create({ data: { binLocation: "T-01", sku: `PRB-FAN-${stamp}`, vendorPartNo: `FAN-${stamp}`, name: "Cooling fan 24 V", lastCost: 300 } });
    await recordStockDoc({ actorCode: md.code, direction: "IN", lines: [{ partSku: fan.sku, qty: 3, unitCost: 300 }], supplierRef: "opening" });
    const igbt = await prisma.part.create({ data: { binLocation: "T-01", sku: `PRB-IGBT-${stamp}`, vendorPartNo: `FF-${stamp}`, name: "IGBT module", lastCost: 1500 } }); // nothing on hand
    const a = await onboardAsset({ createdByEmployeeCode: eng.code, type: "VFD", serialNumber: `SR${stamp}-1`, customerId: c.id });
    const b = await onboardAsset({ createdByEmployeeCode: eng.code, type: "VFD", serialNumber: `SR${stamp}-2`, customerId: c.id });
    const ev = await receiveEquipment({ actorCode: eng.code, items: [{ assetCode: a.code, fault: "F30001" }, { assetCode: b.code, fault: "fan alarm" }] });
    const r = (await routeIntake({ erNo: ev.sourceDocNo!, actorCode: eng.code })).routed[0];
    const no = r.orderNo;
    const base = { serviceOrderNo: no, engineerCode: eng.code, conditions: "bench", probableCause: "wear", recommendation: "repair" };
    const ia = await createInspection({ ...base, assetCode: a.code, findings: "IGBT short, fan worn", repairPlan: "replace IGBT ×2 and the fan", needs: [{ kind: "PART", partSku: igbt.sku, description: "IGBT module", qty: 2, unit: "pcs", unitCost: 1500 }, { kind: "PART", partSku: fan.sku, description: "Cooling fan", qty: 1, unit: "pcs", unitCost: 300 }, { kind: "LABOUR", description: "Repair labour", qty: 4, unit: "h", unitCost: 250 }] });
    await createInspection({ ...base, assetCode: b.code, findings: "fan stuck", repairPlan: "replace the fan", needs: [{ kind: "PART", partSku: fan.sku, description: "Cooling fan", qty: 1, unit: "pcs", unitCost: 300 }] });
    const q = await prisma.serviceOrder.findUniqueOrThrow({ where: { no }, include: { lines: { orderBy: { lineNo: "asc" } } } });
    await setQuoteLines({ serviceOrderNo: no, actorCode: sales.code, lines: q.lines.map((l) => ({ assetCode: l.assetCode ?? undefined, description: l.description, descriptionLocal: l.descriptionLocal ?? undefined, qty: 1, unit: "set", unitPrice: Number(l.unitPrice) })) });

    console.log("验收 9：客户确认（自修）→ 生成维修单号，列出库存和缺料；缺料由工程师确认后交采购；物料没齐不能开始维修");
    await confirmCustomerPo({ no, actorCode: sales.code, poLines: [], agreed: true });
    let o = await prisma.serviceOrder.findUniqueOrThrow({ where: { no }, include: { repairJobs: { orderBy: { no: "asc" } }, inquiries: true } });
    assert(o.status === "IN_PROGRESS" && !o.simpleFlow && o.repairJobs.length === 2 && o.repairJobs.every((j) => /^RPTH/.test(j.no) && j.pendingStart && !j.finishedAt && j.engineerId === eng.id), "客户确认后系统给两台设备各开好一张维修单（单号已有、还没开始），工程师是这一单的工程师");
    const ja = o.repairJobs.find((j) => j.assetId === a.id)!;
    assert(ja.confirmedFault === "IGBT short, fan worn" && ja.workPerformed === "replace IGBT ×2 and the fan" && (ja.partsReplaced as unknown[]).length === 2, "维修单带着检测单的内容：故障、方案、要换的部件");
    assert((await noticesFor(eng)).some((n) => n.kind === "repairReady" && n.ref === ja.no) && o.inquiries.length === 0, "工程师的铃铛里有「这一单可以维修了」；系统没有自己发物料询价");
    let m = await materialsOf(no);
    const row = (sku: string, asset: string) => m.rows.find((x) => x.sku === sku && x.assetCode === asset)!;
    assert(m.rows.length === 3 && row(igbt.sku, a.code).state === "SHORT" && row(fan.sku, a.code).state === "IN_STOCK" && row(fan.sku, b.code).state === "IN_STOCK" && !m.ready && m.stage === "CONFIRM", "物料清单：IGBT 缺 2，两台各一个风扇有库存；下一步是工程师确认缺料");
    assert((await fails(() => startRepair({ orderNo: no, assetCode: a.code, actorCode: eng.code }))) === "REPAIR_WAITS_PARTS", "物料没齐，「开始维修」被拦，并说缺什么");
    const work = (code: string, extra: Record<string, unknown> = {}) => createRepairJob({ serviceOrderNo: no, assetCode: code, engineerCode: eng.code, kind: "REPAIR", location: "WORKSHOP", confirmedFault: "IGBT", rootCause: "wear", workPerformed: "replaced", laborHours: 4, tests: [{ key: "noLoad", test: "No-load run", criterion: "runs", result: "runs 30 min", pass: true }], testVideo: "https://example.com/v/final-test", finishedAt: new Date(), ...extra } as never);
    assert((await fails(() => work(a.code))) === "REPAIR_WAITS_PARTS" && (await prisma.repairJob.findUniqueOrThrow({ where: { no: ja.no } })).pendingStart, "物料没齐，维修单也写不了（从哪个入口都一样）");
    if (other) assert((await fails(() => askForParts({ orderNo: no, actorCode: other.code }))) === "NO_PERMISSION", "别的工程师不能替这一单确认缺料");
    const pr = await askForParts({ orderNo: no, actorCode: eng.code });
    const inq = await prisma.purchaseInquiry.findUniqueOrThrow({ where: { no: pr } });
    const lines = inq.lines as { partSku?: string; qty: number }[];
    m = await materialsOf(no);
    assert(/^PRTH/.test(pr) && inq.kind === "PARTS" && lines.length === 1 && lines[0].partSku === igbt.sku && lines[0].qty === 2 && m.stage === "INQUIRY" && m.ref === pr, "工程师确认后生成物料询价单：只有缺的 IGBT × 2，交给采购；页面显示「采购正在询价」");
    assert((await fails(() => askForParts({ orderNo: no, actorCode: eng.code }))) === "PARTS_ALREADY_ASKED", "不会发第二张");

    console.log("验收 10：物料齐后开始维修 → 测试视频 → 维修报告 → 工程师签字 → 自动生成送货单和请款单");
    await recordStockDoc({ actorCode: md.code, direction: "IN", lines: [{ partSku: igbt.sku, qty: 2, unitCost: 1500 }], supplierRef: "arrived" });
    m = await materialsOf(no);
    assert(m.ready && m.rows.every((x) => x.state === "IN_STOCK"), "IGBT 到货入库后，物料齐了");
    const sa = await startRepair({ orderNo: no, assetCode: a.code, actorCode: eng.code });
    assert(!sa.pendingStart && (await fails(() => startRepair({ orderNo: no, assetCode: a.code, actorCode: eng.code }))) === "REPAIR_NOTHING_TO_START", "点了开始维修；不能点两次");
    assert((await fails(() => work(a.code, { testVideo: "" }))) === "REPAIR_NEEDS_VIDEO", "没有最终测试视频不能完成");
    const parts = (rows: [string, number][]) => ({ partsReplaced: rows.map(([partSku, qty]) => ({ partSku, qty })) });
    const done1 = await work(a.code, parts([[igbt.sku, 2], [fan.sku, 1]]));
    o = await prisma.serviceOrder.findUniqueOrThrow({ where: { no }, include: { repairJobs: true, deliveries: true, invoices: true, inquiries: true } });
    assert(done1.no === ja.no && !!done1.finishedAt && o.deliveries.length === 0 && o.invoices.length === 0 && !(done1 as { auto?: { dn: string | null } }).auto?.dn, "第一台签字完成（沿用系统开的单号）；另一台还没修完，先不出送货单和请款单");
    assert((await materialsOf(no)).rows.filter((x) => x.assetCode === a.code).every((x) => x.state === "ISSUED"), "完成时用的部件自动出库，物料清单显示已领料");
    await startRepair({ orderNo: no, assetCode: b.code, actorCode: eng.code });
    const done2 = await work(b.code, parts([[fan.sku, 1]]));
    const auto = (done2 as { auto?: { dn: string | null; iv: string | null; notes: string[] } }).auto!;
    o = await prisma.serviceOrder.findUniqueOrThrow({ where: { no }, include: { repairJobs: true, deliveries: true, invoices: true, inquiries: true } });
    assert(!!auto.dn && !!auto.iv && auto.notes.length === 0 && o.deliveries.length === 1 && o.deliveries[0].status === "ISSUED" && /^DNTH/.test(o.deliveries[0].no), `两台都签字后，系统自动开出送货单 ${auto.dn}`);
    assert(o.invoices.length === 1 && Number(o.invoices[0].amountDue) === Number(o.total) && !!o.invoicedEarlyAt && (await prisma.taxInvoice.count({ where: { serviceOrderId: o.id } })) === 0, `同时开出请款单 ${auto.iv}，金额 = 报价含税合计；税票没有开（留给财务）`);
    const dnLines = o.deliveries[0].lines as { assetCode?: string; delivered?: number }[];
    assert([a.code, b.code].every((code) => dnLines.some((l) => l.assetCode === code && (l.delivered ?? 0) > 0)), "送货单上是这两台设备");
    assert(!(await noticesFor(eng)).some((n) => n.kind === "repairReady" && [ja.no].includes(n.ref)), "铃铛里的提醒消失");
    console.log("SELF-REPAIR PROBE PASSED");
  } finally {
    await prisma.repairRoutingRule.deleteMany({});
    for (const r of before) await prisma.repairRoutingRule.create({ data: { assetType: r.assetType, mode: r.mode, supplierId: r.supplierId, updatedBy: r.updatedBy } });
    for (const l of (await repairLeads()).map((x) => x.code)) await prisma.employee.update({ where: { code: l }, data: { repairLead: false } });
    for (const l of leadsBefore) await prisma.employee.update({ where: { code: l }, data: { repairLead: true } });
  }
}
main().catch((e) => { console.error(e); process.exit(1); }).finally(() => prisma.$disconnect());
