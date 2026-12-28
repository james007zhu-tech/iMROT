/**
 * 朱总 2026-12-24, the motor partner's portal:
 *   1 every motor inquiry we receive reaches the partner (one written without a partner is given to the motor partner);
 *   6 "每月5日前按每一台自动对账，发给双方签字" — a row per finished and accepted machine, signed by the partner with its
 *     own sign-in and by us (MD / finance); an objection → written again, both sign again; a machine is on one statement only.
 *   set -a && . ./.env && set +a && BUSINESS_CLOSURE=on npx tsx scripts/dev/probe-partner-statement.ts
 */
import { prisma } from "../../src/lib/db";
import { onboardAsset } from "../../src/server/alm";
import { createCustomerAtIntake } from "../../src/server/crm";
import { receiveEquipment, setQuoteLines } from "../../src/server/slm-docs";
import { confirmCustomerPo, createServiceOrder } from "../../src/server/slm";
import { decidePurchaseOrder } from "../../src/server/purchasing";
import { routeIntake, setRoutingRule } from "../../src/server/intake-route";
import { submitPartnerQuote } from "../../src/server/partner-portal";
import { checkPartnerEvidence, partnerProgress } from "../../src/server/partner-flow";
import { motorPartnerId, sendMotorInquiriesToPartner } from "../../src/server/srm";
import { autoPartnerStatements, disputeStatement, rewriteStatement, signStatementAsPartner, signStatementAsUs, statementOf, statementsOf, writeStatement } from "../../src/server/partner-statement";
import { periodOf } from "../../src/lib/partner-statement";
import { noticesFor } from "../../src/server/notify";
// 完工数据 and 我方验收 (rule 127): invented figures
const MEAS = { insulation: 550, rUV: 1.21, rVW: 1.2, rWU: 1.22 }, BACK = { carrier: "Van", by: "Probe Collector", at: new Date().toISOString() };

const assert = (ok: unknown, what: string) => { if (!ok) throw new Error(`STATEMENT FAIL: ${what}`); console.log(`  ok  ${what}`); };
const fails = async (f: () => Promise<unknown>) => f().then(() => "ran", (e) => (e as Error).message.split(":")[0]);
const stamp = String(Date.now()).slice(-6);
const shot = (n: string) => [{ name: `${n}.jpg`, url: `/api/uploads/probe-${n}-${stamp}.jpg`, kind: "ER_PHOTO" }];

