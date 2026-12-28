/**
 * 送货面单 (rule 124): the label of a DNTH is read from the note and its order, the three things a person adds are kept
 * and audited, nothing of the price is on it. Invented data only. Run: BUSINESS_CLOSURE=on npx tsx scripts/dev/probe-delivery-label.ts
 */
import { prisma } from "../../src/lib/db";
import { createEmployee } from "../../src/server/opd";
import { onboardAsset } from "../../src/server/alm";
import { createCustomerAtIntake } from "../../src/server/crm";
import { createInspection, createRepairJob, receiveEquipment, setQuoteLines } from "../../src/server/slm-docs";
import { confirmCustomerPo } from "../../src/server/slm";
import { recordStockDoc } from "../../src/server/scm";
import { startRepair } from "../../src/server/repair-start";
import { routeIntake, setRepairLead, setRoutingRule } from "../../src/server/intake-route";
import { deliveryLabel, setLabelRefs } from "../../src/server/delivery-label";
import { labelHtml } from "../../src/lib/delivery-label";

const stamp = String(Date.now()).slice(-6);
let n = 0;
const assert = (c: unknown, what: string) => { if (!c) throw new Error(`FAILED: ${what}`); n += 1; console.log(`ok ${n} ${what}`); };
const fails = async (f: () => Promise<unknown>) => { try { await f(); return ""; } catch (e) { return (e as Error).message.split(":")[0]; } };

