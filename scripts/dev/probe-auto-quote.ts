/**
 * 流程简化 第 3 步 (开发说明 §3 / §4, 验收 6–8): the quote writes itself — from our INTH's 预估成本 (floor 50 %), from the
 * partner's portal quote (floor 33 %) — and waits for Sales; no parts inquiry before the customer agrees.
 *   set -a && . ./.env && set +a && BUSINESS_CLOSURE=on npx tsx scripts/dev/probe-auto-quote.ts
 */
import { prisma } from "../../src/lib/db";
import { onboardAsset } from "../../src/server/alm";
import { createCustomerAtIntake } from "../../src/server/crm";
import { amendInspection } from "../../src/server/amend";
import { createInspection, receiveEquipment, setQuoteLines } from "../../src/server/slm-docs";
import { quoteFromInspections } from "../../src/server/auto-quote";
import { repairLeads, routeIntake, setRepairLead, setRoutingRule } from "../../src/server/intake-route";
import { ackHandover, partnerInquiry, partnerQuotesWaiting, submitPartnerQuote } from "../../src/server/partner-portal";
import { noticesFor } from "../../src/server/notify";

const assert = (ok: unknown, what: string) => { if (!ok) throw new Error(`AUTO-QUOTE FAIL: ${what}`); console.log(`  ok  ${what}`); };
const fails = async (f: () => Promise<unknown>) => f().then(() => "ran", (e) => (e as Error).message.split(":")[0]);
const stamp = String(Date.now()).slice(-6);
const shot = (n: string) => [{ name: `${n}.jpg`, url: `/api/uploads/probe-${n}-${stamp}.jpg`, kind: "ER_PHOTO" }];

