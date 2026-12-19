/**
 * 流程简化 第 2 步 (开发说明 §2.1 / §2.3, 验收 1–4): a receiving note routes its machines by the MD's table and writes the
 * next papers — 自修 → order + INTH (draft) for the 维修主管; 合作维修 → order + PRTH for the partner (in its portal), or
 * waiting for purchasing when no partner is known. Customers and machines are opened on the way.
 *   set -a && . ./.env && set +a && BUSINESS_CLOSURE=on npx tsx scripts/dev/probe-intake-route.ts
 */
import { prisma } from "../../src/lib/db";
import { onboardAsset } from "../../src/server/alm";
import { assetBySerial } from "../../src/server/asset-first";
import { createCustomerAtIntake } from "../../src/server/crm";
import { receiveEquipment } from "../../src/server/slm-docs";
import { saveErRefs } from "../../src/server/er-refs";
import { checkChoices, choosePartner, proposeRoutes, repairLeads, routeIntake, routingTable, setRepairLead, setRoutingRule } from "../../src/server/intake-route";
import { partnerInquiries } from "../../src/server/partner-portal";

const assert = (ok: unknown, what: string) => { if (!ok) throw new Error(`INTAKE-ROUTE FAIL: ${what}`); console.log(`  ok  ${what}`); };
const fails = async (f: () => Promise<unknown>) => f().then(() => "ran", (e) => (e as Error).message.split(":")[0]);
const stamp = String(Date.now()).slice(-6);
const shot = (n: string) => [{ name: `${n}.jpg`, url: `/api/uploads/probe-${n}-${stamp}.jpg`, kind: "ER_PHOTO" }];

