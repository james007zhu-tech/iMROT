/**
 * 丝滑流程重构 · 规则对齐 (朱总 2026-12-18) against a real database:
 *  1. 签收即验收: no signed acceptance sheet needed — unless the customer asks for an acceptance of its own
 *  2. the tax invoice does not wait for the cost; the close does
 *  3. 收款一步登记: finance registers with the bank slip → RCTH at once, no MD; Sales may report, finance completes
 *  4. 合作维修: missing papers do not stop the acceptance
 *  5. 硅基员工不登录网页
 *   npx tsx scripts/dev/probe-smooth-rules.ts
 */
import { prisma } from "../../src/lib/db";
import { onboardAsset } from "../../src/server/alm";
import { advanceServiceOrder, createServiceOrder } from "../../src/server/slm";
import { setQuoteLines } from "./_probe";
import { createEmployee } from "../../src/server/opd";
import { allocateNumber } from "../../src/lib/numbering-db";
import { issueInvoiceFirst, issueTaxInvoice } from "../../src/server/to";
import { confirmOrderCost } from "../../src/server/job-cost";
import { acceptEvidence, recordAcceptance } from "../../src/server/slm-docs";
import { confirmReceipt, receiveNow, requestReceipt } from "../../src/server/collect";
import { issueResetLink } from "../../src/server/password-reset";

const assert = (c: unknown, m: string) => { if (!c) throw new Error(`SMOOTH FAIL: ${m}`); console.log("  ok  " + m); };
const refused = async (fn: () => Promise<unknown>, re: RegExp, m: string) => { try { await fn(); assert(false, m); } catch (e) { assert(re.test((e as Error).message), `${m} (${(e as Error).message.split("\n")[0].slice(0, 80)})`); } };
const slip = [{ name: "slip.jpg", url: "/uploads/probe-slip.jpg" }];

