/**
 * 流程简化 第 4 步 (开发说明 §5.0 / §5.3, 验收 13–14): on the QTTH Sales clicks 客户确认接受订单 or 客户不接受.
 * Not accepted → the inspection-fee quotation (the QTTH itself, fee may be 0), the machine back unrepaired on a DNTH,
 * no RPTH; a partner repair: back from the partner on the PRTH, no POTH.
 *   set -a && . ./.env && set +a && BUSINESS_CLOSURE=on npx tsx scripts/dev/probe-customer-decision.ts
 */
import { prisma } from "../../src/lib/db";
import { onboardAsset } from "../../src/server/alm";
import { createCustomerAtIntake } from "../../src/server/crm";
import { createInspection, receiveEquipment, setQuoteLines } from "../../src/server/slm-docs";
import { confirmCustomerPo } from "../../src/server/slm";
import { declineQuote, declineInvoiceLines, declineShapeOf } from "../../src/server/decline";
import { deliveryPlan } from "../../src/server/delivery";
import { buildFields } from "../../src/server/reports";
import { repairLeads, routeIntake, setRepairLead, setRoutingRule } from "../../src/server/intake-route";
import { submitPartnerQuote } from "../../src/server/partner-portal";
import { ACTION_TOOLS } from "../../src/server/ai-actions";

const assert = (ok: unknown, what: string) => { if (!ok) throw new Error(`CUSTOMER-DECISION FAIL: ${what}`); console.log(`  ok  ${what}`); };
const fails = async (f: () => Promise<unknown>) => f().then(() => "ran", (e) => (e as Error).message.split(":")[0]);
const stamp = String(Date.now()).slice(-6);
const shot = (n: string) => [{ name: `${n}.jpg`, url: `/api/uploads/probe-${n}-${stamp}.jpg`, kind: "ER_PHOTO" }];
const needs = [{ kind: "LABOUR" as const, description: "Repair labour", qty: 4, unit: "h", unitCost: 500 }];

