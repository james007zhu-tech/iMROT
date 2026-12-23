/**
 * 简易维修 (朱总 2026-11-29): ERTH → INTH → QTTH → 客户已同意 (one click, no PO number) → RPTH → the customer's pick-up
 * signature on the repair report (no DNTH, no separate acceptance sheet) → IVTH → TITH → 回款底单 → RCTH.
 * And the full route (a customer PO) still asks for the DNTH.
 *   npx tsx scripts/dev/probe-simple-repair.ts
 */
import { prisma } from "../../src/lib/db";
import { onboardAsset } from "../../src/server/alm";
import { createServiceOrder, advanceServiceOrder, confirmCustomerPo, poLinesFromQuote } from "../../src/server/slm";
import { attachAcceptSheet, createInspection, createRepairJob, missingForAcceptance, receiveEquipment, recordAcceptance } from "../../src/server/slm-docs";
import { confirmOrderCost } from "../../src/server/job-cost";
import { issueInvoiceFirst, issueTaxInvoice, withdrawInvoiceFirst } from "../../src/server/to";
import { requestReceipt } from "../../src/server/collect";
import { payAccounts } from "../../src/server/pay";
import { setQuoteLines } from "./_probe";
import { allocateNumber } from "../../src/lib/numbering-db";
import { chainOf } from "../../src/lib/doc-chain";
import { nextSteps } from "../../src/lib/order-steps";

const assert = (c: unknown, m: string) => { if (!c) throw new Error(`SIMPLE FAIL: ${m}`); console.log("  ok  " + m); };
const refused = async (f: () => Promise<unknown>, re: RegExp, m: string) => { try { await f(); } catch (e) { assert(re.test((e as Error).message), `${m} (${(e as Error).message.slice(0, 70)})`); return; } throw new Error(`SIMPLE FAIL: ${m} — was not refused`); };

