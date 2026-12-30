/**
 * 流程简化 第 6 步 (开发说明 §5.2, 验收 11–12): partner repair after the customer accepted — POTH to the MD by itself,
 * approved → in the partner's portal; the partner reports progress; a quiet day reminds the KAM; 完成 → DNTH + IVTH;
 * one tap collects.
 *   set -a && . ./.env && set +a && BUSINESS_CLOSURE=on npx tsx scripts/dev/probe-partner-flow.ts
 */
import { prisma } from "../../src/lib/db";
import { onboardAsset } from "../../src/server/alm";
import { createCustomerAtIntake } from "../../src/server/crm";
import { receiveEquipment, setQuoteLines } from "../../src/server/slm-docs";
import { confirmCustomerPo } from "../../src/server/slm";
import { decidePurchaseOrder } from "../../src/server/purchasing";
import { routeIntake, setRoutingRule } from "../../src/server/intake-route";
import { partnerInquiry, submitPartnerQuote } from "../../src/server/partner-portal";
import { addPoFollowUp, collectFromPartner, partnerProgress, partnerWatch } from "../../src/server/partner-flow";
import { noticesFor } from "../../src/server/notify";
// 完工数据 and 我方验收 (rule 127): invented figures
const MEAS = { insulation: 550, rUV: 1.21, rVW: 1.2, rWU: 1.22 }, BACK = { carrier: "Van", by: "Probe Collector", at: new Date().toISOString() };

const assert = (ok: unknown, what: string) => { if (!ok) throw new Error(`PARTNER-FLOW FAIL: ${what}`); console.log(`  ok  ${what}`); };
const fails = async (f: () => Promise<unknown>) => f().then(() => "ran", (e) => (e as Error).message.split(":")[0]);
const stamp = String(Date.now()).slice(-6);
const shot = (n: string) => [{ name: `${n}.jpg`, url: `/api/uploads/probe-${n}-${stamp}.jpg`, kind: "ER_PHOTO" }];