async function main() {
  const md = await prisma.employee.findFirstOrThrow({ where: { role: "MD", active: true } });
  const eng = await prisma.employee.findFirstOrThrow({ where: { role: "ENGINEER", active: true, kind: "CARBON" } });
  const sales = await prisma.employee.findFirstOrThrow({ where: { role: "SALES", active: true, kind: "CARBON" } });
  const partner = await prisma.supplier.create({ data: { code: `STHD${stamp}`, name: `Probe Decision ${stamp} Co., Ltd.`, isPartner: true, capabilities: ["MOTOR"], currency: "THB" } as never });
  const login = await prisma.supplierLogin.create({ data: { supplierId: partner.id, name: "Khun Probe", login: `${partner.code}-1`, passwordHash: "x" } });
  const me = { id: login.id, login: login.login, name: login.name, supplierId: partner.id };
  const before = await prisma.repairRoutingRule.findMany();
  const leadsBefore = (await repairLeads()).map((l) => l.code);
  for (const l of leadsBefore) await setRepairLead({ actorCode: md.code, employeeCode: l, on: false });
  await setRoutingRule({ actorCode: md.code, assetType: "MOTOR", mode: "PARTNER", supplierId: partner.id });
  await setRoutingRule({ actorCode: md.code, assetType: "VFD", mode: "SELF" });
  await setRepairLead({ actorCode: md.code, employeeCode: eng.code, on: true });
  try {
    const c = await createCustomerAtIntake({ actorCode: eng.code, name: `Probe Decision ${stamp} Customer Co., Ltd.` });
    await prisma.customer.update({ where: { id: c.id }, data: { salesId: sales.id } });
    const mk = async (type: "VFD" | "MOTOR", n: string) => {
      const a = await onboardAsset({ createdByEmployeeCode: eng.code, type, serialNumber: `CD${stamp}-${n}`, customerId: c.id });
      const ev = await receiveEquipment({ actorCode: eng.code, items: [{ assetCode: a.code, fault: "does not run", attachments: shot(n) }] });
      const r = (await routeIntake({ erNo: ev.sourceDocNo!, actorCode: eng.code })).routed[0];
      return { a, r };
    };
    const send = async (no: string) => { const o = await prisma.serviceOrder.findUniqueOrThrow({ where: { no }, include: { lines: { orderBy: { lineNo: "asc" } } } }); await setQuoteLines({ serviceOrderNo: no, actorCode: sales.code, lines: o.lines.map((l) => ({ assetCode: l.assetCode ?? undefined, description: l.description, descriptionLocal: l.descriptionLocal ?? undefined, qty: 1, unit: "set", unitPrice: Number(l.unitPrice) })) }); };
    const self = async (n: string) => { const x = await mk("VFD", n); await createInspection({ serviceOrderNo: x.r.orderNo, assetCode: x.a.code, engineerCode: eng.code, conditions: "bench", findings: "IGBT short", probableCause: "IGBT", recommendation: "repair", repairPlan: "replace IGBT", needs }); await send(x.r.orderNo); return x; };
    const sub = async (n: string) => { const x = await mk("MOTOR", n); await submitPartnerQuote(me, x.r.prth!, { lines: [{ lineNo: 1, price: 2000 }], leadTimeDays: 7, warrantyDays: 90 }); await send(x.r.orderNo); return x; };

    console.log("客户确认接受订单：一键，不要 PO 号，附件选填");
    const s1 = await self("s1");
    assert((await fails(() => confirmCustomerPo({ no: s1.r.orderNo, actorCode: eng.code, poLines: [], agreed: true }))) === "NO_PERMISSION", "工程师不能点客户确认");
    const ok1 = await confirmCustomerPo({ no: s1.r.orderNo, actorCode: sales.code, poLines: [], agreed: true });
    assert(ok1.status === "IN_PROGRESS" && !ok1.customerRef && Array.isArray(ok1.poLines) && (ok1.poLines as unknown[]).length === 1, "自修：销售点了就开工，没有 PO 号，订单内容取报价");
    const p1 = await sub("p1");
    const ok2 = await confirmCustomerPo({ no: p1.r.orderNo, actorCode: sales.code, poLines: [], attachments: [{ name: "line.png", url: `/api/uploads/probe-line-${stamp}.png`, kind: "PO" }], agreed: true });
    const pos = await prisma.purchaseOrder.findMany({ where: { serviceOrder: { no: p1.r.orderNo } } });
    assert(ok2.status === "IN_PROGRESS" && !ok2.simpleFlow && pos.length === 1 && pos[0].supplierId === partner.id && Number(pos[0].subtotal) === 2000 && pos[0].status !== "SENT", "合作维修：同样一键；系统按合作伙伴报价生成采购单（2000），还没发出，等 MD 批");
    const act = ACTION_TOOLS.find((x) => x.name === "confirm_customer_po");
    assert(act?.tier === "confirm", "硅基员工的钥匙不能替人点客户确认（这个动作要人确认）");

    console.log("验收 13：客户不接受（自修）→ 检测费报价单（可为 0）、原样退回的送货单；不生成维修报告");
    const s2 = await self("s2");
    assert((await fails(() => declineQuote({ no: s2.r.orderNo, actorCode: eng.code, reason: "PRICE", fees: [] }))) === "NO_PERMISSION" && (await fails(() => declineQuote({ no: s2.r.orderNo, actorCode: sales.code, reason: "", fees: [] }))) === "DECLINE_REASON_REQUIRED", "工程师不能点；要选原因");
    await declineQuote({ no: s2.r.orderNo, actorCode: sales.code, reason: "PRICE", fees: [] }); // no reply attached, no fee, no reason for charging nothing
    const d2 = await prisma.serviceOrder.findUniqueOrThrow({ where: { no: s2.r.orderNo }, include: { decline: true, repairJobs: true, lines: true } });
    const shape2 = await declineShapeOf(s2.r.orderNo);
    assert(d2.status === "DECLINED" && !!d2.lockedAt && d2.repairJobs.length === 0 && d2.lines.length === 1 && shape2 && !shape2.feeDue && shape2.returnNeeded, "只选原因就能提交：单子锁定，没有维修报告，原报价行留着；检测费 0 → 不用开票；设备要开送货单退回");
    const f2 = (await buildFields(s2.r.orderNo, "04")).values as Record<string, unknown>;
    assert(Array.isArray(f2.L_DESC) && (f2.L_DESC as string[]).length === 1 && /Inspection & diagnosis fee/.test((f2.L_DESC as string[])[0]) && (f2.L_AMOUNT as string[])[0] === "0.00" && f2.TOTAL === "0.00", "这张 QTTH 打印出来是检测费报价单：一台一行检测费，金额 0.00");
    const plan2 = await deliveryPlan(s2.r.orderNo);
    assert(plan2.lines.length === 1 && JSON.stringify(plan2.lines).includes(s2.a.code), "送货单的内容是这台设备，原样退回");
    assert((await prisma.asset.findUniqueOrThrow({ where: { id: s2.a.id } })).status === s2.a.status, "默认「待客户取回」：设备状态先不变");
    const s3 = await self("s3");
    await declineQuote({ no: s3.r.orderNo, actorCode: sales.code, reason: "LEAD_TIME", fees: [{ assetCode: s3.a.code, amount: 1500 }], afterReturn: "IN_SERVICE" });
    const f3 = (await buildFields(s3.r.orderNo, "04")).values as Record<string, unknown>;
    assert((f3.L_AMOUNT as string[])[0] === "1,500.00" && f3.TOTAL === "1,605.00" && (await declineInvoiceLines(s3.r.orderNo)).length === 1 && (await declineShapeOf(s3.r.orderNo))!.feeDue, "检测费 1500：报价单上 1,500.00、含税 1,605.00；大于 0 才有开票这一项");
    assert((await prisma.asset.findUniqueOrThrow({ where: { id: s3.a.id } })).status === "IN_SERVICE", "销售选「在役」：设备状态回到在役");

    console.log("验收 14：客户不接受（合作维修）→ 不产生采购单，设备从合作伙伴处未修退回，再开送货单");
    const p2 = await sub("p2");
    await declineQuote({ no: p2.r.orderNo, actorCode: sales.code, reason: "SELF", fees: [] });
    const d4 = await prisma.serviceOrder.findUniqueOrThrow({ where: { no: p2.r.orderNo }, include: { purchaseOrders: true, inquiries: true } });
    assert(d4.status === "DECLINED" && d4.purchaseOrders.length === 0 && d4.inquiries.every((q) => q.status === "CANCELLED"), "没有采购单；询价单作废，合作伙伴不收拆检费");
    assert((await fails(() => confirmCustomerPo({ no: p2.r.orderNo, actorCode: sales.code, poLines: [], agreed: true }))) !== "ran", "不接受之后不能再点确认（要先撤销）");
    assert((await deliveryPlan(p2.r.orderNo)).lines.length === 1, "设备照常开送货单原样退回客户");
    console.log("CUSTOMER-DECISION PROBE PASSED");
  } finally {
    await prisma.repairRoutingRule.deleteMany({});
    for (const r of before) await prisma.repairRoutingRule.create({ data: { assetType: r.assetType, mode: r.mode, supplierId: r.supplierId, updatedBy: r.updatedBy } });
    for (const l of (await repairLeads()).map((x) => x.code)) await prisma.employee.update({ where: { code: l }, data: { repairLead: false } });
    for (const l of leadsBefore) await prisma.employee.update({ where: { code: l }, data: { repairLead: true } });
  }
}
main().catch((e) => { console.error(e); process.exit(1); }).finally(() => prisma.$disconnect());