async function main() {
  const md = await prisma.employee.findUniqueOrThrow({ where: { code: "ECTH26001" } });
  const entity = await prisma.legalEntity.findUniqueOrThrow({ where: { countryCode: "TH" } });
  const stamp = Date.now().toString().slice(-6);
  const fin = await createEmployee({ actorCode: md.code, entityCode: "DCiT", name: `Smooth Fin ${stamp}`, role: "FINANCE", email: `smf${stamp}@dcit.test`, password: "probe123" });
  const sales = await createEmployee({ actorCode: md.code, entityCode: "DCiT", name: `Smooth Sales ${stamp}`, role: "SALES", email: `sms${stamp}@dcit.test`, password: "probe123" });
  const mkCustomer = (name: string, separate: boolean) => prisma.$transaction(async (tx) => {
    const code = await allocateNumber(tx, { prefix: "C", createdByEmployeeCode: md.code, entityId: entity.id });
    return tx.customer.create({ data: { code, entityId: entity.id, name: `${name} ${stamp}`, taxId: `01055${Date.now().toString().slice(-8)}`, branchCode: "00000", paymentTermDays: 30, separateAcceptance: separate } });
  });
  const model = await prisma.model.findFirstOrThrow();
  const mkOrder = async (customerId: string, tag: string, mode: "MAINTENANCE" | "PARTNER_REPAIR" = "MAINTENANCE") => {
    const a = await onboardAsset({ createdByEmployeeCode: md.code, type: mode === "PARTNER_REPAIR" ? "MOTOR" : "VFD", serialNumber: `SM-${tag}-${stamp}`, modelId: model.id, customerId, origin: "TAKEOVER" });
    const o = await createServiceOrder({ createdByEmployeeCode: md.code, customerId, assetCodes: [a.code], ...(mode === "PARTNER_REPAIR" ? { mode, kind: "REPAIR" as const, partnerReason: "probe" } : { kind: "MAINTENANCE" as const }), reportedSymptom: "smooth probe" });
    await setQuoteLines({ serviceOrderNo: o.no, actorCode: md.code, lines: [{ assetCode: a.code, description: "Work", descriptionLocal: "งาน", qty: 1, unitPrice: 10000, unitCost: 4000 }] });
    await prisma.serviceOrder.update({ where: { no: o.no }, data: { status: "IN_PROGRESS", marginApproval: "NOT_NEEDED" } });
    if (mode === "MAINTENANCE") await prisma.repairJob.create({ data: { no: `TEST-PMTH${Date.now()}${tag}`, serviceOrderId: o.id, assetId: a.id, engineerId: md.id, kind: "MAINTENANCE", laborHours: 2, finishedAt: new Date() } });
    return o;
  };
  const accept = (no: string, extra: object = {}) => recordAcceptance({ serviceOrderNo: no, actorCode: md.code, status: "ACCEPTED", customerSignatory: "probe", deliverables: [{ deliverable: "work" }], ...extra } as never);
  const lines = [{ descriptionLocal: "งาน", descriptionEn: "Work", qty: 1, unitPrice: 10000 }];

  console.log("1. 签收即验收");
  const plain = await mkCustomer("Smooth Plain", false), strict = await mkCustomer("Smooth Strict", true);
  const a = await mkOrder(plain.id, "A"), s = await mkOrder(strict.id, "S");
  await accept(a.no);
  assert((await prisma.serviceOrder.findUniqueOrThrow({ where: { id: a.id } })).status === "ACCEPTED", "default customer: accepted without a signed sheet");
  assert((await acceptEvidence({ id: a.id, no: a.no, mode: "MAINTENANCE" }))?.kind === "RECORDED", "the evidence reads 签收即验收");
  await refused(() => accept(s.no), /ACCEPT_NEEDS_SHEET/, "a customer that asks for its own acceptance still needs the sheet");
  await accept(s.no, { sheet: [{ name: "signed.pdf", url: "/uploads/probe-signed.pdf" }] });

  console.log("2. 开票不等成本，关单才等");
  const iv = await issueInvoiceFirst({ serviceOrderNo: a.no, actorCode: sales.code }).catch(() => issueInvoiceFirst({ serviceOrderNo: a.no, actorCode: fin.code }));
  const ti = await issueTaxInvoice({ serviceOrderNo: a.no, actorCode: fin.code, lines });
  const o1 = await prisma.serviceOrder.findUniqueOrThrow({ where: { id: a.id } });
  assert(ti.no && !o1.costConfirmedAt && o1.status === "INVOICED", `${ti.no} issued with the cost not yet recognised`);

  console.log("3. 收款一步登记");
  const due = Number(iv.amountDue);
  await refused(() => receiveNow({ invoiceNo: iv.no, actorCode: sales.code, account: "CASH", cashAmount: due, receivedOn: new Date(), slip }), /FINANCE_COLLECTS/, "Sales do not register money received");
  await refused(() => receiveNow({ invoiceNo: iv.no, actorCode: fin.code, account: "CASH", cashAmount: 1000, receivedOn: new Date(), slip: [] }), /PAY_SLIP_REQUIRED/, "no bank slip, no receipt");
  const r1 = await receiveNow({ invoiceNo: iv.no, actorCode: fin.code, account: "CASH", cashAmount: 4000, whtAmount: 300, receivedOn: new Date(), slip });
  assert(!r1.waitsRate && /RCTH/.test(r1.receiptNo), `finance, one step: ${!r1.waitsRate && r1.receiptNo} at once, WHT 300 with it, no MD`);
  const rq = await requestReceipt({ invoiceNo: iv.no, actorCode: sales.code, account: "CASH", cashAmount: due - 4300, receivedOn: new Date() });
  const r2 = await confirmReceipt({ id: rq.id, actorCode: fin.code, slip });
  const ivNow = await prisma.invoice.findUniqueOrThrow({ where: { id: iv.id } });
  assert(/RCTH/.test(r2.receiptNo) && Math.abs(Number(ivNow.paidAmount) + Number(ivNow.whtAmount) - due) < 0.01, `what Sales reported is completed by finance with the slip (${r2.receiptNo}); the invoice is paid in full`);
  assert((await prisma.auditLog.count({ where: { action: "RECEIPT_APPROVED", target: iv.no } })) === 0, "nobody approved anything");

  console.log("4. 关单前认可成本");
  await refused(() => advanceServiceOrder(a.no, "CLOSED", fin.code), /CLOSE_NEEDS_COST/, "paid in full, cost not recognised: not closed yet");
  await confirmOrderCost({ no: a.no, actorCode: fin.code, note: "probe: no salary record" });
  await advanceServiceOrder(a.no, "CLOSED", fin.code);
  assert((await prisma.serviceOrder.findUniqueOrThrow({ where: { id: a.id } })).status === "CLOSED", "cost recognised → closed");

  console.log("5. 合作维修：单据不齐不挡验收");
  const p = await mkOrder(plain.id, "P", "PARTNER_REPAIR");
  await accept(p.no);
  const gap = await prisma.auditLog.findFirst({ where: { action: "ACCEPTED_WITH_GAPS", target: p.no } });
  assert((await prisma.serviceOrder.findUniqueOrThrow({ where: { id: p.id } })).status === "ACCEPTED" && !!gap, `accepted; what was missing is on record: ${JSON.stringify((gap?.detail as { missing: string[] }).missing)}`);

  console.log("6. 硅基员工不登录网页");
  const bot = await createEmployee({ actorCode: md.code, entityCode: "DCiT", name: `Smooth Bot ${stamp}`, role: "SALES", kind: "SILICON", email: `smb${stamp}@dcit.test`, password: "probe123" } as never);
  // (the sign-in itself needs a request: checked through the login page)
  await refused(() => issueResetLink({ employeeCode: bot.code, actorCode: md.code }), /SILICON_NO_LOGIN/, "no reset link for a silicon employee");
  console.log(`bot ${bot.code} smb${stamp}@dcit.test / fin smf${stamp}@dcit.test`);
  console.log("SMOOTH-RULES PROBE PASSED");
}
main().then(() => process.exit(0)).catch((e) => { console.error(e); process.exit(1); });
