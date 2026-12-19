/**
 * 朱总 2026-11-29 22:55:
 *   3. an issued ERTH / INTH / RPTH opens as its form and what it says can be corrected until the order is accepted;
 *   4. a delivery note is not issued twice;
 *   5/7. an INTH starts from an ERTH too; a quote starts from the INTH / ERTH waiting lists, newest first.
 *   npx tsx scripts/dev/probe-amend.ts
 */
import { prisma } from "../../src/lib/db";
import { onboardAsset } from "../../src/server/alm";
import { createServiceOrder, advanceServiceOrder, confirmCustomerPo, poLinesFromQuote } from "../../src/server/slm";
import { attachAcceptSheet, createInspection, createRepairJob, receiveEquipment, recordAcceptance, standingInspection } from "../../src/server/slm-docs";
import { amendInspection, amendReceiving, amendRepairJob, editState } from "../../src/server/amend";
import { deliveryDone, deliveryPlan, issueDelivery, signDelivery } from "../../src/server/delivery";
import { inspectedWaitingQuote, receivedWaiting } from "../../src/server/sources";
import { setQuoteLines } from "./_probe";
import { allocateNumber } from "../../src/lib/numbering-db";

const assert = (c: unknown, m: string) => { if (!c) throw new Error(`AMEND FAIL: ${m}`); console.log("  ok  " + m); };
const refused = async (f: () => Promise<unknown>, re: RegExp, m: string) => { try { await f(); } catch (e) { assert(re.test((e as Error).message), `${m} (${(e as Error).message.slice(0, 70)})`); return; } throw new Error(`AMEND FAIL: ${m} — was not refused`); };

