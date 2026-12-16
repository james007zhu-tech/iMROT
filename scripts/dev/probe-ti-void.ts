/**
 * TITH void against a real database (decision 2026-11-08: anyone requests, only the MD decides):
 * issue TITH + IVTH → engineer requests void → MD rejects (nothing changes) → requests again → MD approves →
 * TITH voided (number kept), IVTH cancelled, payment on it refused, a new TITH + IVTH can be issued →
 * a TITH with payments cannot be voided.
 *   npx tsx scripts/dev/probe-ti-void.ts
 */
import { buildCashPlan } from "../../src/server/cash-plan";
import { localIso } from "../../src/lib/dates";
import { invoiceState, outstandingOf } from "../../src/server/to";
import { issueTaxInvoice } from "./_probe";
import { prisma } from "../../src/lib/db";
import { onboardAsset } from "../../src/server/alm";
import { createServiceOrder } from "../../src/server/slm";

import { decideReceiptVoid, decideTaxInvoiceVoid, issueCreditNote, issueInvoice, requestReceiptVoid, requestTaxInvoiceVoid, voidCreditNote } from "../../src/server/to";
import { recordPayment } from "./_probe";
import { createEmployee } from "../../src/server/opd";
import { allocateNumber } from "../../src/lib/numbering-db";
import { setQuoteLines } from "./_probe";

const assert = (c: unknown, m: string) => { if (!c) throw new Error(`TI VOID FAIL: ${m}`); console.log("  ok  " + m); };
const refused = async (fn: () => Promise<unknown>, re: RegExp, m: string) => { try { await fn(); assert(false, m); } catch (e) { assert(re.test((e as Error).message), `${m} (${(e as Error).message.split("\n")[0]})`); } };