async function main() {
  const md = await prisma.employee.findFirstOrThrow({ where: { role: "MD", active: true } });
  const mk = (role: "SALES" | "ENGINEER") => createEmployee({ actorCode: md.code, entityCode: "DCiT", name: `Label ${role} ${stamp}`, role, email: `label-${role.toLowerCase()}-${stamp}@probe.test`, locale: "en", password: `Probe-${stamp}-x9` });
  const sales = await mk("SALES"), eng = await mk("ENGINEER");
  const before = await prisma.repairRoutingRule.findUnique({ where: { assetType: "VFD" } }).catch(() => null);
  const leadsBefore = await prisma.employee.findMany({ where: { repairLead: true }, select: { code: true } });
  await setRoutingRule({ actorCode: md.code, assetType: "VFD", mode: "SELF" });
  await setRepairLead({ actorCode: md.code, employeeCode: eng.code, on: true });
  try {
    const fan = await prisma.part.create({ data: { binLocation: "Z-09-1", sku: `LBL-FAN-${stamp}`, vendorPartNo: `LBL-FAN-${stamp}`, name: "Probe fan", lastCost: 300 } });
    await recordStockDoc({ actorCode: md.code, direction: "IN", lines: [{ partSku: fan.sku, qty: 3, unitCost: 300 }], supplierRef: "probe" });
    const c = await createCustomerAtIntake({ actorCode: eng.code, name: `Label Probe <Co> & Sons ${stamp}` });
    await prisma.customer.update({ where: { id: c.id }, data: { salesId: sales.id, addressEn: "1 Probe Road, Rayong" } });
    const a = await onboardAsset({ createdByEmployeeCode: eng.code, type: "VFD", serialNumber: `LBL-SN-${stamp}`, customerId: c.id });
    const ev = await receiveEquipment({ actorCode: eng.code, items: [{ assetCode: a.code, fault: "fan alarm" }] });
    const no = (await routeIntake({ erNo: ev.sourceDocNo!, actorCode: eng.code })).routed[0].orderNo;
    await createInspection({ serviceOrderNo: no, engineerCode: eng.code, conditions: "bench", probableCause: "wear", recommendation: "repair", assetCode: a.code, findings: "fan stuck", repairPlan: "replace the fan", needs: [{ kind: "PART" as const, partSku: fan.sku, description: "Probe fan", qty: 1, unit: "pcs", unitCost: 300 }] });
    const q = await prisma.serviceOrder.findUniqueOrThrow({ where: { no }, include: { lines: { orderBy: { lineNo: "asc" } } } });
    await setQuoteLines({ serviceOrderNo: no, actorCode: sales.code, lines: q.lines.map((l) => ({ assetCode: l.assetCode ?? undefined, description: l.description, qty: 1, unit: "set", unitPrice: 4321 })) });
    await prisma.serviceOrder.update({ where: { no }, data: { customerRef: `PO-PROBE-${stamp}` } });
    await confirmCustomerPo({ no, actorCode: sales.code, poLines: [], agreed: true });
    await startRepair({ orderNo: no, assetCode: a.code, actorCode: eng.code });
    await createRepairJob({ serviceOrderNo: no, assetCode: a.code, engineerCode: eng.code, kind: "REPAIR", location: "WORKSHOP", confirmedFault: "fan", rootCause: "wear", workPerformed: "replaced", laborHours: 2, tests: [{ key: "noLoad", test: "No-load run", criterion: "runs", result: "runs 30 min", pass: true }], testVideo: "https://example.com/v/final-test", finishedAt: new Date(), partsReplaced: [{ partSku: fan.sku, qty: 1 }] } as never);
    const o = await prisma.serviceOrder.findUniqueOrThrow({ where: { no }, include: { deliveries: true } });
    const dn = o.deliveries[0];
    assert(dn && dn.status === "ISSUED", "修完之后系统开出送货单，面单从这张单来");

    let d = (await deliveryLabel(dn.no))!;
    assert(d.dnNo === dn.no && d.orderNo === no && d.customer.includes("Label Probe") && d.customerPo === `PO-PROBE-${stamp}` && d.packages === 1 && !d.customerRfq && !d.customerGr, "面单带出送货单号、业务单号、客户名、客户订单号；没填的号是空的；默认 1 件");
    assert(d.lines.length === 1 && d.lines[0].assetCode === a.code && d.lines[0].serial === `LBL-SN-${stamp}` && d.lines[0].qty === 1, "货物一行：设备号、序列号、数量");
    assert(d.address === "1 Probe Road, Rayong" && !!d.sender.name && d.qr.startsWith("data:image/png") && d.logo.startsWith("data:image/png"), "收货地址、寄件公司、二维码和标识都在");

    const saved = await setLabelRefs({ no: dn.no, actorCode: sales.code, packages: "3", customerRfqNo: `  RFQ-PROBE-${stamp} `, customerGrNo: `GR-PROBE-${stamp}` });
    d = (await deliveryLabel(dn.no))!;
    assert(saved.packages === 3 && d.packages === 3 && d.customerRfq === `RFQ-PROBE-${stamp}` && d.customerGr === `GR-PROBE-${stamp}`, "件数、客户询价号、客户入库单号保存后带到面单上（两头空格去掉）");
    const kept = await prisma.serviceOrder.findUniqueOrThrow({ where: { no } }), keptDn = await prisma.deliveryNote.findUniqueOrThrow({ where: { no: dn.no } });
    assert(kept.customerRfqNo === `RFQ-PROBE-${stamp}` && keptDn.customerGrNo === `GR-PROBE-${stamp}` && keptDn.packages === 3, "客户询价号记在业务单上，入库单号和件数记在送货单上");
    const rows = await prisma.auditLog.findMany({ where: { action: "DELIVERY_LABEL_SET", target: dn.no } });
    assert(rows.length === 1 && rows[0].actorId === sales.id, "修改留痕，记在操作人名下");
    await setLabelRefs({ no: dn.no, actorCode: sales.code, packages: 3, customerRfqNo: `RFQ-PROBE-${stamp}`, customerGrNo: `GR-PROBE-${stamp}` });
    assert((await prisma.auditLog.count({ where: { action: "DELIVERY_LABEL_SET", target: dn.no } })) === 1, "没有改动就不写第二条");
    await setLabelRefs({ no: dn.no, actorCode: sales.code, packages: 2 });
    d = (await deliveryLabel(dn.no))!;
    assert(d.packages === 2 && d.customerRfq === `RFQ-PROBE-${stamp}` && d.customerGr === `GR-PROBE-${stamp}`, "只改件数时，两个编号保持不变");
    assert((await deliveryLabel(dn.no, "5"))!.packages === 5 && (await deliveryLabel(dn.no, "0"))!.packages === 1 && (await deliveryLabel(dn.no, "999"))!.packages === 50, "打印时可以临时指定件数，限制在 1 到 50");

    const html = labelHtml(d, { back: "Back", print: "Print", hint: "A5" });
    assert((html.match(/<section class="lab">/g) ?? []).length === 2 && html.includes("1 / 2") && html.includes("2 / 2"), "两件出两张，标 1/2、2/2");
    assert(!html.includes("4321") && !html.includes("4,321") && !/THB|฿/.test(html), "面单上没有价格");
    assert(html.includes("Label Probe &lt;Co&gt; &amp; Sons") && !html.includes("<Co>"), "客户名里的特殊字符按文字印出，不当成网页代码");
    assert((await fails(() => setLabelRefs({ no: "DNTH00000000", actorCode: sales.code, packages: 1 }))) === "DELIVERY_NOT_FOUND" && (await deliveryLabel("DNTH00000000")) === null, "不存在的送货单：不写、不出面单");
    console.log(`DELIVERY LABEL OK (${n} checks)`);
  } finally {
    if (before) await setRoutingRule({ actorCode: md.code, assetType: "VFD", mode: before.mode as "SELF" | "PARTNER", partnerCode: undefined }).catch(() => {});
    await prisma.employee.updateMany({ where: { repairLead: true, code: { notIn: leadsBefore.map((x) => x.code) } }, data: { repairLead: false } });
  }
}
main().catch((e) => { console.error(e); process.exit(1); }).finally(() => prisma.$disconnect());