async function main() {
  const md = await prisma.employee.findFirstOrThrow({ where: { role: "MD", active: true } });
  const fin = await prisma.employee.findFirstOrThrow({ where: { active: true, role: "FINANCE", NOT: { extraRoles: { hasSome: ["ENGINEER", "MD"] } } } });
  const entity = await prisma.legalEntity.findUniqueOrThrow({ where: { countryCode: "TH" } });
  const stamp = Date.now().toString().slice(-6);
  const customer = await prisma.$transaction(async (tx) => {
    const code = await allocateNumber(tx, { prefix: "C", createdByEmployeeCode: md.code, entityId: entity.id });
    return tx.customer.create({ data: { code, entityId: entity.id, name: `Amend Probe ${stamp} Co.`, taxId: `01055${Date.now().toString().slice(-8)}`, branchCode: "00000", paymentTermDays: 30 } });
  });
  const contact = await prisma.contact.create({ data: { customerId: customer.id, name: "Khun Receiver" } });
  const model = await prisma.model.findFirstOrThrow();
  const video = "https://example.com/v/final-test";

  console.log("1. 来源: ERTH → 待检测; INTH → 待报价 (the machine alone, no order yet)");
  const a = await onboardAsset({ createdByEmployeeCode: md.code, type: "VFD", serialNumber: `AMD-A-${Date.now()}`, modelId: model.id, customerId: customer.id, origin: "TAKEOVER" });
  const er = await receiveEquipment({ assetCode: a.code, actorCode: md.code, sender: "driver", accessories: "keypad × 1", condition: "dusty", fault: "no output", serialChecked: true });
  const erNo = er.sourceDocNo!;
  let wait = await receivedWaiting(md, false);
  assert(wait[0]?.docNo === erNo && wait[0].assetCode === a.code, `${erNo} heads the list of received machines waiting for inspection (newest first)`);
  assert((await receivedWaiting(md, true)).some((r) => r.docNo === erNo && r.tag === "notInspected"), "…and it can start a quote too, marked 'not inspected'");
  const insp = await createInspection({ assetCode: a.code, engineerCode: md.code, findings: "IGBT shorted", probableCause: "overload", conditions: "bench", recommendation: "replace module" });
  wait = await receivedWaiting(md, false);
  assert(!wait.some((r) => r.docNo === erNo), "once inspected, the machine leaves the 'waiting for inspection' list");
  let toQuote = await inspectedWaitingQuote(md);
  assert(toQuote[0]?.docNo === insp.no && !toQuote[0].orderNo, `${insp.no} heads the list of inspections waiting for a quote`);
  const o = await createServiceOrder({ createdByEmployeeCode: md.code, customerId: customer.id, assetCodes: [a.code], mode: "REPAIR", kind: "REPAIR", reportedSymptom: "no output" });
  toQuote = await inspectedWaitingQuote(md);
  assert(toQuote.find((r) => r.docNo === insp.no)?.orderNo === o.no, `the QTTH ${o.no} adopted the inspection: the list now leads to its quote page`);
  await advanceServiceOrder(o.no, "ASSIGNED", md.code, undefined, md.code).catch(() => null);
  await setQuoteLines({ serviceOrderNo: o.no, actorCode: md.code, lines: [{ assetCode: a.code, description: "IGBT module", descriptionLocal: "โมดูล IGBT", qty: 1, unit: "pcs", unitPrice: 10000, unitCost: 2000 }] });
  assert(!(await inspectedWaitingQuote(md)).some((r) => r.docNo === insp.no) && !(await receivedWaiting(md, true)).some((r) => r.docNo === erNo), "with quote lines on the order, neither list offers the machine any more");

  console.log("2. 表单可改: what an issued paper says is corrected on its form, until the order is accepted");
  await amendReceiving({ no: erNo, actorCode: md.code, sender: "driver", items: [{ assetCode: a.code, accessories: "keypad × 1\nfan × 2", condition: "dusty, cover cracked", fault: "no output" }] });
  const ev = await prisma.assetEvent.findFirstOrThrow({ where: { sourceDocNo: erNo, type: "RECEIVED_WORKSHOP" } });
  const pl = ev.payload as { condition?: string; accessoryList?: { item: string; qty: number }[] };
  assert(pl.condition === "dusty, cover cracked" && pl.accessoryList?.length === 2, "ERTH: the condition and the accessory list are corrected (2 accessories now)");
  await amendInspection({ no: insp.no, actorCode: md.code, findings: "IGBT and driver board shorted", probableCause: "overload", conditions: "bench", recommendation: "replace module" });
  assert((await prisma.inspection.findUniqueOrThrow({ where: { no: insp.no } })).findings === "IGBT and driver board shorted" && (await prisma.assetEvent.findFirstOrThrow({ where: { sourceDocNo: insp.no, type: "INSPECTED" } })).summary === "overload", "INTH: the findings are corrected, the machine's timeline follows");
  await refused(() => amendInspection({ no: insp.no, actorCode: md.code, findings: " " }), /REPORT_NEEDS_FINDINGS/, "INTH: the findings cannot be emptied");
  // 朱总 2026-11-30: 同一个 ERTH 只能有一个 INTH — a second one is refused, what is found later goes into the one that stands
  await refused(() => createInspection({ serviceOrderNo: o.no, assetCode: a.code, engineerCode: md.code, findings: "second look", probableCause: "x", conditions: "bench", recommendation: "y" }), new RegExp(`INTH_EXISTS:${insp.no}`), "a second INTH for the same machine on the same order is refused, and the error names the one that stands");
  await refused(() => createInspection({ serviceOrderNo: o.no, assetCode: a.code, engineerCode: md.code, findings: "second look", draft: true }), /INTH_EXISTS/, "…not even as a draft");
  assert((await standingInspection((await prisma.asset.findUniqueOrThrow({ where: { code: a.code } })).id, o.id)) === insp.no, "the form is told which INTH stands, so it opens that one");
  const more = await amendInspection({ no: insp.no, actorCode: md.code, findings: "IGBT and driver board shorted", probableCause: "overload", conditions: "bench", recommendation: "replace module", needs: [{ kind: "PART", description: "IGBT module", qty: 1, unit: "pcs" }, { kind: "PART", description: "driver board", qty: 1, unit: "pcs" }, { kind: "LABOUR", description: "rework", qty: 3, unit: "h" }] });
  assert(more.needsChanged && ((await prisma.inspection.findUniqueOrThrow({ where: { no: insp.no } })).needs as unknown[]).length === 3, "what is found later is added to it: the parts and hours list now has 3 lines");
  const needLog = await prisma.auditLog.findFirstOrThrow({ where: { action: "REPORT_AMENDED", target: insp.no }, orderBy: { at: "desc" } });
  assert(JSON.stringify(needLog.detail).includes("driver board"), "…and the log keeps the old and the new list");
  assert(!(await amendInspection({ no: insp.no, actorCode: md.code, findings: "IGBT and driver board shorted", probableCause: "overload", conditions: "bench", recommendation: "replace module", needs: [{ kind: "PART", description: "IGBT module", qty: 1, unit: "pcs" }, { kind: "PART", description: "driver board", qty: 1, unit: "pcs" }, { kind: "LABOUR", description: "rework", qty: 3, unit: "h" }] })).needsChanged, "saving the same list again changes nothing");
  if ((await prisma.serviceOrder.findUniqueOrThrow({ where: { no: o.no } })).status !== "QUOTE_PENDING") await advanceServiceOrder(o.no, "QUOTE_PENDING", md.code);
  await confirmCustomerPo({ no: o.no, actorCode: md.code, customerRef: `PO-${stamp}`, poLines: await poLinesFromQuote(o.no) });
  const job = await createRepairJob({ serviceOrderNo: o.no, assetCode: a.code, engineerCode: md.code, kind: "REPAIR", location: "WORKSHOP", confirmedFault: "IGBT", rootCause: "overload", workPerformed: "replaced the module", startedAt: new Date(Date.now() - 3600e3), finishedAt: new Date(), tests: [{ test: "run", criterion: "ok", result: "ok", pass: true }], testVideo: video, partsSkipReason: "cleaned, module kept" });
  await advanceServiceOrder(o.no, "ACCEPTANCE_PENDING", md.code);
  const tests = [{ test: "run", criterion: "50 Hz", result: "3.1 A", pass: true }];
  await amendRepairJob({ no: job.no, actorCode: md.code, confirmedFault: "IGBT", rootCause: "overload and blocked fan", workPerformed: "replaced the module, cleaned the fan", tests, testVideo: video, laborHours: 3 });
  const j2 = await prisma.repairJob.findUniqueOrThrow({ where: { no: job.no } });
  assert(j2.rootCause === "overload and blocked fan" && Number(j2.laborHours) === 3 && j2.finishedAt?.getTime() === job.finishedAt?.getTime() && j2.no === job.no, "RPTH: cause, work and hours corrected — same number, same finish time");
  assert((await prisma.assetEvent.findFirstOrThrow({ where: { sourceDocNo: job.no, type: "REPAIRED" } })).summary === "overload and blocked fan", "…and the machine's timeline says the same");
  const log = await prisma.auditLog.findFirstOrThrow({ where: { target: job.no, action: "REPORT_AMENDED" }, orderBy: { at: "desc" } });
  assert(JSON.stringify((log.detail as { changed: Record<string, unknown[]> }).changed.rootCause) === JSON.stringify(["overload", "overload and blocked fan"]), "the log keeps the old and the new text");
  await refused(() => amendRepairJob({ no: job.no, actorCode: md.code, workPerformed: "x", tests, testVideo: "" }), /REPAIR_NEEDS_VIDEO/, "RPTH: the final test video cannot be taken off");
  await refused(() => amendRepairJob({ no: job.no, actorCode: md.code, workPerformed: "x", tests: [{ test: "run", result: "trip", pass: false }], testVideo: video }), /REPAIR_FAILED/, "RPTH: a failed test still stops it");
  await refused(() => amendRepairJob({ no: job.no, actorCode: fin.code, workPerformed: "x", tests, testVideo: video }), /REPORT_AMEND_ROLE/, "finance reads the report, an engineer or the MD changes it");
  const lock0 = await prisma.serviceOrder.findUniqueOrThrow({ where: { no: o.no }, select: { id: true, no: true, status: true, lockedAt: true } });
  assert((await editState(md, "RP", lock0)).editable && !(await editState(fin, "RP", lock0)).editable, "the form is editable for the MD, read-only for finance");

  console.log("3. 送货单不能重复开");
  const plan = await deliveryPlan(o.no);
  const all = Object.fromEntries(plan.lines.map((l) => [l.key, l.isService ? 0 : l.expected - l.deliveredBefore]));
  // 流程简化 第 5 步: the engineer's finished report already brought the DNTH (and the IVTH); a second one is refused all the same
  const auto = await prisma.deliveryNote.findFirst({ where: { serviceOrder: { no: o.no }, status: "ISSUED" } });
  assert(!!auto && (await deliveryDone(o.no))?.includes(auto.no), "the system issued the delivery note when the repair report was signed");
  const dn = auto!;
  assert((await deliveryDone(o.no))?.[0] === dn.no, `${dn.no} carries everything: the order is no longer offered for a delivery note`);
  await refused(() => issueDelivery({ serviceOrderNo: o.no, actorCode: md.code, deliverOn: new Date(), contactId: contact.id, delivered: all, overrideReason: "again" }), /DELIVERY_ALREADY/, "a second delivery note is refused — even with an override reason from the MD");
  await refused(() => amendReceiving({ no: erNo, actorCode: md.code, sender: "driver", items: [{ assetCode: a.code, accessories: "keypad × 1", condition: "dusty, cover cracked", fault: "no output" }] }), /ERTH_ACCESSORIES_ON_DN/, "ERTH: accessories already returned on the delivery note are not changed");

  console.log("4. after acceptance the papers are read-only");
  await signDelivery({ no: dn.no, actorCode: md.code, signedBy: "Khun Receiver" });
  await attachAcceptSheet({ orderNos: [o.no], actorCode: md.code, files: [{ name: "accept.pdf", url: "/api/uploads/probe-amend.pdf" }] });
  await recordAcceptance({ serviceOrderNo: o.no, actorCode: md.code, status: "ACCEPTED", deliverables: [{ deliverable: "runs" }], customerSignatory: "Khun Receiver" });
  await refused(() => amendRepairJob({ no: job.no, actorCode: md.code, workPerformed: "x", tests, testVideo: video }), /REPORT_LOCKED/, "RPTH locked");
  await refused(() => amendInspection({ no: insp.no, actorCode: md.code, findings: "x" }), /REPORT_LOCKED/, "INTH locked");
  await refused(() => amendReceiving({ no: erNo, actorCode: md.code, items: [] }), /REPORT_LOCKED/, "ERTH locked");
  const lock1 = await prisma.serviceOrder.findUniqueOrThrow({ where: { no: o.no }, select: { id: true, no: true, status: true, lockedAt: true } });
  assert((await editState(md, "RP", lock1)).why === "reportLocked", "the form says why: the order is accepted");
  console.log("5. 设备再次进厂: a new ERTH brings a new INTH (a machine with no order)");
  const b = await onboardAsset({ createdByEmployeeCode: md.code, type: "VFD", serialNumber: `AMD-B-${Date.now()}`, modelId: model.id, customerId: customer.id, origin: "TAKEOVER" });
  await receiveEquipment({ assetCode: b.code, actorCode: md.code, sender: "driver", condition: "ok", fault: "trips", serialChecked: true });
  const b1 = await createInspection({ assetCode: b.code, engineerCode: md.code, findings: "fan stuck", probableCause: "dust", conditions: "bench", recommendation: "clean" });
  await refused(() => createInspection({ assetCode: b.code, engineerCode: md.code, findings: "again", probableCause: "dust", conditions: "bench", recommendation: "clean" }), new RegExp(`INTH_EXISTS:${b1.no}`), "one ERTH, one INTH — also for a machine that has no order yet");
  await new Promise((r) => setTimeout(r, 30));
  await receiveEquipment({ assetCode: b.code, actorCode: md.code, sender: "driver", condition: "ok", fault: "trips again", serialChecked: true });
  const b2 = await createInspection({ assetCode: b.code, engineerCode: md.code, findings: "capacitor swollen", probableCause: "age", conditions: "bench", recommendation: "replace" });
  assert(b2.no !== b1.no, `the machine came in again: its new ERTH gets its own INTH ${b2.no}`);
  console.log(`\nAMEND PASSED — ${o.no} · ${erNo} · ${insp.no} · ${job.no} · ${dn.no}`);
  process.exit(0);
}
main().catch((e) => { console.error(e); process.exit(1); });