async function main() {
  const md = await prisma.employee.findFirstOrThrow({ where: { role: "MD", active: true } });
  const eng = await prisma.employee.findFirstOrThrow({ where: { role: "ENGINEER", active: true, kind: "CARBON" } });
  const partner = await prisma.supplier.findFirst({ where: { isPartner: true, active: true, capabilities: { has: "MOTOR" } } }) ?? await prisma.supplier.create({ data: { name: `Probe Rewind ${stamp} Co., Ltd.`, isPartner: true, capabilities: ["MOTOR"], countryCode: "TH" } });
  // the table and the lead as this probe needs them; put back at the end
  const before = await prisma.repairRoutingRule.findMany();
  const leadsBefore = (await repairLeads()).map((l) => l.code);
  for (const l of leadsBefore) await setRepairLead({ actorCode: md.code, employeeCode: l, on: false });
  await setRoutingRule({ actorCode: md.code, assetType: "MOTOR", mode: "PARTNER", supplierId: partner.id });
  await setRoutingRule({ actorCode: md.code, assetType: "VFD", mode: "SELF" });
  await setRepairLead({ actorCode: md.code, employeeCode: eng.code, on: true });
  try {
    console.log("表和权限");
    const t = await routingTable();
    assert(t.MOTOR.mode === "PARTNER" && t.MOTOR.partnerId === partner.id && t.VFD.mode === "SELF" && t.PLC.mode === "SELF" && !t.PLC.own, "电机走合作维修并带默认合作伙伴；其余自修；没设过的类别用系统默认");
    assert((await fails(() => setRoutingRule({ actorCode: eng.code, assetType: "PLC", mode: "PARTNER" }))) === "NO_PERMISSION" && (await fails(() => setRepairLead({ actorCode: eng.code, employeeCode: eng.code, on: true }))) === "NO_PERMISSION", "只有 MD 能改这张表和维修主管");

    console.log("验收 1：新客户、新设备，保存接收单后自动生成检测单（自修）");
    const c = await createCustomerAtIntake({ actorCode: eng.code, name: `Probe Intake ${stamp} Co., Ltd.` });
    assert(!c.existed && /^CTH/.test(c.code) && (await createCustomerAtIntake({ actorCode: eng.code, name: `probe intake ${stamp} co., ltd.` })).id === c.id, "工程师当场建客户，只要公司名；同名不建第二个");
    const vfd = await onboardAsset({ createdByEmployeeCode: eng.code, type: "VFD", serialNumber: `RT ${stamp} a`, customerId: c.id });
    console.log("验收 2：按序列号匹配，大小写和空格不同也能匹配");
    assert((await assetBySerial(prisma, `rt${stamp}A`))?.code === vfd.code && (await fails(() => onboardAsset({ createdByEmployeeCode: eng.code, type: "VFD", serialNumber: `rt${stamp}A`, customerId: c.id }))) === "ASSET_SERIAL_EXISTS", "同一序列号换大小写、空格还是同一台，不会建第二个档案");
    const motor = await onboardAsset({ createdByEmployeeCode: eng.code, type: "MOTOR", serialNumber: `MT${stamp}-1`, customerId: c.id });
    const prop = await proposeRoutes([{ code: vfd.code, type: "VFD" }, { code: motor.code, type: "MOTOR" }]);
    assert(prop[0].mode === "SELF" && prop[1].mode === "PARTNER" && prop[1].partnerName === partner.name, "接收单保存前，每台显示系统判断：变频器自修，电机合作维修（合作伙伴）");
    assert((await fails(() => checkChoices([{ code: motor.code, type: "MOTOR", photos: 0 }], {}))) === "ROUTE_PARTNER_NEEDS_PHOTO", "合作维修的设备，接收单上没有照片不能保存");
    assert((await fails(() => checkChoices([{ code: vfd.code, type: "VFD", photos: 0 }], { [vfd.code]: { mode: "PARTNER", partnerId: partner.id } }))) === "ROUTE_NEEDS_REASON" && (await fails(() => checkChoices([{ code: vfd.code, type: "VFD", photos: 1 }], { [vfd.code]: { mode: "PARTNER", partnerId: partner.id, reason: "OTHER" } }))) === "ROUTE_NEEDS_NOTE", "改掉系统判断要选原因；选「其他」要写备注");

    const ev = await receiveEquipment({ actorCode: eng.code, sender: "Probe Sender", items: [{ assetCode: vfd.code, fault: "报 F30001" }, { assetCode: motor.code, fault: "轴承异响", attachments: shot("motor") }] });
    const er = ev.sourceDocNo!;
    await saveErRefs({ docNo: er, actorId: eng.id, actorName: eng.name, customerRequestNo: `SQ-${stamp}`, customerInquiryNo: `XJ-${stamp}`, partNos: { [motor.code]: `ZC-MT-${stamp}` } });
    const { routed } = await routeIntake({ erNo: er, actorCode: eng.code });
    const self = routed.find((r) => r.mode === "REPAIR")!, sub = routed.find((r) => r.mode === "PARTNER_REPAIR")!;
    const so = await prisma.serviceOrder.findUniqueOrThrow({ where: { no: self.orderNo }, include: { assets: { include: { asset: true } }, assignee: true, inspections: true } });
    assert(routed.length === 2 && so.mode === "REPAIR" && !!so.modeSetAt && so.assets.length === 1 && so.assets[0].asset.code === vfd.code && so.reportedSymptom === "报 F30001", "自修的那台：系统开了维修单，带着客户说的故障");
    assert(self.inth.length === 1 && so.inspections.length === 1 && so.inspections[0].draft && so.inspections[0].no === self.inth[0] && /^INTH/.test(self.inth[0]) && so.assignee?.code === eng.code && so.inspections[0].symptoms === "报 F30001", "检测单立即有单号（草稿），交给维修主管；维修单派给了他");

    console.log("验收 3：电机类保存后自动生成合作维修询价单，出现在默认合作伙伴的门户里");
    const po = await prisma.serviceOrder.findUniqueOrThrow({ where: { no: sub.orderNo }, include: { assets: true } });
    const pr = await prisma.purchaseInquiry.findUniqueOrThrow({ where: { no: sub.prth! } });
    assert(po.mode === "PARTNER_REPAIR" && po.assets.length === 1 && pr.kind === "SUBCONTRACT" && pr.supplierId === partner.id && sub.partner === partner.name && !sub.waitingPartner, "电机：系统开了合作维修单和给默认合作伙伴的询价单");
    const seen = await partnerInquiries({ supplierId: partner.id } as never);
    const mine = JSON.stringify(seen.filter((q) => q.no === pr.no));
    assert(seen.some((q) => q.no === pr.no) && ![c.name, `SQ-${stamp}`, `XJ-${stamp}`, `ZC-MT-${stamp}`, "Probe Sender"].some((x) => mine.includes(x)), "合作伙伴门户里看得到这张询价单；看不到客户名称、申请单号、询价单号、料号、送修人");
    const after = await prisma.assetEvent.findMany({ where: { sourceDocNo: er, type: "RECEIVED_WORKSHOP" } });
    assert(after.every((e) => e.serviceOrderId) && after.every((e) => ["SELF", "PARTNER"].includes(String((e.payload as { routing?: string }).routing))), "完成标志：这张接收单的每台设备都有了检测单或询价单，各自的去向记在进厂记录上");
    assert((await routeIntake({ erNo: er, actorCode: eng.code })).routed.length === 0, "再走一次不会重复开单");

    console.log("验收 4：没有默认合作伙伴 → 询价单待选合作伙伴，在采购的待办里");
    await setRoutingRule({ actorCode: md.code, assetType: "MOTOR", mode: "PARTNER", supplierId: null });
    const m2 = await onboardAsset({ createdByEmployeeCode: eng.code, type: "MOTOR", serialNumber: `MT${stamp}-2`, customerId: c.id });
    const ev2 = await receiveEquipment({ actorCode: eng.code, items: [{ assetCode: m2.code, attachments: shot("motor2") }] });
    const r2 = (await routeIntake({ erNo: ev2.sourceDocNo!, actorCode: eng.code })).routed[0];
    const pr2 = await prisma.purchaseInquiry.findUniqueOrThrow({ where: { no: r2.prth! }, include: { quotes: true } });
    assert(r2.waitingPartner && !pr2.supplierId && pr2.status === "OPEN" && pr2.quotes.length === 0 && !(await partnerInquiries({ supplierId: partner.id } as never)).some((q) => q.no === pr2.no), "询价单先生成、没有合作伙伴：门户里看不到，排在采购「没有报价的询价单」里");
    assert((await fails(() => choosePartner({ prNo: pr2.no, actorCode: eng.code, supplierId: partner.id }))) === "NO_PERMISSION", "工程师不能选合作伙伴");
    await choosePartner({ prNo: pr2.no, actorCode: md.code, supplierId: partner.id });
    assert((await partnerInquiries({ supplierId: partner.id } as never)).some((q) => q.no === pr2.no) && (await fails(() => choosePartner({ prNo: pr2.no, actorCode: md.code, supplierId: partner.id }))) === "PARTNER_ALREADY_SET", "选定后出现在该合作伙伴的门户里；不能选两次");

    console.log("收货人改去向");
    const v2 = await onboardAsset({ createdByEmployeeCode: eng.code, type: "VFD", serialNumber: `RT${stamp}-B`, customerId: c.id });
    const ev3 = await receiveEquipment({ actorCode: eng.code, items: [{ assetCode: v2.code, attachments: shot("vfd2") }] });
    const r3 = (await routeIntake({ erNo: ev3.sourceDocNo!, actorCode: eng.code, choices: { [v2.code]: { mode: "PARTNER", partnerId: partner.id, reason: "WE_CANNOT" } } })).routed[0];
    const pay = (await prisma.assetEvent.findFirstOrThrow({ where: { sourceDocNo: ev3.sourceDocNo!, assetId: v2.id } })).payload as Record<string, unknown>;
    assert(r3.mode === "PARTNER_REPAIR" && !!r3.prth && pay.routing === "PARTNER" && pay.routingDefault === "SELF" && pay.routingOverrideReason === "WE_CANNOT" && pay.routingBy === eng.code, "变频器改成合作维修：按改的走，原因、系统原来的判断、谁改的都记下来");

    console.log("一台没照片的电机不拖住别的设备");
    const m9 = await onboardAsset({ createdByEmployeeCode: eng.code, type: "MOTOR", serialNumber: `MT${stamp}-9`, customerId: c.id }), v9 = await onboardAsset({ createdByEmployeeCode: eng.code, type: "VFD", serialNumber: `RT${stamp}-9`, customerId: c.id });
    const ev9 = await receiveEquipment({ actorCode: eng.code, items: [{ assetCode: m9.code }, { assetCode: v9.code }] });
    const r9 = await routeIntake({ erNo: ev9.sourceDocNo!, actorCode: eng.code });
    assert(r9.routed.length === 1 && r9.routed[0].assets[0] === v9.code && r9.held.length === 1 && r9.held[0].code === m9.code && r9.held[0].why === "ROUTE_PARTNER_NEEDS_PHOTO" && !(await prisma.assetEvent.findFirstOrThrow({ where: { sourceDocNo: ev9.sourceDocNo!, assetId: m9.id } })).serviceOrderId, "（芒果或旧接收单）要送合作维修却没照片的那台留在原地等补照片，其余照常往下走");
    console.log("没有维修主管");
    await setRepairLead({ actorCode: md.code, employeeCode: eng.code, on: false });
    const v3 = await onboardAsset({ createdByEmployeeCode: eng.code, type: "PLC", serialNumber: `PL${stamp}-C`, customerId: c.id });
    const ev4 = await receiveEquipment({ actorCode: eng.code, items: [{ assetCode: v3.code }] });
    const r4 = (await routeIntake({ erNo: ev4.sourceDocNo!, actorCode: eng.code })).routed[0];
    assert(r4.mode === "REPAIR" && r4.inth.length === 0 && r4.lead === null && !(await prisma.serviceOrder.findUniqueOrThrow({ where: { no: r4.orderNo } })).assigneeId, "没设维修主管：只开维修单、不派人、不生成检测单（卡片和页面会提示 MD 去设）");
    console.log("INTAKE-ROUTE PROBE PASSED");
  } finally {
    await prisma.repairRoutingRule.deleteMany({});
    for (const r of before) await prisma.repairRoutingRule.create({ data: { assetType: r.assetType, mode: r.mode, supplierId: r.supplierId, updatedBy: r.updatedBy } });
    for (const l of (await repairLeads()).map((x) => x.code)) await prisma.employee.update({ where: { code: l }, data: { repairLead: false } });
    for (const l of leadsBefore) await prisma.employee.update({ where: { code: l }, data: { repairLead: true } });
  }
}
main().catch((e) => { console.error(e); process.exit(1); }).finally(() => prisma.$disconnect());