async function main() {
  const md = await prisma.employee.findFirstOrThrow({ where: { role: "MD", active: true } });
  const fin = await prisma.employee.findFirstOrThrow({ where: { active: true, OR: [{ role: "FINANCE" }, { extraRoles: { has: "FINANCE" } }], NOT: { role: "MD" } } });
  const entity = await prisma.legalEntity.findUniqueOrThrow({ where: { countryCode: "TH" } });
  const stamp = Date.now().toString().slice(-6);
  const customer = await prisma.$transaction(async (tx) => {
    const code = await allocateNumber(tx, { prefix: "C", createdByEmployeeCode: md.code, entityId: entity.id });
    return tx.customer.create({ data: { code, entityId: entity.id, name: `Simple Probe ${stamp} Co.`, taxId: `01055${Date.now().toString().slice(-8)}`, branchCode: "00000", paymentTermDays: 30 } });
  });
  const model = await prisma.model.findFirstOrThrow();
  const mk = async (tag: string) => {
    const a = await onboardAsset({ createdByEmployeeCode: md.code, type: "VFD", serialNumber: `SMP-${tag}-${Date.now()}`, modelId: model.id, customerId: customer.id, origin: "TAKEOVER" });
    const o = await createServiceOrder({ createdByEmployeeCode: md.code, customerId: customer.id, assetCodes: [a.code], mode: "REPAIR", kind: "REPAIR", reportedSymptom: "no output" });
    await advanceServiceOrder(o.no, "ASSIGNED", md.code, undefined, md.code);
    await receiveEquipment({ serviceOrderNo: o.no, assetCode: a.code, actorCode: md.code, sender: "customer's driver", accessories: "keypad × 1" });
    await createInspection({ serviceOrderNo: o.no, assetCode: a.code, engineerCode: md.code, findings: "IGBT shorted", repairPlan: "repair", needs: [{ kind: "LABOUR" as const, description: "Repair labour", qty: 1, unit: "h", unitCost: 100 }] });
    await setQuoteLines({ serviceOrderNo: o.no, actorCode: md.code, lines: [{ assetCode: a.code, description: "Repair labour", descriptionLocal: "ค่าแรงซ่อม", qty: 1, unit: "job", unitPrice: 10000, unitCost: 2000 }] });
    if ((await prisma.serviceOrder.findUniqueOrThrow({ where: { no: o.no } })).status !== "QUOTE_PENDING") await advanceServiceOrder(o.no, "QUOTE_PENDING", md.code);
    return { a, o };
  };
  // the repair page moves the order on once the report is finished (repair/page.tsx)
  const job = async (no: string, code: string) => { await job0(no, code); await advanceServiceOrder(no, "ACCEPTANCE_PENDING", md.code); };
  const job0 = (no: string, code: string, video: string | undefined = "https://example.com/v/final-test", attachments?: { name: string; url: string }[]) => createRepairJob({ testVideo: video, attachments, serviceOrderNo: no, assetCode: code, engineerCode: md.code, kind: "REPAIR", location: "WORKSHOP", confirmedFault: "IGBT", workPerformed: "replaced the module", startedAt: new Date(Date.now() - 3600e3), finishedAt: new Date(), tests: [{ test: "run", criterion: "ok", result: "ok", pass: true }] });
  const get = (id: string) => prisma.serviceOrder.findUniqueOrThrow({ where: { id }, include: { invoices: true, taxInvoices: true, deliveries: true } });

  console.log("1. 客户已同意: one click, no PO number");
  const { a, o } = await mk("A");
  await confirmCustomerPo({ no: o.no, actorCode: md.code, poLines: [], agreed: true, note: "LINE" });
  // 流程简化 第 5 步 (2026-12-19): a new confirmation no longer takes the pick-up route (the DNTH and the IVTH are written by the system);
  // orders already on it keep it — this one is put on it by hand, as the orders confirmed before the change are
  assert(!(await get(o.id)).simpleFlow, "a new one-click confirmation is on the full route now");
  await prisma.serviceOrder.update({ where: { id: o.id }, data: { simpleFlow: true } });
  let r = await get(o.id);
  assert(r.status === "IN_PROGRESS" && r.simpleFlow && !r.customerRef && Array.isArray(r.poLines) && (r.poLines as unknown[]).length === 1, "the work starts: no PO number, the PO lines are the quote's, the order is on the simple route");
  assert((await prisma.auditLog.count({ where: { target: o.no, action: "PO_AGREED" } })) === 1, "who said the customer agreed is in the log");

  console.log("2. 最终测试视频: no finished repair report without it");
  await refused(() => job0(o.no, a.code, ""), /REPAIR_NEEDS_VIDEO/, "a repair report without the final test video is not finished");
  await refused(() => job0(o.no, a.code, "see the LINE group"), /REPAIR_VIDEO_LINK/, "a few words are not a link");
  assert((await prisma.repairJob.count({ where: { serviceOrderId: o.id, finishedAt: { not: null } } })) === 0, "nothing was finished by the refused tries");

  console.log("3. pick-up signature on the repair report: hand-over and acceptance in one, no DNTH");
  await job(o.no, a.code);
  assert((await prisma.repairJob.findFirstOrThrow({ where: { serviceOrderId: o.id } })).testVideo === "https://example.com/v/final-test", "with the link the report is finished and the link is on it");
  r = await get(o.id);
  assert(r.status === "ACCEPTANCE_PENDING", `the repair report moved the order on (${r.status})`);
  assert((await missingForAcceptance(o.no)).length === 0, "nothing is missing for the acceptance — the DNTH is not asked for");
  assert(nextSteps({ status: r.status, kind: r.kind, hasInspection: true, hasQuote: true, hasJob: true, jobFinished: true, workshop: true, deliveriesSigned: 0, deliveriesOpen: 0, invoicesUnpaid: 0, hasAcceptance: false, simple: true }).primary === "accept", "the next step is the pick-up signature, not a delivery note");
  assert(!chainOf("REPAIR", [], { simple: true }).some((x) => x.key === "DN"), "the document chain shows no DNTH");
  await prisma.customer.update({ where: { id: o.customerId }, data: { separateAcceptance: true } }); // 签收即验收 is the default (2026-12-18); this customer asks for its own acceptance
  await refused(() => recordAcceptance({ serviceOrderNo: o.no, actorCode: md.code, status: "ACCEPTED", deliverables: [{ deliverable: "runs" }], customerSignatory: "Khun A" }), /ACCEPT_NEEDS_SHEET/, "without the photo of the signed report there is no acceptance");
  await attachAcceptSheet({ orderNos: [o.no], actorCode: md.code, files: [{ name: "signed-report.jpg", url: "/api/uploads/probe-simple.jpg" }] });
  // 朱总 2026-12-23 "这个流程又无法触发到下一步了" (REPAIR → IN_SERVICE not allowed): the machine is still under REPAIR when the
  // customer signs — the acceptance carries it through ACCEPTANCE itself
  await prisma.asset.update({ where: { id: a.id }, data: { status: "REPAIR" } });
  await recordAcceptance({ serviceOrderNo: o.no, actorCode: md.code, status: "ACCEPTED", deliverables: [{ deliverable: "runs" }], customerSignatory: "Khun A" });
  assert((await prisma.asset.findUniqueOrThrow({ where: { id: a.id } })).status === "IN_SERVICE", "a machine still under REPAIR at the signature is accepted and ends IN_SERVICE");
  assert((await prisma.assetEvent.count({ where: { assetId: a.id, serviceOrderId: o.id, type: "ACCEPTED" } })) === 1, "its timeline has the acceptance");
  r = await get(o.id);
  assert(r.status === "ACCEPTED" && !!r.lockedAt && r.deliveries.length === 0, "accepted and locked, with no delivery note on the order");
  assert((await prisma.assetEvent.count({ where: { assetId: a.id, serviceOrderId: o.id, type: "DELIVERED" } })) === 1, "the machine's timeline shows it handed back to the customer");

  console.log("3. IVTH first, then the TITH, then the money");
  await confirmOrderCost({ no: o.no, actorCode: md.code, note: "probe" });
  const iv = await issueInvoiceFirst({ serviceOrderNo: o.no, actorCode: fin.code });
  r = await get(o.id);
  assert(r.status === "INVOICED" && Number(iv.amountDue) === 10700 && !iv.taxInvoiceId && r.taxInvoices.length === 0, `${iv.no} for 10,700.00 (VAT included), no tax invoice yet; the order is invoiced`);
  await refused(() => issueInvoiceFirst({ serviceOrderNo: o.no, actorCode: fin.code }), /IV_EXISTS/, "no second IVTH");
  const acct = (await payAccounts(entity.id))[0];
  if (acct) await refused(() => requestReceipt({ invoiceNo: iv.no, actorCode: fin.code, account: acct.id, cashAmount: 10700, receivedOn: new Date() }), /RC_NEEDS_TI/, "no receipt before the tax invoice");
  await refused(() => advanceServiceOrder(o.no, "CLOSED", md.code), /CLOSE_NEEDS_TI/, "the order is not closed without its tax invoice");
  await refused(() => withdrawInvoiceFirst({ invoiceNo: iv.no, actorCode: fin.code, reason: "wrong" }), /MD_ONLY/, "finance cannot withdraw the IVTH — the MD does");
  const ti = await issueTaxInvoice({ serviceOrderNo: o.no, actorCode: fin.code });
  const iv2 = await prisma.invoice.findUniqueOrThrow({ where: { no: iv.no } });
  assert(Number(ti.total) === 10700 && iv2.taxInvoiceId === ti.id && (await prisma.invoice.count({ where: { serviceOrderId: o.id } })) === 1, `${ti.no} takes ${iv.no} as its receivable — still one IVTH, 10,700.00`);
  if (acct) { const rq = await requestReceipt({ invoiceNo: iv.no, actorCode: fin.code, account: acct.id, cashAmount: 10700, receivedOn: new Date() }); assert(rq.status === "REQUESTED", "with the tax invoice the receipt can be asked for (then the MD, then the bank slip)"); }
  await refused(() => withdrawInvoiceFirst({ invoiceNo: iv.no, actorCode: md.code, reason: "wrong" }), /IV_HAS_TI/, "an IVTH with a tax invoice is not withdrawn — the tax invoice is voided instead");

  console.log("4. an IVTH issued by mistake: the MD withdraws it, the order is 'accepted, not invoiced' again");
  const { a: b, o: p } = await mk("B");
  await confirmCustomerPo({ no: p.no, actorCode: md.code, poLines: [], agreed: true });
  await prisma.serviceOrder.update({ where: { id: p.id }, data: { simpleFlow: true } });
  await job0(p.no, b.code, "", [{ name: "final-run.mp4", url: "/api/uploads/probe-final-run.mp4" }]); await advanceServiceOrder(p.no, "ACCEPTANCE_PENDING", md.code);
  assert(true, "a video file attached to the report stands in for the link");
  await attachAcceptSheet({ orderNos: [p.no], actorCode: md.code, files: [{ name: "signed.jpg", url: "/api/uploads/probe-simple2.jpg" }] });
  await recordAcceptance({ serviceOrderNo: p.no, actorCode: md.code, status: "ACCEPTED", deliverables: [{ deliverable: "runs" }], customerSignatory: "Khun B" });
  await confirmOrderCost({ no: p.no, actorCode: md.code, note: "probe" });
  const ivb = await issueInvoiceFirst({ serviceOrderNo: p.no, actorCode: fin.code });
  await withdrawInvoiceFirst({ invoiceNo: ivb.no, actorCode: md.code, reason: "billed too early" });
  r = await get(p.id);
  assert(r.status === "ACCEPTED" && r.invoices.every((i) => i.cancelledAt), `${ivb.no} withdrawn, the order is accepted again`);
  const ivc = await issueInvoiceFirst({ serviceOrderNo: p.no, actorCode: fin.code });
  assert(ivc.no !== ivb.no, `a new IVTH can be issued (${ivc.no})`);

  console.log("5. the full route: a customer PO keeps the DNTH");
  const { a: c, o: q } = await mk("C");
  await confirmCustomerPo({ no: q.no, actorCode: md.code, customerRef: `PO-${stamp}`, poLines: await poLinesFromQuote(q.no) });
  await job(q.no, c.code);
  r = await get(q.id);
  assert(!r.simpleFlow && (await missingForAcceptance(q.no)).includes("DNTH"), "with a customer PO the order is on the full route: the DNTH is still required");
  const proj = await createServiceOrder({ createdByEmployeeCode: md.code, customerId: customer.id, mode: "SERVICE_CONSULTING", requestLines: [{ description: "Service", qty: 1 }] });
  await setQuoteLines({ serviceOrderNo: proj.no, actorCode: md.code, lines: [{ description: "Service", descriptionLocal: "บริการ", qty: 1, unit: "lot", unitPrice: 1000, unitCost: 100 }] });
  await refused(() => confirmCustomerPo({ no: proj.no, actorCode: md.code, poLines: [], agreed: true }), /SIMPLE_NOT_FOR_MODE/, "only a repair order starts on the customer's word");
  console.log(`\nSIMPLE REPAIR PASSED — ${o.no}`);
  process.exit(0);
}
main().catch((e) => { console.error(e); process.exit(1); });
