/**
 * 计划送货 against a real database (朱总 2026-12-29, rules 134/135): a machine received for a partner needs its delivery plan
 * on the ERTH (when, who, which vehicle); the plan goes on the PRTH and is printed there; the hand-over, once recorded,
 * takes its place on the paper.
 *   npx tsx scripts/dev/probe-delivery-plan.ts
 */
import { prisma } from "../../src/lib/db";
import { onboardAsset } from "../../src/server/alm";
import { createCustomerAtIntake } from "../../src/server/crm";
import { receiveEquipment } from "../../src/server/slm-docs";
import { createServiceOrder } from "../../src/server/slm";
import { checkChoices, routeIntake, setRoutingRule } from "../../src/server/intake-route";
import { checkDeliveryPlan, handOverToPartner, planDelivery } from "../../src/server/srm";
import { pickList, setPickList } from "../../src/server/pick-list";
import { buildFields } from "../../src/server/reports";

const assert = (ok: unknown, what: string) => { if (!ok) throw new Error(`DELIVERY-PLAN FAIL: ${what}`); console.log(`  ok  ${what}`); };
const fails = async (f: () => Promise<unknown>) => f().then(() => "ran", (e) => (e as Error).message);
const stamp = String(Date.now()).slice(-6);
const shot = (n: string) => [{ name: `${n}.jpg`, url: `/api/uploads/probe-${n}-${stamp}.jpg`, kind: "ER_PHOTO" }];