async function main() {
  const md = await prisma.employee.findUniqueOrThrow({ where: { code: "ECTH26001" } });
  const entity = await prisma.legalEntity.findUniqueOrThrow({ where: { countryCode: "TH" } });
  const stamp = Date.now().toString().slice(-6);
  const eng = await createEmployee({ actorCode: md.code, entityCode: "DCiT", name: `Void Probe Eng ${stamp}`, role: "FINANCE", email: `void${stamp}@dcit.test`, password: "probe123" });
  const customer = await prisma.$transaction(async (tx) => {
    const code = await allocateNumber(tx, { prefix: "C", createdByEmployeeCode: md.code, entityId: entity.id });
    return tx.customer.create({ data: { code, entityId: entity.id, name: `Void Probe Co ${stamp}`, taxId: `01055${Date.now().toString().slice(-8)}`, branchCode: "00000", paymentTermDays: 30 } });
  });
  const model = await prisma.model.findFirstOrThrow();
  const vfd = await onboardAsset({ createdByEmployeeCode: md.code, type: "VFD", serialNumber: `VOID-${stamp}`, modelId: model.id, customerId: customer.id, origin: "TAKEOVER" });
  const o = await createServiceOrder({ createdByEmployeeCode: md.code, customerId: customer.id, assetCodes: [vfd.code], mode: "REPAIR", kind: "REPAIR", reportedSymptom: "void probe" });
  await setQuoteLines({ serviceOrderNo: o.no, actorCode: md.code, lines: [{ assetCode: vfd.code, description: "Repair", descriptionLocal: "ซ่อม", qty: 1, unitPrice: 10000 }] });
  await prisma.serviceOrder.update({ where: { no: o.no }, data: { status: "ACCEPTED" } }); // shortcut: the acceptance chain is covered by smoke
  const lines = [{ descriptionLocal: "ซ่อม", descriptionEn: "Repair", qty: 1, unitPrice: 10000 }];

  console.log("0. 开票前成本认可 (2026-11-18)");
  const { issueTaxInvoice: rawIssue, recordPayment: rawPay } = await import("../../src/server/to");
  const { confirmOrderCost, orderCost } = await import("../../src/server/job-cost");
  await refused(() => rawIssue({ serviceOrderNo: o.no, actorCode: md.code, lines }), /ACCEPT_EVIDENCE_MISSING/, "v5 P1-11: an accepted repair order without the customer's signed sheet is not invoiced");
  await prisma.serviceOrder.update({ where: { id: o.id }, data: { acceptSheet: { sheetId: "probe", files: [{ name: "probe-signed.pdf", url: "/uploads/probe-signed.pdf" }], by: md.code, at: new Date().toISOString(), orders: [o.no] } } });
  await refused(() => rawIssue({ serviceOrderNo: o.no, actorCode: md.code, lines }), /COST_NOT_CONFIRMED/, "no tax invoice before finance or the MD recognised the real cost");
  const sp = await prisma.employee.create({ data: { code: `ETH97${String(Date.now()).slice(-5)}`, name: "TEST probe sales", role: "SALES", entityId: entity.id, joinedAt: new Date("2030-01-01") } });
  await refused(() => confirmOrderCost({ no: o.no, actorCode: sp.code }), /COST_FINANCE_MD/, "Sales cannot recognise the cost");
  const job = await prisma.repairJob.create({ data: { no: `TEST-RPTH${Date.now()}`, serviceOrderId: o.id, assetId: vfd.id, engineerId: md.id, kind: "REPAIR", laborHours: 3 } });
  const c0 = await orderCost(o.id);
  assert(c0.hours === 3 && c0.labour.length === 1 && c0.labour[0].ref === job.no, `the hours come from the report: ${c0.hours} h on ${c0.labour[0]?.ref}`);
  await refused(() => confirmOrderCost({ no: o.no, actorCode: md.code }), /COST_GAPS_NEED_NOTE|COST_/, "a gap in the system data (no salary on file) needs a written reason");
  await confirmOrderCost({ no: o.no, actorCode: md.code, note: "probe: no salary record" });
  await prisma.repairJob.update({ where: { id: job.id }, data: { laborHours: 5 } });
  const sal = await prisma.salaryRecord.findFirst({ where: { employeeId: md.id } });
  if (sal) await refused(() => rawIssue({ serviceOrderNo: o.no, actorCode: md.code, lines }), /COST_CHANGED/, "hours changed after the recognition → recognise again");
  else console.log("  · (no salary record for the probe engineer: the changed-cost check is skipped)");
  console.log("0b. 手动汇率: 2 % 以内直接生效, 超过要 MD 批 (v5 P1-2)");
  { const { overrideDocRate, decideDocRate, bocFor } = await import("../../src/server/fx");
    const boc = await bocFor("THB");
    if (!boc) console.log("  · (no BoC rate for THB on this database: skipped)");
    else {
      const r1 = await overrideDocRate({ kind: "order", no: o.no, actorCode: md.code, rateToCny: Math.round(boc.rate * 1.015 * 1e8) / 1e8, reason: "probe" });
      const a1 = await prisma.serviceOrder.findUniqueOrThrow({ where: { id: o.id } });
      assert(r1 === "saved" && a1.fxSource === "MANUAL" && !a1.fxPending, "1.5 % off the BoC rate: takes effect at once, nothing for the MD");
      const r2 = await overrideDocRate({ kind: "order", no: o.no, actorCode: md.code, rateToCny: Math.round(boc.rate * 1.03 * 1e8) / 1e8, reason: "probe" });
      const a2 = await prisma.serviceOrder.findUniqueOrThrow({ where: { id: o.id } });
      assert(r2 === "pending" && !!a2.fxPending && Number(a2.fxRateToCny) === Number(a1.fxRateToCny), "3 % off: waits for the MD, the order keeps its rate");
      await refused(() => rawIssue({ serviceOrderNo: o.no, actorCode: md.code, lines }), /FX_WAITS_MD/, "no tax invoice while the rate waits for the MD");
      await refused(() => decideDocRate({ no: o.no, actorCode: sp.code, approve: true }), /MD_ONLY/, "only the MD decides on the rate");
      await decideDocRate({ no: o.no, actorCode: md.code, approve: true });
      const a3 = await prisma.serviceOrder.findUniqueOrThrow({ where: { id: o.id } });
      assert(!a3.fxPending && Math.abs(Number(a3.fxRateToCny) - boc.rate * 1.03) < 1e-6, "approved: the rate is the order's");
    } }
  console.log("1. first TITH + IVTH");
  const ti1 = await issueTaxInvoice({ serviceOrderNo: o.no, actorCode: md.code, lines });
  const iv1 = await issueInvoice({ serviceOrderNo: o.no, actorCode: md.code, taxInvoiceNo: ti1.no });
  assert(ti1.voidStatus === "NONE" && !ti1.voidedAt, `${ti1.no} valid`);
  await refused(() => issueTaxInvoice({ serviceOrderNo: o.no, actorCode: md.code, lines }), /TI_EXISTS/, "a second TITH while one is valid is refused");

  console.log("2. request → MD rejects");
  await refused(() => requestTaxInvoiceVoid({ taxInvoiceNo: ti1.no, actorCode: eng.code, reason: "  " }), /VOID_REASON_REQUIRED/, "a reason is required");
  await requestTaxInvoiceVoid({ taxInvoiceNo: ti1.no, actorCode: eng.code, reason: "wrong branch code" });
  await refused(() => requestTaxInvoiceVoid({ taxInvoiceNo: ti1.no, actorCode: eng.code, reason: "again" }), /TI_VOID_PENDING/, "no second request while one is pending");
  await refused(() => decideTaxInvoiceVoid({ taxInvoiceNo: ti1.no, actorCode: eng.code, decision: "APPROVED" }), /MD_ONLY/, "only the MD decides");
  const rejected = await decideTaxInvoiceVoid({ taxInvoiceNo: ti1.no, actorCode: md.code, decision: "REJECTED", note: "branch is right" });
  assert(rejected.voidStatus === "REJECTED" && !rejected.voidedAt, "rejected: still valid, decision noted");
  assert(!(await prisma.invoice.findUniqueOrThrow({ where: { no: iv1.no } })).cancelledAt, "IVTH untouched after a rejection");

  console.log("3. request again → MD approves");
  await requestTaxInvoiceVoid({ taxInvoiceNo: ti1.no, actorCode: eng.code, reason: "customer name misspelt" });
  const voided = await decideTaxInvoiceVoid({ taxInvoiceNo: ti1.no, actorCode: md.code, decision: "APPROVED", note: "re-issue" });
  assert(voided.voidedAt && voided.voidStatus === "APPROVED" && voided.voidReason === "customer name misspelt", `${ti1.no} voided with the request reason`);
  const cancelled = await prisma.invoice.findUniqueOrThrow({ where: { no: iv1.no } });
  assert(cancelled.cancelledAt && /voided/.test(cancelled.cancelReason ?? ""), `${iv1.no} cancelled with the void`);
  await refused(() => recordPayment({ invoiceNo: iv1.no, actorCode: md.code, paidAt: new Date(), paidAmount: 10700, whtAmount: 0 } as never), /INVOICE_CANCELLED/, "no payment on a cancelled IVTH");
  assert((await prisma.auditLog.count({ where: { target: ti1.no, action: { in: ["TI_VOID_REQUEST", "TI_VOID_REJECT", "TI_VOID_APPROVE"] } } })) === 4, "two requests and two decisions audited");
  assert((await prisma.taxInvoice.count({ where: { no: ti1.no } })) === 1, "the voided number is kept");
  assert((await prisma.serviceOrder.findUniqueOrThrow({ where: { no: o.no } })).status === "ACCEPTED", "with no live tax invoice the order is \"accepted, not invoiced\" again (P1-22)");

  console.log("4. re-issue after the void");
  const ti2 = await issueTaxInvoice({ serviceOrderNo: o.no, actorCode: md.code, lines });
  const iv2 = await issueInvoice({ serviceOrderNo: o.no, actorCode: md.code, taxInvoiceNo: ti2.no });
  assert(ti2.no !== ti1.no && !ti2.voidedAt, `new TITH ${ti2.no} issued after the void`);
  // TEST 号段 (朱总 2026-11-15): before go-live every money document is TEST-…, on its own counter, outside the tax invoice book
  assert(!process.env.LIVE_NUMBERS && [ti1.no, iv1.no, ti2.no, iv2.no].every((n) => n.startsWith("TEST-")) && ti2.seq === null && ti2.bookNo === null, `test series: ${ti1.no}, ${iv2.no}, no page in the book`);
  assert((await prisma.docSequence.count({ where: { prefix: "TEST-TI" } })) > 0, "the TEST- counter is its own row: real TITH numbers are untouched");
  const stillInvoiced = await prisma.serviceOrder.findUniqueOrThrow({ where: { no: o.no } });
  assert(stillInvoiced.status === "INVOICED", "order is INVOICED again");
  assert((await prisma.invoice.count({ where: { taxInvoice: { no: ti2.no }, cancelledAt: null } })) === 1, "the tax invoice brought exactly one IVTH with it (issueInvoice afterwards answers with the same one)");

  console.log("4a. 开票即结算: the cost is frozen");
  await refused(() => confirmOrderCost({ no: o.no, actorCode: md.code, note: "again" }), /ORDER_SETTLED/, "the recognised cost cannot be redone on an invoiced order");
  const { fileExpense } = await import("../../src/server/expense");
  await refused(() => fileExpense({ actorCode: md.code, serviceOrderNo: o.no, category: "TRAVEL", description: "TEST probe", amount: 10, currency: "THB", spentOn: new Date(), receipts: [] } as never), /ORDER_SETTLED/, "no expense is booked to an invoiced order");
  console.log("4b. 收款三步、两人 (2026-11-18)");
  const { requestReceipt, decideReceipt, confirmReceipt, withdrawReceipt } = await import("../../src/server/collect");
  const fin = await prisma.employee.create({ data: { code: `ETH96${String(Date.now()).slice(-5)}`, name: "TEST probe fin", role: "FINANCE", entityId: entity.id, joinedAt: new Date("2030-01-01") } });
  await refused(() => rawPay({ invoiceNo: iv2.no, actorCode: fin.code, paidAt: new Date(), paidAmount: 1, whtAmount: 0 } as never), /RC_THREE_STEPS/, "a receipt cannot be written in one step");
  await refused(() => requestReceipt({ invoiceNo: iv2.no, actorCode: md.code, account: "CASH", cashAmount: 1, receivedOn: new Date() }), /FINANCE_COLLECTS/, "finance starts a receipt, not the MD");
  await refused(() => requestReceipt({ invoiceNo: iv2.no, actorCode: fin.code, account: "", cashAmount: 1, receivedOn: new Date() }), /PAY_ACCOUNT_REQUIRED/, "no account, no request");
  await refused(() => requestReceipt({ invoiceNo: iv2.no, actorCode: fin.code, account: "CASH", cashAmount: 99999999, receivedOn: new Date() }), /RC_OVER/, "more than what is open is refused");
  const one = await requestReceipt({ invoiceNo: iv2.no, actorCode: fin.code, account: "CASH", cashAmount: 1, receivedOn: new Date() });
  await refused(() => confirmReceipt({ id: one.id, actorCode: fin.code, bankRef: "x", slip: [{ name: "s", url: "/uploads/s.jpg" }] }), /RC_NEEDS_MD/, "1 baht also waits for the MD");
  await refused(() => decideReceipt({ id: one.id, actorCode: fin.code, approve: true }), /MD_ONLY/, "finance cannot approve its own request");
  await decideReceipt({ id: one.id, actorCode: md.code, approve: true });
  await refused(() => confirmReceipt({ id: one.id, actorCode: fin.code, bankRef: "x", slip: [] }), /PAY_SLIP_REQUIRED/, "no bank slip, not received");
  await refused(() => confirmReceipt({ id: one.id, actorCode: fin.code, bankRef: " ", slip: [{ name: "s", url: "/uploads/s.jpg" }] }), /PAY_REF_REQUIRED/, "no transfer reference, not received");
  assert((await prisma.receipt.count({ where: { invoice: { no: iv2.no } } })) === 0 && Number((await prisma.invoice.findUniqueOrThrow({ where: { no: iv2.no } })).paidAmount ?? 0) === 0, "nothing is counted as received before the confirmation");
  await withdrawReceipt({ id: one.id, actorCode: fin.code });
  { const { bocFor } = await import("../../src/server/fx"); const { decideReceiptRate } = await import("../../src/server/collect");
    const boc = await bocFor("THB");
    if (boc) {
      await refused(() => requestReceipt({ invoiceNo: iv2.no, actorCode: fin.code, account: "CASH", cashAmount: 1, receivedOn: new Date(), fxRate: boc.rate * 1.05 }), /FX_REASON_REQUIRED/, "a changed receipt rate needs a reason");
      const q = await requestReceipt({ invoiceNo: iv2.no, actorCode: fin.code, account: "CASH", cashAmount: 1, receivedOn: new Date(), fxRate: boc.rate * 1.05, fxReason: "probe" });
      await refused(() => decideReceipt({ id: q.id, actorCode: md.code, approve: true }), /RC_FX_WAITS_MD/, "5 % off: the rate is approved first, as a step of its own");
      await decideReceiptRate({ id: q.id, actorCode: md.code, approve: true });
      await decideReceipt({ id: q.id, actorCode: md.code, approve: true });
      await withdrawReceipt({ id: q.id, actorCode: fin.code });
      console.log("  ok receipt rate 5 % off: MD approves the rate, then the receipt");
    } }
  console.log("5. receipt: void asked, MD approves → the money is owed again");
  const p1 = await recordPayment({ invoiceNo: iv2.no, actorCode: md.code, paidAt: new Date(), paidAmount: 4000, whtAmount: 0 } as never);
  // 部分收款 (需求清单 v3 P0-16): 4,000 of 10,700 received — the invoice is not "paid", 6,700 is still owed, everywhere
  const part = await prisma.invoice.findUniqueOrThrow({ where: { no: iv2.no } });
  assert(part.paidAt === null && invoiceState(part) === "PARTIAL" && outstandingOf(part) === 6700, `after 4,000: state ${invoiceState(part)}, 未收 ${outstandingOf(part)}, paidAt empty`);
  const month = localIso(part.dueAt ?? new Date())!.slice(0, 7);
  const planLine = (await buildCashPlan(o.entityId, month)).lines.find((l) => l.what === iv2.no);
  assert(planLine?.amount === 6700, `the cash plan of ${month} still expects 6,700 (${planLine?.amount})`);
  const aging = (await prisma.invoice.findMany({ where: { cancelledAt: null, paidAt: null, no: iv2.no } })).length;
  assert(aging === 1, "it is still in the receivables (paidAt empty)");
  const p2 = await recordPayment({ invoiceNo: iv2.no, actorCode: md.code, paidAt: new Date(), paidAmount: 6400, whtAmount: 300 } as never);
  assert(!!(await prisma.invoice.findUniqueOrThrow({ where: { no: iv2.no } })).paidAt, "received in full: now it is paid");
  assert(p1.receiptNo.startsWith("TEST-RCTH") && p2.settled, `two receipts ${p1.receiptNo}, ${p2.receiptNo}; settled`);
  await refused(() => recordPayment({ invoiceNo: iv2.no, actorCode: md.code, paidAt: new Date(), paidAmount: 0, whtAmount: 0 } as never), /PAYMENT_NEEDS_AMOUNT/, "a payment of nothing is refused");
  await requestReceiptVoid({ receiptNo: p2.receiptNo, actorCode: eng.code, reason: "booked on the wrong invoice" });
  await refused(() => decideReceiptVoid({ receiptNo: p2.receiptNo, actorCode: eng.code, decision: "APPROVED" }), /MD_ONLY/, "only the MD voids a receipt");
  await decideReceiptVoid({ receiptNo: p2.receiptNo, actorCode: md.code, decision: "APPROVED" });
  const afterRc = await prisma.invoice.findUniqueOrThrow({ where: { no: iv2.no } });
  assert(afterRc.paidAt === null, "and it is unpaid again");
  assert(Number(afterRc.paidAmount) === 4000 && Number(afterRc.whtAmount) === 0, `receivable back to 10,700 − 4,000 (paid ${afterRc.paidAmount}, WHT ${afterRc.whtAmount})`);
  assert(!!(await prisma.receipt.findUniqueOrThrow({ where: { no: p2.receiptNo } })).voidedAt, "the receipt number is kept, marked void");

  console.log("6. credit note lowers the receivable");
  await refused(() => issueCreditNote({ taxInvoiceNo: ti2.no, actorCode: md.code, reason: "x", subtotal: 10001 }), /CREDIT_EXCEEDS_TI/, "not more than the tax invoice");
  const cn = await issueCreditNote({ taxInvoiceNo: ti2.no, actorCode: eng.code, reason: "price corrected", subtotal: 1000 });
  const afterCn = await prisma.invoice.findUniqueOrThrow({ where: { no: iv2.no } });
  assert(cn.no.startsWith("TEST-CNTH") && Number(cn.total) === 1070 && Number(afterCn.amountDue) === 9630, `${cn.no}: 1,000 + VAT 70 → amount due 9,630`);
  await refused(() => voidCreditNote({ no: cn.no, actorCode: eng.code, reason: "x" }), /MD_ONLY/, "only the MD voids a credit note");
  await voidCreditNote({ no: cn.no, actorCode: md.code, reason: "entered twice" });
  assert(Number((await prisma.invoice.findUniqueOrThrow({ where: { no: iv2.no } })).amountDue) === 10700, "voiding the credit note puts 1,070 back");

  console.log("7. a TITH with money on it can be voided: receivable and receipts go back with it");
  await requestTaxInvoiceVoid({ taxInvoiceNo: ti2.no, actorCode: eng.code, reason: "wrong buyer" });
  await decideTaxInvoiceVoid({ taxInvoiceNo: ti2.no, actorCode: md.code, decision: "APPROVED" });
  const gone = await prisma.invoice.findUniqueOrThrow({ where: { no: iv2.no }, include: { receipts: true } });
  assert(!!gone.cancelledAt && gone.paidAmount === null && gone.receipts.every((r) => r.voidedAt), "IVTH cancelled, nothing counted as received, both receipts void");
  const ti3 = await issueTaxInvoice({ serviceOrderNo: o.no, actorCode: md.code, lines });
  assert(!ti3.voidedAt, `a new one can be issued: ${ti3.no}`);

  console.log(`\nTI VOID PASSED — ${ti1.no} voided, ${ti2.no} re-issued`);
}
main().catch((e) => { console.error(e); process.exit(1); }).finally(() => prisma.$disconnect());