async function main() {
  const md = await prisma.employee.findFirstOrThrow({ where: { role: "MD", active: true } });
  const eng = await prisma.employee.findFirstOrThrow({ where: { role: "ENGINEER", active: true, kind: "CARBON" } });
  const sales = await prisma.employee.findFirstOrThrow({ where: { role: "SALES", active: true, kind: "CARBON" } });
  const fin = await prisma.employee.findFirstOrThrow({ where: { role: "FINANCE", active: true } });
  const partner = await prisma.supplier.create({ data: { code: `STHS${stamp}`, name: `Probe Statement ${stamp} Co., Ltd.`, isPartner: true, capabilities: ["MOTOR"], currency: "THB" } as never });
  const login = await prisma.supplierLogin.create({ data: { supplierId: partner.id, name: "Khun Sign", login: `${partner.code}-1`, passwordHash: "x" } });
  const me = { id: login.id, login: login.login, name: login.name, supplierId: partner.id, admin: null as string | null };
  const before = await prisma.repairRoutingRule.findMany();
  await setRoutingRule({ actorCode: md.code, assetType: "MOTOR", mode: "PARTNER", supplierId: partner.id });
  const period = periodOf(new Date()), next = periodOf(new Date(Date.now() + 40 * 86_400_000));
  try {
    const c = await createCustomerAtIntake({ actorCode: eng.code, name: `Probe Statement ${stamp} Customer Co., Ltd.` });
    await prisma.customer.update({ where: { id: c.id }, data: { salesId: sales.id, taxId: `0105${stamp}7722`, branchCode: "00000" } });
    const m1 = await onboardAsset({ createdByEmployeeCode: eng.code, type: "MOTOR", serialNumber: `PS${stamp}-1`, customerId: c.id });
    const m2 = await onboardAsset({ createdByEmployeeCode: eng.code, type: "MOTOR", serialNumber: `PS${stamp}-2`, customerId: c.id });
    const ev = await receiveEquipment({ actorCode: eng.code, items: [{ assetCode: m1.code, fault: "noise", attachments: shot("m1") }, { assetCode: m2.code, fault: "burnt", attachments: shot("m2") }] });
    const r = (await routeIntake({ erNo: ev.sourceDocNo!, actorCode: eng.code })).routed[0];
    const no = r.orderNo, pr = r.prth!;

    console.log("1 · 电机询价都到电机合作伙伴的门户");
    assert((await motorPartnerId()) === partner.id, "电机的合作伙伴 = 分流表里给电机指定的那一家");
    await prisma.purchaseInquiry.update({ where: { no: pr }, data: { supplierId: null } }); // as if it had been written without a partner
    const sent = await sendMotorInquiriesToPartner();
    assert(sent.includes(pr) && (await prisma.purchaseInquiry.findUniqueOrThrow({ where: { no: pr } })).supplierId === partner.id, "一张没指定合作伙伴的电机询价，被自动交给电机合作伙伴（它的门户里看得到）");

    // an order opened as 合作维修 by hand (no ERTH routing) has no inquiry at all: the pass writes it for the motor partner
    const m3 = await onboardAsset({ createdByEmployeeCode: eng.code, type: "MOTOR", serialNumber: `PS${stamp}-3`, customerId: c.id });
    const bare = await createServiceOrder({ createdByEmployeeCode: sales.code, customerId: c.id, mode: "PARTNER_REPAIR", assetCodes: [m3.code], reportedSymptom: "trips", partnerReason: "MOTOR" });
    const wrote = await sendMotorInquiriesToPartner();
    const got = await prisma.purchaseInquiry.findFirst({ where: { serviceOrder: { no: bare.no }, kind: "SUBCONTRACT" } });
    assert(!!got && wrote.includes(got.no) && got.supplierId === partner.id && !(await sendMotorInquiriesToPartner()).includes(got.no), "一张手工开的电机合作维修单没有询价单：系统自动写出询价单交给电机合作伙伴，只写一次");

    await submitPartnerQuote(me, pr, { lines: [{ lineNo: 1, price: 2000 }, { lineNo: 2, price: 3000 }], leadTimeDays: 7, warrantyDays: 90, findings: "bearings, rewind" });
    const q = await prisma.serviceOrder.findUniqueOrThrow({ where: { no }, include: { lines: { orderBy: { lineNo: "asc" } } } });
    await setQuoteLines({ serviceOrderNo: no, actorCode: sales.code, warrantyDays: 90, lines: q.lines.map((l) => ({ assetCode: l.assetCode ?? undefined, description: l.description, descriptionLocal: l.descriptionLocal ?? undefined, qty: 1, unit: "set", unitPrice: Number(l.unitPrice) })) });
    await confirmCustomerPo({ no, actorCode: sales.code, poLines: [], agreed: true });
    const po = await prisma.purchaseOrder.findFirstOrThrow({ where: { serviceOrder: { no } } });
    await decidePurchaseOrder({ no: po.no, actorCode: md.code, approve: true });
    const vid = (n: string) => ({ name: `${n}.mp4`, url: `/api/uploads/pt-${n}-${stamp}.mp4`, takenAt: new Date().toISOString() });

    console.log("6 · 月度对账：每台一行，双方签字");
    assert((await writeStatement(partner.id, period)) === null, "还没有完成的设备：不出对账单");
    await partnerProgress(me, pr, { assetCode: m1.code, stage: "COMPLETED", measures: MEAS, files: [vid("run1")] });
    await partnerProgress(me, pr, { assetCode: m2.code, stage: "COMPLETED", measures: MEAS, files: [vid("run2")] });
    assert((await writeStatement(partner.id, period)) === null, "合作伙伴报了完成、销售还没验收：不算，不出对账单");
    await checkPartnerEvidence({ orderNo: no, assetCode: m1.code, ok: true, measures: { ...MEAS, appearance: "OK" as const }, logistics: BACK, actorCode: sales.code });
    const first = await writeStatement(partner.id, period);
    assert(!!first && first.no === `${partner.code}-${period}` && Number(first.total) === 2000 && (first.lines as unknown[]).length === 1, "验收通过一台 → 对账单一行，2000");
    assert((await writeStatement(partner.id, period)) === null, "同一个月的对账单只出一次");
    let s = (await statementOf(partner.id, period))!;
    assert(s.state === "TO_SIGN" && s.lines[0].assetCode === m1.code && s.lines[0].serial === `PS${stamp}-1` && s.lines[0].poNo === po.no && !s.lines[0].unpriced, "行里是我方标签、序列号、采购单号、完成日期和金额");
    assert(![c.name, no].some((x) => JSON.stringify(s).includes(x)), "对账单上没有客户、没有我方业务单号");
    assert((await noticesFor(md)).some((n) => n.kind === "statementSign" && n.ref === s.no) && (await noticesFor(fin)).some((n) => n.kind === "statementSign" && n.ref === s.no) && !(await noticesFor(sales)).some((n) => n.kind === "statementSign"), "MD 和财务的铃铛里有「对账单待我方签字」，销售没有");

    assert((await fails(() => disputeStatement(me, period, " "))) === "STATEMENT_NOTE", "提异议要写明哪里不对");
    await disputeStatement(me, period, "second motor is finished too");
    s = (await statementOf(partner.id, period))!;
    assert(s.state === "DISPUTED" && (await fails(() => signStatementAsUs({ actorCode: md.code, supplierId: partner.id, period }))) === "STATEMENT_IS_DISPUTED" && (await noticesFor(md)).some((n) => n.kind === "statementDisputed" && n.ref === s.no), "对方有异议：我方不能签，MD 收到提醒");
    await checkPartnerEvidence({ orderNo: no, assetCode: m2.code, ok: true, measures: { ...MEAS, appearance: "OK" as const }, logistics: BACK, actorCode: sales.code });
    assert((await fails(() => rewriteStatement({ actorCode: sales.code, supplierId: partner.id, period }))) === "NO_PERMISSION", "重出对账单：MD / 财务 / 采购");
    await rewriteStatement({ actorCode: md.code, supplierId: partner.id, period });
    s = (await statementOf(partner.id, period))!;
    assert(s.version === 2 && s.state === "TO_SIGN" && s.lines.length === 2 && s.total === 5000, "核对后重出：第 2 版，两台，5000，签字从头来");

    assert((await fails(() => signStatementAsPartner({ ...me, admin: md.code }, period, "boss"))) === "STATEMENT_SIGN_OWN", "管理员从对方的门进来，不能替对方签字");
    await signStatementAsPartner(me, period, "Khun Sign");
    assert((await fails(() => signStatementAsPartner(me, period, "again"))) === "STATEMENT_SIGNED" && (await fails(() => disputeStatement(me, period, "x"))) === "STATEMENT_SIGNED", "对方签过之后不能再签、不能再提异议");
    assert((await fails(() => signStatementAsUs({ actorCode: sales.code, supplierId: partner.id, period }))) === "NO_PERMISSION", "我方签字：MD 或财务");
    await signStatementAsUs({ actorCode: fin.code, supplierId: partner.id, period });
    s = (await statementOf(partner.id, period))!;
    assert(s.state === "SIGNED" && s.partnerSignedBy === "Khun Sign" && s.ourSignedBy === fin.code && (await fails(() => rewriteStatement({ actorCode: md.code, supplierId: partner.id, period }))) === "STATEMENT_SIGNED", "双方已签；签完不能再重出");
    assert(!(await noticesFor(md)).some((n) => n.ref === s.no), "双方签完，铃铛里的提醒消失");
    assert((await writeStatement(partner.id, next)) === null && (await statementsOf(partner.id)).length === 1, "下个月出对账单时，这两台不会再出现（一台设备只上一张对账单）");
    assert(Array.isArray(await autoPartnerStatements()), "每小时的自动出单能跑（上个月没有完成的设备就不出）");
    console.log("ALL OK");
  } finally {
    await prisma.partnerStatement.deleteMany({ where: { supplierId: partner.id } });
    await prisma.repairRoutingRule.deleteMany({});
    for (const r of before) await prisma.repairRoutingRule.create({ data: { assetType: r.assetType, mode: r.mode, supplierId: r.supplierId, updatedBy: r.updatedBy } });
  }
}
main().catch((e) => { console.error(e); process.exit(1); }).finally(() => prisma.$disconnect());