async function main() {
  const md = await prisma.employee.findFirstOrThrow({ where: { role: "MD", active: true } });
  const eng = await prisma.employee.findFirstOrThrow({ where: { role: "ENGINEER", active: true, kind: "CARBON" } });
  const partner = await prisma.supplier.create({ data: { code: `STHD${stamp}`, name: `Probe Delivery ${stamp} Co., Ltd.`, isPartner: true, capabilities: ["MOTOR"], currency: "THB" } as never });
  const before = await prisma.repairRoutingRule.findMany(), listWas = await pickList("CARRIER");
  if (!listWas.includes("Hilux1452")) await setPickList({ key: "CARRIER", items: [...listWas, "Hilux1452"], actorCode: md.code });
  await setRoutingRule({ actorCode: md.code, assetType: "MOTOR", mode: "PARTNER", supplierId: partner.id });
  try {
    const c = await createCustomerAtIntake({ actorCode: eng.code, name: `Probe Delivery ${stamp} Customer Co., Ltd.` });
    const m1 = await onboardAsset({ createdByEmployeeCode: eng.code, type: "MOTOR", serialNumber: `PD${stamp}-1`, customerId: c.id });
    const machines = [{ code: m1.code, type: "MOTOR", photos: 1 }];

    console.log("1. the ERTH form: a machine for a partner needs its plan");
    assert((await fails(() => checkChoices(machines, { [m1.code]: { mode: "PARTNER", partnerId: partner.id } }))) === `DELIVERY_PLAN_NEEDS_TIME:${m1.code}`, "no plan → refused, naming the machine");
    assert((await fails(() => checkChoices(machines, { [m1.code]: { mode: "PARTNER", partnerId: partner.id, delivery: { at: "2027-01-04T09:30", by: " ", carrier: "Hilux1452" } } }))) === `DELIVERY_PLAN_NEEDS_PERSON:${m1.code}`, "no person → refused");
    assert((await fails(() => checkChoices(machines, { [m1.code]: { mode: "PARTNER", partnerId: partner.id, delivery: { at: "2027-01-04T09:30", by: "Art", carrier: "A bicycle" } } }))) === `DELIVERY_PLAN_NEEDS_VEHICLE:${m1.code}`, "a vehicle that is not on the MD's list → refused");
    const good = { [m1.code]: { mode: "PARTNER" as const, partnerId: partner.id, delivery: { at: "2027-01-04T09:30", by: "Art", carrier: "Hilux1452" } } };
    assert((await fails(() => checkChoices(machines, good))) === "ran", "time, person and vehicle → accepted");
    assert((await fails(() => checkChoices([{ code: m1.code, type: "MOTOR", photos: 1 }], { [m1.code]: { mode: "SELF", reason: "CUSTOMER_ASKED" } }))) === "ran", "a machine we repair ourselves is asked nothing");
    assert((await checkDeliveryPlan(good[m1.code].delivery)).at.toISOString() === "2027-01-04T02:30:00.000Z", "the form's time is Thailand's");

    console.log("2. saved: the plan is on the PRTH and printed on it");
    const ev = await receiveEquipment({ actorCode: eng.code, items: [{ assetCode: m1.code, fault: "noise", attachments: shot("m1") }] });
    const r = (await routeIntake({ erNo: ev.sourceDocNo!, actorCode: eng.code, choices: good })).routed[0];
    const pr = await prisma.purchaseInquiry.findUniqueOrThrow({ where: { no: r.prth! } });
    const plan = pr.deliveryPlan as { at: string; by: string; carrier: string; plannedBy: string };
    assert(plan?.by === "Art" && plan.carrier === "Hilux1452" && plan.at === "2027-01-04T02:30:00.000Z" && !!plan.plannedBy && !pr.handover, `${pr.no} carries the plan, and no hand-over yet`);
    const paper = async () => String((await buildFields(pr.no)).values.DELIVERY ?? "");
    let d = await paper();
    assert(d.includes("送货人: Art") && d.includes("车辆: Hilux1452") && d.includes("计划送货时间: 2027-01-04 09:30") && d.includes("接收人: ____"), "the paper prints who, the vehicle and the planned time; the receiver's line is blank");

    console.log("3. handed over: the paper shows what happened");
    const handedAt = new Date(Date.now() - 60_000), handedText = handedAt.toLocaleString("sv-SE", { timeZone: "Asia/Bangkok" }).slice(0, 16);
    await handOverToPartner({ no: r.orderNo, actorCode: eng.code, supplierId: partner.id, deliveredBy: "Art", receivedBy: "Khun Rak", at: handedAt, place: "partner's workshop", carrier: "Hilux1452", items: [{ assetCode: m1.code, photos: shot("h1") }] });
    d = await paper();
    assert(d.includes(`送货时间: ${handedText}`) && !d.includes("计划送货时间") && d.includes("接收人: Khun Rak") && d.includes("交接地点: partner's workshop"), "the hand-over's time, place and receiver are on the paper");

    console.log("4. an order already in 合作维修: the plan writes its PRTH");
    const m2 = await onboardAsset({ createdByEmployeeCode: eng.code, type: "MOTOR", serialNumber: `PD${stamp}-2`, customerId: c.id });
    const o2 = await createServiceOrder({ createdByEmployeeCode: md.code, customerId: c.id, mode: "PARTNER_REPAIR", assetCodes: [m2.code], partnerReason: "MOTOR" });
    const no2 = await planDelivery({ orderNo: o2.no, actorCode: eng.code, plan: await checkDeliveryPlan({ at: "2027-01-05T14:00", by: "Art", carrier: "Hilux1452" }) });
    const pr2 = await prisma.purchaseInquiry.findUniqueOrThrow({ where: { no: no2 } });
    assert(pr2.kind === "SUBCONTRACT" && pr2.supplierId === partner.id && (pr2.deliveryPlan as { carrier: string }).carrier === "Hilux1452", `${no2} is written for the partner with the plan`);
    const parts = await prisma.purchaseInquiry.findFirst({ where: { kind: "PARTS" } });
    if (parts) assert(String((await buildFields(parts.no)).values.DELIVERY ?? "") === "", "a parts inquiry prints no delivery block");
    console.log("DELIVERY-PLAN OK");
  } finally {
    await prisma.repairRoutingRule.deleteMany({});
    for (const r of before) await prisma.repairRoutingRule.create({ data: { assetType: r.assetType, mode: r.mode, supplierId: r.supplierId, updatedBy: r.updatedBy } });
    if (!listWas.includes("Hilux1452")) await setPickList({ key: "CARRIER", items: listWas, actorCode: md.code }).catch(() => null);
  }
}
main().catch((e) => { console.error(e); process.exit(1); }).finally(() => prisma.$disconnect());