async function main() {
  const md = await prisma.employee.findFirstOrThrow({ where: { role: "MD", active: true } });
  const eng = await prisma.employee.findFirstOrThrow({ where: { role: "ENGINEER", active: true, kind: "CARBON" } });
  const sales = await prisma.employee.findFirstOrThrow({ where: { role: "SALES", active: true, kind: "CARBON" } });
  const partner = await prisma.supplier.create({ data: { code: `STHP${stamp}`, name: `Probe Rewind ${stamp} Co., Ltd.`, isPartner: true, capabilities: ["MOTOR"], currency: "THB" } as never });
  const login = await prisma.supplierLogin.create({ data: { supplierId: partner.id, name: "Khun Probe", login: `${partner.code}-1`, passwordHash: "x" } });
  const me = { id: login.id, login: login.login, name: login.name, supplierId: partner.id };
  const before = await prisma.repairRoutingRule.findMany();
  const leadsBefore = (await repairLeads()).map((l) => l.code);
  for (const l of leadsBefore) await setRepairLead({ actorCode: md.code, employeeCode: l, on: false });
  await setRoutingRule({ actorCode: md.code, assetType: "MOTOR", mode: "PARTNER", supplierId: partner.id });
  await setRoutingRule({ actorCode: md.code, assetType: "VFD", mode: "SELF" });
  await setRepairLead({ actorCode: md.code, employeeCode: eng.code, on: true });
  try {
    const c = await createCustomerAtIntake({ actorCode: eng.code, name: `Probe AutoQuote ${stamp} Co., Ltd.` });
    await prisma.customer.update({ where: { id: c.id }, data: { salesId: sales.id } });
    const v1 = await onboardAsset({ createdByEmployeeCode: eng.code, type: "VFD", serialNumber: `AQ${stamp}-1`, customerId: c.id });
    const v2 = await onboardAsset({ createdByEmployeeCode: eng.code, type: "VFD", serialNumber: `AQ${stamp}-2`, customerId: c.id });
    const m1 = await onboardAsset({ createdByEmployeeCode: eng.code, type: "MOTOR", serialNumber: `AQM${stamp}-1`, customerId: c.id });
    const m2 = await onboardAsset({ createdByEmployeeCode: eng.code, type: "MOTOR", serialNumber: `AQM${stamp}-2`, customerId: c.id });
    const ev = await receiveEquipment({ actorCode: eng.code, items: [{ assetCode: v1.code, fault: "F30001" }, { assetCode: v2.code, fault: "no display" }, { assetCode: m1.code, fault: "noise", attachments: shot("m1") }, { assetCode: m2.code, fault: "burnt", attachments: shot("m2") }] });
    const { routed } = await routeIntake({ erNo: ev.sourceDocNo!, actorCode: eng.code });
    const self = routed.find((r) => r.mode === "REPAIR")!, sub = routed.find((r) => r.mode === "PARTNER_REPAIR")!;

    console.log("验收 6：维修主管提交检测单（含预估成本、方案）→ 自动生成报价，50% 毛利，销售收到提醒，不再自动生成物料询价");
    const base = { serviceOrderNo: self.orderNo, engineerCode: eng.code, conditions: "bench", findings: "IGBT short", probableCause: "IGBT", recommendation: "repair" };
    const needs = [{ kind: "PART" as const, description: "IGBT module", qty: 2, unit: "pcs", unitCost: 1500 }, { kind: "LABOUR" as const, description: "Repair labour", qty: 4, unit: "h", unitCost: 250 }];
    assert((await fails(() => createInspection({ ...base, assetCode: v1.code, needs }))) === "INTH_PLAN_REQUIRED", "没写预计维修方案不能提交");
    assert((await fails(() => createInspection({ ...base, assetCode: v1.code, repairPlan: "replace IGBT" }))) === "INTH_COST_REQUIRED", "没有物料 / 人工行不能提交");
    assert((await fails(() => createInspection({ ...base, assetCode: v1.code, repairPlan: "replace IGBT", needs: [{ kind: "PART", description: "IGBT module", qty: 2, unit: "pcs" }, needs[1]] }))) === "INTH_COST_ROWS", "有一行没有预估成本不能提交，并指出是哪一行");
    const draftSaved = await createInspection({ ...base, assetCode: v1.code, draft: true });
    assert(draftSaved.draft && draftSaved.no === self.inth.find((n) => n === draftSaved.no), "存草稿不要求这两项，沿用系统开好的单号");
    const i1 = await createInspection({ ...base, assetCode: v1.code, repairPlan: "replace IGBT, test under load", needs });
    assert(Number(i1.estimatedCost) === 4000 && i1.repairPlan === "replace IGBT, test under load", "预估成本 = 2×1500 + 4×250 = 4000，方案记在检测单上");
    const q1 = i1.drafted;
    let o = await prisma.serviceOrder.findUniqueOrThrow({ where: { no: self.orderNo }, include: { lines: true, inquiries: true } });
    assert(q1?.lines === 1 && o.lines.length === 1 && o.lines[0].assetCode === v1.code && Number(o.lines[0].unitCost) === 4000 && Number(o.lines[0].unitPrice) === 8000 && Number(o.marginPct) === 0.5 && o.marginApproval !== "PENDING", "报价自动起草：一台一行，成本 4000，售价 8000（50% 毛利），不需要 MD 批");
    assert(o.quoteSource === "INTH" && o.status === "DIAGNOSING" && !o.quoteSentAt && o.salesId === sales.id, "状态是待销售核验：业务单没往前走、没发客户；派给了客户档案上的销售");
    assert(o.inquiries.length === 0, "不再因为缺料自动生成物料询价单");
    const bell = await noticesFor(sales);
    assert(bell.some((n) => n.kind === "quoteReady" && n.ref === self.orderNo), "销售的铃铛里有「报价已准备好」");
    const i2 = await createInspection({ ...base, assetCode: v2.code, repairPlan: "replace display board", needs: [{ kind: "PART", description: "Display board", qty: 1, unit: "pcs", unitCost: 999.5 }] });
    o = await prisma.serviceOrder.findUniqueOrThrow({ where: { no: self.orderNo }, include: { lines: { orderBy: { lineNo: "asc" } }, inquiries: true } });
    assert(o.lines.length === 2 && Number(o.lines[1].unitCost) === 999.5 && Number(o.lines[1].unitPrice) === 1999 && Number(o.lines[0].unitPrice) === 8000, "第二台检测单提交后报价多一行；售价向上取整到整数（999.5 → 1999）");
    await amendInspection({ no: i1.no, actorCode: eng.code, conditions: "bench", findings: "IGBT short, driver board too", probableCause: "IGBT", recommendation: "repair", repairPlan: "replace IGBT and driver board", needs: [...needs, { kind: "PART", description: "Driver board", qty: 1, unit: "pcs", unitCost: 1000 }] });
    o = await prisma.serviceOrder.findUniqueOrThrow({ where: { no: self.orderNo }, include: { lines: { orderBy: { lineNo: "asc" } }, inquiries: true } });
    assert(Number(o.lines[0].unitCost) === 5000 && Number(o.lines[0].unitPrice) === 10000, "检测单更正后（多一块驱动板），还没发出的报价跟着重算");

    console.log("验收 8：毛利低于门槛的报价要 MD 批");
    const low = await setQuoteLines({ serviceOrderNo: self.orderNo, actorCode: sales.code, lines: o.lines.map((l, i) => ({ assetCode: l.assetCode ?? undefined, description: l.description, qty: 1, unit: "set", unitPrice: i === 0 ? 7000 : Number(l.unitPrice) })) });
    o = await prisma.serviceOrder.findUniqueOrThrow({ where: { no: self.orderNo }, include: { lines: { orderBy: { lineNo: "asc" } }, inquiries: true } });
    assert(low.marginApproval === "PENDING" && o.quoteSource === null && Number(o.lines[0].unitCost) === 5000, "销售把售价改到门槛以下：进 MD 审批；成本还是系统的成本；这份报价从此是人写的");
    assert((await quoteFromInspections(self.orderNo, i1.no)) === null && Number((await prisma.quoteLine.findFirstOrThrow({ where: { serviceOrderId: o.id, lineNo: 1 } })).unitPrice) === 7000, "人改过的报价，系统不再覆盖");

    console.log("验收 7：合作伙伴在门户提交报价 → 自动生成报价，33% 毛利，销售收到提醒");
    await ackHandover(me, sub.prth!).catch(() => null);
    const made = await submitPartnerQuote(me, sub.prth!, { lines: [{ lineNo: 1, price: 2000 }, { lineNo: 2, price: 3350 }], leadTimeDays: 7, warrantyDays: 90, findings: "bearing worn" });
    let p = await prisma.serviceOrder.findUniqueOrThrow({ where: { no: sub.orderNo }, include: { lines: { orderBy: { lineNo: "asc" } } } });
    assert(!!made.drafted && p.lines.length === 2 && Number(p.lines[0].unitCost) === 2000 && Number(p.lines[0].unitPrice) === 2986 && Number(p.lines[1].unitPrice) === 5000 && Number(p.marginPct) >= 0.33 && p.marginApproval !== "PENDING", "合作伙伴一提交，报价就起草好：成本 = 它的报价，售价 = 成本 ÷ 0.67 向上取整（2000 → 2986，3350 → 5000）");
    assert(p.quoteSource === "PRTH" && !p.quoteSentAt && p.warrantyDays === 90 && p.salesId === sales.id && (await noticesFor(sales)).some((n) => n.kind === "quoteReady" && n.ref === sub.orderNo), "待销售核验，质保带过来，销售收到提醒");
    assert((await partnerQuotesWaiting()).every((x) => x.inquiry.no !== sub.prth), "不再有「等我方确认合作伙伴报价」这一步");
    const seen = await partnerInquiry(me, sub.prth!);
    assert(seen?.state === "QUOTED" && !seen.quote?.selected && !JSON.stringify(seen).includes(c.name) && !JSON.stringify(seen).includes("2986"), "门户里显示「已报价」，还可以改；看不到客户和我方售价");
    await submitPartnerQuote(me, sub.prth!, { lines: [{ lineNo: 1, price: 2400 }, { lineNo: 2, cannot: true }], leadTimeDays: 9, warrantyDays: 60, findings: "rewind needed; no.2 beyond repair" });
    p = await prisma.serviceOrder.findUniqueOrThrow({ where: { no: sub.orderNo }, include: { lines: { orderBy: { lineNo: "asc" } } } });
    assert(p.lines.length === 1 && Number(p.lines[0].unitCost) === 2400 && Number(p.lines[0].unitPrice) === 3583 && p.warrantyDays === 60 && (await prisma.supplierQuote.count({ where: { inquiry: { no: sub.prth! } } })) === 1, "合作伙伴改报价（一台修不了）：我们的草稿跟着重算，只留能修的那台");
    await setQuoteLines({ serviceOrderNo: sub.orderNo, actorCode: sales.code, warrantyDays: 60, lines: p.lines.map((l) => ({ assetCode: l.assetCode ?? undefined, description: l.description, qty: 1, unit: "set", unitPrice: Number(l.unitPrice) })) });
    p = await prisma.serviceOrder.findUniqueOrThrow({ where: { no: sub.orderNo }, include: { lines: true } });
    assert(p.status === "QUOTE_PENDING" && Number(p.lines[0].unitCost) === 2400 && (await fails(() => submitPartnerQuote(me, sub.prth!, { lines: [{ lineNo: 1, price: 9 }, { lineNo: 2, cannot: true }], leadTimeDays: 9 }))) === "PARTNER_QUOTE_FIXED" && (await partnerInquiry(me, sub.prth!))?.state === "ACCEPTED", "销售核验后发出：成本仍是合作伙伴报价；合作伙伴不能再改，门户显示已采用");
    console.log("AUTO-QUOTE PROBE PASSED");
  } finally {
    await prisma.repairRoutingRule.deleteMany({});
    for (const r of before) await prisma.repairRoutingRule.create({ data: { assetType: r.assetType, mode: r.mode, supplierId: r.supplierId, updatedBy: r.updatedBy } });
    for (const l of (await repairLeads()).map((x) => x.code)) await prisma.employee.update({ where: { code: l }, data: { repairLead: false } });
    for (const l of leadsBefore) await prisma.employee.update({ where: { code: l }, data: { repairLead: true } });
  }
}
main().catch((e) => { console.error(e); process.exit(1); }).finally(() => prisma.$disconnect());