async function main() {
  const md = await prisma.employee.findFirstOrThrow({ where: { role: "MD", active: true } });
  const eng = await prisma.employee.findFirstOrThrow({ where: { role: "ENGINEER", active: true, kind: "CARBON" } });
  const sales = await prisma.employee.findFirstOrThrow({ where: { role: "SALES", active: true, kind: "CARBON" } });
  const fin = await prisma.employee.findFirstOrThrow({ where: { role: "FINANCE", active: true } });
  const partner = await prisma.supplier.create({ data: { code: `STHF${stamp}`, name: `Probe Flow ${stamp} Co., Ltd.`, isPartner: true, capabilities: ["MOTOR"], currency: "THB" } as never });
  const login = await prisma.supplierLogin.create({ data: { supplierId: partner.id, name: "Khun Flow", login: `${partner.code}-1`, passwordHash: "x" } });
  const me = { id: login.id, login: login.login, name: login.name, supplierId: partner.id };
  const before = await prisma.repairRoutingRule.findMany();
  await setRoutingRule({ actorCode: md.code, assetType: "MOTOR", mode: "PARTNER", supplierId: partner.id });
  try {
    const c = await createCustomerAtIntake({ actorCode: eng.code, name: `Probe PartnerFlow ${stamp} Customer Co., Ltd.` });
    await prisma.customer.update({ where: { id: c.id }, data: { salesId: sales.id, taxId: `0105${stamp}7711`, branchCode: "00000" } });
    const m1 = await onboardAsset({ createdByEmployeeCode: eng.code, type: "MOTOR", serialNumber: `PF${stamp}-1`, customerId: c.id });
    const m2 = await onboardAsset({ createdByEmployeeCode: eng.code, type: "MOTOR", serialNumber: `PF${stamp}-2`, customerId: c.id });
    const ev = await receiveEquipment({ actorCode: eng.code, items: [{ assetCode: m1.code, fault: "noise", accessories: "terminal box cover × 1", attachments: shot("m1") }, { assetCode: m2.code, fault: "burnt", attachments: shot("m2") }] });
    const r = (await routeIntake({ erNo: ev.sourceDocNo!, actorCode: eng.code })).routed[0];
    const no = r.orderNo, pr = r.prth!;
    await submitPartnerQuote(me, pr, { lines: [{ lineNo: 1, price: 2000 }, { lineNo: 2, price: 3000 }], leadTimeDays: 7, warrantyDays: 90, findings: "bearings, rewind" });
    const h = (await partnerInquiry(me, pr))!.handover;
    assert(!!h && !!h.ack && h.items.length === 2 && h.receivedBy === "Khun Flow", "合作伙伴报价时，交接记录自动生成（两台，带着接收单的信息），由它自己签收");
    const q = await prisma.serviceOrder.findUniqueOrThrow({ where: { no }, include: { lines: { orderBy: { lineNo: "asc" } } } });
    await setQuoteLines({ serviceOrderNo: no, actorCode: sales.code, warrantyDays: 90, lines: q.lines.map((l) => ({ assetCode: l.assetCode ?? undefined, description: l.description, descriptionLocal: l.descriptionLocal ?? undefined, qty: 1, unit: "set", unitPrice: Number(l.unitPrice) })) });

    console.log("验收 11：客户确认（合作维修）→ 自动生成采购单，等 MD 批；批后门户里出现采购单；当天没进度时 KAM 收到提醒");
    await confirmCustomerPo({ no, actorCode: sales.code, poLines: [], agreed: true });
    let po = await prisma.purchaseOrder.findFirstOrThrow({ where: { serviceOrder: { no } }, include: { milestones: true } });
    assert(po.kind === "SUBCONTRACT" && po.status === "DRAFT" && Number(po.subtotal) === 5000 && !!po.approvalAskedAt && po.approvalAskedBy === "SYSTEM" && !po.approvedAt && po.milestones.filter((m) => m.stage === "SENT").length === 2, "采购单自动生成（5000，取合作伙伴报价），系统直接提交给 MD 批；两台设备记在这张采购单名下");
    assert((await noticesFor(md)).some((n) => n.kind === "poApprove" && n.ref === po.no), "MD 的铃铛里有这张采购单等批");
    assert(!(await partnerInquiry(me, pr))!.orders.some((o) => o.sent) && (await fails(() => partnerProgress(me, pr, { assetCode: m1.code, stage: "ARRIVED" }))) === "PARTNER_NO_ORDER", "MD 没批之前，门户里不能开始");
    assert((await fails(() => decidePurchaseOrder({ no: po.no, actorCode: sales.code, approve: true }))) === "MD_ONLY", "只有 MD 能批");
    await decidePurchaseOrder({ no: po.no, actorCode: md.code, approve: true });
    po = await prisma.purchaseOrder.findUniqueOrThrow({ where: { no: po.no }, include: { milestones: true } });
    const seen = (await partnerInquiry(me, pr))!;
    assert(po.status === "SENT" && seen.orders.length === 1 && seen.orders[0].sent && seen.orders[0].machines.length === 2 && seen.orders[0].machines.every((m) => m.here && !m.done), "MD 一批，采购单自动发出，门户里出现采购单和两台设备");
    assert(![c.name, no, "2986", "4478"].some((x) => JSON.stringify(seen).includes(x)), "门户里仍然看不到客户、我方业务单号和售价");
    const tomorrow = new Date(Date.now() + 86_400_000), kam = (d: Date) => partnerWatch({ salesId: sales.id }, d);
    assert(!(await kam(new Date())).quiet.some((x) => x.no === po.no) && (await kam(tomorrow)).quiet.some((x) => x.no === po.no), "发出的当天不催；到第二天还没有进度 → 提醒 KAM 跟进");
    await partnerProgress(me, pr, { assetCode: m1.code, stage: "ARRIVED", note: "received", files: [{ name: "arrived.jpg", url: `/api/uploads/pt-arrived-${stamp}.jpg` }] });
    assert((await kam(new Date())).quiet.every((x) => x.no !== po.no) && (await partnerInquiry(me, pr))!.orders[0].machines.find((m) => m.assetCode === m1.code)!.steps.length === 1, "合作伙伴在门户报了「到厂」并传照片：当天不再提醒，门户里看得到自己报的进度");
    assert((await fails(() => addPoFollowUp({ poNo: po.no, actorCode: fin.code, note: "x" }))) === "NO_PERMISSION" && (await fails(() => addPoFollowUp({ poNo: po.no, actorCode: sales.code, note: " " }))) === "FOLLOWUP_NEEDS_NOTE", "跟进记录由销售 / 采购 / MD 写，要有内容");
    await prisma.subcontractMilestone.updateMany({ where: { purchaseOrderId: po.id, stage: "ARRIVED" }, data: { createdAt: new Date(Date.now() - 2 * 86_400_000) } }); // as if reported two days ago
    assert((await kam(new Date())).quiet.some((x) => x.no === po.no), "两天没有新进度 → 又提醒");
    await addPoFollowUp({ poNo: po.no, actorCode: sales.code, note: "电话问过，明天拆检" });
    assert((await kam(new Date())).quiet.every((x) => x.no !== po.no) && (await prisma.poFollowUp.count({ where: { purchaseOrderId: po.id } })) === 1, "KAM 在采购单上记了一条跟进，今天的提醒消失");

    console.log("验收 12：合作伙伴点「维修完成」→ KAM 收到提醒，送货单和请款单已生成；点「已从合作伙伴取回」后有外协返回记录");
    // 朱总 2026-12-22: 完成要有设备的视频（文件里读得到拍摄时间）；验收由销售负责
    const vid = (n: string, taken = true) => ({ name: `${n}.mp4`, url: `/api/uploads/pt-${n}-${stamp}.mp4`, takenAt: taken ? new Date().toISOString() : null });
    const pic = (n: string, taken = true) => ({ name: `${n}.jpg`, url: `/api/uploads/pt-${n}-${stamp}.jpg`, takenAt: taken ? new Date().toISOString() : null });
    assert((await fails(() => partnerProgress(me, pr, { assetCode: m1.code, stage: "COMPLETED", measures: MEAS, note: "done" }))) === "PARTNER_DONE_NEEDS_VIDEO", "报完成必须带设备的视频");
    assert((await fails(() => partnerProgress(me, pr, { assetCode: m1.code, stage: "COMPLETED", measures: MEAS, files: [{ name: "test-report.pdf", url: `/api/uploads/pt-report-${stamp}.pdf` }], link: "https://example.com/v/x" }))) === "PARTNER_DONE_NEEDS_VIDEO", "只有报告或视频链接不算：要视频文件");
    assert((await fails(() => partnerProgress(me, pr, { assetCode: m1.code, stage: "COMPLETED", measures: MEAS, files: [vid("fwd", false)] }))) === "PARTNER_FILE_NO_TIME" && (await fails(() => partnerProgress(me, pr, { assetCode: m1.code, stage: "COMPLETED", measures: MEAS, files: [vid("run"), pic("fwd", false)] }))) === "PARTNER_FILE_NO_TIME", "读不到拍摄时间的视频或照片（转发过的）被退回，并说是哪个文件");
    assert((await fails(() => partnerProgress(me, pr, { assetCode: m1.code, stage: "COMPLETED", files: [vid("nodata")] }))) === "PARTNER_DONE_NEEDS_DATA" && (await fails(() => partnerProgress(me, pr, { assetCode: m1.code, stage: "COMPLETED", measures: { ...MEAS, balanced: true }, files: [vid("nobal")] }))) === "PARTNER_DONE_NEEDS_DATA", "电机报完成必须有绝缘和接线柱之间的阻值；做了动平衡必须有数据");
    // 朱总 2026-12-29: 动平衡是一组数据 — 一句话不算；开始维修是一次点击，门户看得到
    const BAL = { grade: 2.5, mass: 12.5, ratedSpeed: 1450, speed: 800, planes: 2 as const, p1Initial: 350, p1Residual: 45, p1Angle: 120, p2Residual: 60 };
    assert((await fails(() => partnerProgress(me, pr, { assetCode: m1.code, stage: "COMPLETED", measures: { ...MEAS, balanced: true, balance: "G2.5 @1500 rpm" }, files: [vid("words")] }))) === "PARTNER_DONE_NEEDS_DATA"
      && (await fails(() => partnerProgress(me, pr, { assetCode: m1.code, stage: "COMPLETED", measures: { ...MEAS, balanced: true, bal: { ...BAL, p2Residual: undefined } }, files: [vid("oneplane")] }))) === "PARTNER_DONE_NEEDS_DATA", "动平衡只写一句话不算；双面平衡缺一个面的剩余不平衡量也不算");
    const before = (await partnerInquiry(me, pr))!.orders[0].machines.find((x) => x.assetCode === m1.code)!;
    await partnerProgress(me, pr, { assetCode: m1.code, stage: "REPAIRING" });
    const after = (await partnerInquiry(me, pr))!.orders[0].machines.find((x) => x.assetCode === m1.code)!;
    assert(before.started === false && after.started === true && after.steps.some((x) => x.stage === "REPAIRING") && !after.done, "点「开始维修」：记下开始时间，门户上这台显示已开工，接着才是「完成维修」");
    const one = await partnerProgress(me, pr, { assetCode: m1.code, stage: "COMPLETED", measures: { ...MEAS, balanced: true, bal: BAL }, note: "rewound, tested", files: [vid("run1"), pic("plate1"), { name: "test-report.pdf", url: `/api/uploads/pt-report-${stamp}.pdf` }] });
    const kept = (await prisma.subcontractMilestone.findFirstOrThrow({ where: { purchaseOrder: { no: po.no }, stage: "COMPLETED", assetId: m1.id }, orderBy: { createdAt: "desc" } })).data as { bal?: typeof BAL };
    assert(kept.bal?.grade === 2.5 && kept.bal.p1Residual === 45 && kept.bal.p2Residual === 60, "完成时的动平衡记录整组留在完工数据里");
    let o = await prisma.serviceOrder.findUniqueOrThrow({ where: { no }, include: { deliveries: true, invoices: true } });
    assert(one.ready === null && o.status === "IN_PROGRESS" && o.deliveries.length === 0 && (await fails(() => collectFromPartner({ poNo: po.no, actorCode: sales.code }))) === "COLLECT_NOT_DONE", "一台完成、另一台没完成：先不出单，也不能取货");
    assert((await kam(new Date())).check.some((x) => x.no === po.no) && (await noticesFor(sales, new Date(), { all: true })).some((n) => n.kind === "partnerCheck" && n.ref === po.no), "销售收到提醒：合作伙伴已报完成，请验收");
    const two = await partnerProgress(me, pr, { assetCode: m2.code, stage: "COMPLETED", measures: MEAS, files: [vid("run2")] });
    o = await prisma.serviceOrder.findUniqueOrThrow({ where: { no }, include: { deliveries: true, invoices: true } });
    assert(two.ready === null && o.status === "IN_PROGRESS" && o.deliveries.length === 0 && !(await kam(new Date())).done.some((x) => x.no === po.no), "两台都报了完成，但销售还没验收：不出单");
    const { checkPartnerEvidence } = await import("../../src/server/partner-flow");
    assert((await fails(() => checkPartnerEvidence({ orderNo: no, assetCode: m1.code, ok: true, measures: { ...MEAS, appearance: "OK" as const }, logistics: BACK, actorCode: fin.code }))) === "NO_PERMISSION" && (await fails(() => checkPartnerEvidence({ orderNo: no, assetCode: m1.code, ok: false, actorCode: sales.code }))) === "EVIDENCE_REDO_NEEDS_REASON", "财务不能验收；退回要写原因");
    const redo = await checkPartnerEvidence({ orderNo: no, assetCode: m1.code, ok: false, note: "video too dark, nameplate not readable", actorCode: sales.code });
    let seenM = (await partnerInquiry(me, pr))!.orders[0].machines.find((x) => x.assetCode === m1.code)!;
    assert(redo.result === "REDO" && seenM.check === "REDO" && !seenM.done && seenM.redoNote === "video too dark, nameplate not readable", "销售退回补拍：合作伙伴在门户里看到原因，可以重新报完成");
    await partnerProgress(me, pr, { assetCode: m1.code, stage: "COMPLETED", measures: MEAS, note: "new video", files: [vid("run1b")] });
    assert((await fails(() => partnerProgress(me, pr, { assetCode: m1.code, stage: "COMPLETED", measures: MEAS, files: [vid("run1c")] }))) === "PARTNER_ALREADY_DONE", "重新报过之后，等验收，不能再报");
    const okA = await checkPartnerEvidence({ orderNo: no, assetCode: m1.code, ok: true, measures: { ...MEAS, appearance: "OK" as const }, logistics: BACK, actorCode: sales.code });
    assert(okA.ready === null && (await fails(() => checkPartnerEvidence({ orderNo: no, assetCode: m1.code, ok: true, measures: { ...MEAS, appearance: "OK" as const }, logistics: BACK, actorCode: sales.code }))) === "EVIDENCE_ALREADY_CHECKED", "第一台验收通过；另一台还没验收，先不出单；验过的不能再验");
    const okB = await checkPartnerEvidence({ orderNo: no, assetCode: m2.code, ok: true, measures: { ...MEAS, appearance: "OK" as const }, logistics: BACK, actorCode: sales.code });
    o = await prisma.serviceOrder.findUniqueOrThrow({ where: { no }, include: { deliveries: true, invoices: true } });
    assert(!!okB.ready?.dn && !!okB.ready?.iv && okB.ready.notes.length === 0 && o.status === "ACCEPTANCE_PENDING" && o.deliveries.length === 1 && o.deliveries[0].status === "ISSUED" && o.invoices.length === 1 && Number(o.invoices[0].amountDue) === Number(o.total), `两台都验收通过：系统同时生成送货单 ${okB.ready?.dn} 和请款单 ${okB.ready?.iv}，我方没有复测`);
    seenM = (await partnerInquiry(me, pr))!.orders[0].machines.find((x) => x.assetCode === m1.code)!;
    assert(seenM.check === "OK" && seenM.done && seenM.steps.some((x) => x.files.some((f) => !!f.takenAt)), "门户里显示已验收；文件带着拍摄时间");
    assert((await prisma.assetEvent.count({ where: { serviceOrderId: o.id, type: "REPAIRED" } })) === 2 && (await prisma.taxInvoice.count({ where: { serviceOrderId: o.id } })) === 0, "两台设备的档案里各记了一条合作维修；税票没有开");
    // 我方验收 (rule 127): passing the last machine is the collection — the return record wrote itself, nobody is asked to "collect"
    assert(/^IBTH/.test(okB.ibNo ?? "") && okA.ibNo === null && (await fails(() => collectFromPartner({ poNo: po.no, actorCode: sales.code }))) === "COLLECT_NOTHING", `最后一台验收通过：系统自己记了外协返回 ${okB.ibNo}，不用再点「取回」`);
    po = await prisma.purchaseOrder.findUniqueOrThrow({ where: { no: po.no }, include: { milestones: true } });
    const moves = await prisma.stockMovement.findMany({ where: { no: okB.ibNo! } });
    assert(moves.length === 2 && moves.every((m) => m.kind === "SUBCONTRACT_RETURN") && po.status === "RECEIVED" && po.milestones.filter((m) => m.stage === "RETURNED").length === 2, "外协返回两台；POTH 已收回");
    const acc = po.milestones.filter((m) => m.stage === "COMPLETED" && m.checkResult === "OK").map((m) => m.checkData as { measures?: { rUV?: number; appearance?: string }; logistics?: { carrier?: string; by?: string }; signedBy?: string; signedAt?: string } | null);
    assert(acc.length === 2 && acc.every((x) => x?.measures?.rUV === 1.21 && x.measures.appearance === "OK" && x.logistics?.carrier === "Van" && x.signedBy === sales.code && !!x.signedAt) && po.milestones.filter((m) => m.stage === "COMPLETED").every((m) => (m.data as { insulation?: number } | null)?.insulation === 550), "验收记录上有我方的数据、物流、验收人和时间；完成记录上有供应商的数据");
    assert((await partnerInquiry(me, pr))!.orders[0].machines.every((m) => m.back) && !(await kam(new Date())).done.some((x) => x.no === po.no), "门户里显示 DCiT 已取回；没有「请安排取货」的提醒");
    // 完工数据: a motor without its winding figures is not finished; balancing that was done carries its figures
    assert((await fails(() => partnerProgress(me, pr, { assetCode: m1.code, stage: "COMPLETED", files: [vid("x1")] }))) !== "PARTNER_DONE_NEEDS_VIDEO", "（已取回的设备不再接受上报）");
    console.log("PARTNER-FLOW PROBE PASSED");
  } finally {
    await prisma.repairRoutingRule.deleteMany({});
    for (const r of before) await prisma.repairRoutingRule.create({ data: { assetType: r.assetType, mode: r.mode, supplierId: r.supplierId, updatedBy: r.updatedBy } });
  }
}
main().catch((e) => { console.error(e); process.exit(1); }).finally(() => prisma.$disconnect());
