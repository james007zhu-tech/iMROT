/**
 * 带票交付 / 验收前开票 (朱总 2026-12-15) against a real database:
 * a customer marked 带票交付 → IVTH and TITH once the PO is confirmed, the order stays before acceptance, price fixed,
 * cost open (no recognition before acceptance) → acceptance as always → INVOICED → finance recognises the cost → settled.
 * An unmarked customer: refused before acceptance until the MD allows it on the order, with a reason.
 *   npx tsx scripts/dev/probe-early-invoice.ts
 */
import { prisma } from "../../src/lib/db";
import { onboardAsset } from "../../src/server/alm";
import { createServiceOrder } from "../../src/server/slm";
import { setQuoteLines } from "./_probe";
import { createEmployee } from "../../src/server/opd";
import { allocateNumber } from "../../src/lib/numbering-db";
import { allowInvoiceEarly, issueInvoiceFirst, issueTaxInvoice } from "../../src/server/to";
import { confirmOrderCost, isSettled } from "../../src/server/job-cost";
import { recordAcceptance } from "../../src/server/slm-docs";

const assert = (c: unknown, m: string) => { if (!c) throw new Error(`EARLY FAIL: ${m}`); console.log("  ok  " + m); };
const refused = async (fn: () => Promise<unknown>, re: RegExp, m: string) => { try { await fn(); assert(false, m); } catch (e) { assert(re.test((e as Error).message), `${m} (${(e as Error).message.split("\n")[0].slice(0, 120)})`); } };

async function main() {
  const md = await prisma.employee.findUniqueOrThrow({ where: { code: "ECTH26001" } });
  const entity = await prisma.legalEntity.findUniqueOrThrow({ where: { countryCode: "TH" } });
  const stamp = Date.now().toString().slice(-6);
  const fin = await createEmployee({ actorCode: md.code, entityCode: "DCiT", name: `Early Probe Fin ${stamp}`, role: "FINANCE", email: `early${stamp}@dcit.test`, password: "probe123" });
  const mkCustomer = (name: string, withDelivery: boolean) => prisma.$transaction(async (tx) => {
    const code = await allocateNumber(tx, { prefix: "C", createdByEmployeeCode: md.code, entityId: entity.id });
    return tx.customer.create({ data: { code, entityId: entity.id, name: `${name} ${stamp}`, taxId: `01055${Date.now().toString().slice(-8)}`, branchCode: "00000", paymentTermDays: 30, invoiceWithDelivery: withDelivery } });
  });
  const model = await prisma.model.findFirstOrThrow();
  const mkOrder = async (customerId: string, tag: string) => {
    const a = await onboardAsset({ createdByEmployeeCode: md.code, type: "VFD", serialNumber: `EARLY-${tag}-${stamp}`, modelId: model.id, customerId, origin: "TAKEOVER" });
    const o = await createServiceOrder({ createdByEmployeeCode: md.code, customerId, assetCodes: [a.code], kind: "MAINTENANCE", reportedSymptom: "early probe" });
    await setQuoteLines({ serviceOrderNo: o.no, actorCode: md.code, lines: [{ assetCode: a.code, description: "Maintenance", descriptionLocal: "บำรุงรักษา", qty: 1, unitPrice: 17625, unitCost: 9000 }] });
    await prisma.serviceOrder.update({ where: { no: o.no }, data: { status: "IN_PROGRESS", marginApproval: "NOT_NEEDED" } }); // shortcut: the customer's PO is confirmed
    return { o: await prisma.serviceOrder.findUniqueOrThrow({ where: { no: o.no } }), a };
  };
  const lines = [{ descriptionLocal: "บำรุงรักษา", descriptionEn: "Maintenance", qty: 1, unitPrice: 17625 }];

  console.log("1. 普通客户：没验收照样不能开票");
  const plain = await mkCustomer("Early Probe Plain", false);
  const { o: b } = await mkOrder(plain.id, "B");
  await refused(() => issueInvoiceFirst({ serviceOrderNo: b.no, actorCode: fin.code }), /must be ACCEPTED/, "IVTH refused before acceptance");
  await refused(() => issueTaxInvoice({ serviceOrderNo: b.no, actorCode: fin.code, lines }), /must be ACCEPTED/, "TITH refused before acceptance");

  console.log("2. 带票交付的客户：PO 确认后直接开 IVTH、TITH");
  const midea = await mkCustomer("Early Probe Midea", true);
  const { o: a, a: asset } = await mkOrder(midea.id, "A");
  const iv = await issueInvoiceFirst({ serviceOrderNo: a.no, actorCode: fin.code });
  let now = await prisma.serviceOrder.findUniqueOrThrow({ where: { id: a.id } });
  assert(iv.no && Number(iv.amountDue) === 18858.75, `IVTH ${iv.no} for ${Number(iv.amountDue).toFixed(2)} (17,625.00 + VAT 7 %)`);
  assert(now.status === "IN_PROGRESS" && !!now.invoicedEarlyAt, `the order stays IN_PROGRESS (已开票 · 未验收), marked invoiced early`);
  const ti = await issueTaxInvoice({ serviceOrderNo: a.no, actorCode: fin.code, lines });
  const ivAfter = await prisma.invoice.findUniqueOrThrow({ where: { id: iv.id } });
  assert(ti.no && ivAfter.taxInvoiceId === ti.id, `TITH ${ti.no} takes the IVTH as its receivable`);
  now = await prisma.serviceOrder.findUniqueOrThrow({ where: { id: a.id } });
  assert(now.status === "IN_PROGRESS", "still IN_PROGRESS after the TITH");
  assert(!!(await prisma.document.findUnique({ where: { no: ti.no } })), "the TITH is a registered document (PDF from /api/documents)");
  await refused(() => issueTaxInvoice({ serviceOrderNo: a.no, actorCode: fin.code, lines }), /TI_EXISTS|must be ACCEPTED/, "no second TITH");

  console.log("3. 锁价格、不锁成本");
  await refused(() => setQuoteLines({ serviceOrderNo: a.no, actorCode: md.code, lines: [{ assetCode: asset.code, description: "Maintenance", descriptionLocal: "บำรุงรักษา", qty: 1, unitPrice: 20000, unitCost: 9000 }] }), /QUOTE_AFTER_INVOICE/, "the price cannot change once invoiced");
  assert(!(await isSettled(a.id)), "not settled: POTH, stock issues, hours and expenses can still be booked");
  await refused(() => confirmOrderCost({ no: a.no, actorCode: fin.code, note: "probe" }), /COST_AFTER_ACCEPTANCE/, "the cost is recognised only after acceptance");

  console.log("4. 验收照常：要依据；验收后单子到「已开票」");
  await prisma.repairJob.create({ data: { no: `TEST-PMTH${Date.now()}`, serviceOrderId: a.id, assetId: asset.id, engineerId: md.id, kind: "MAINTENANCE", laborHours: 2, finishedAt: new Date() } });
  await prisma.customer.update({ where: { id: midea.id }, data: { separateAcceptance: true } }); // 签收即验收 is the default (2026-12-18); this customer asks for its own acceptance
  await refused(() => recordAcceptance({ serviceOrderNo: a.no, actorCode: md.code, status: "ACCEPTED", customerSignatory: "probe", deliverables: [{ deliverable: "maintenance" }] } as never), /ACCEPT_NEEDS_SHEET/, "invoiced does not mean accepted: the customer's signed sheet is still asked for");
  await recordAcceptance({ serviceOrderNo: a.no, actorCode: md.code, status: "ACCEPTED", customerSignatory: "probe", deliverables: [{ deliverable: "maintenance" }], sheet: [{ name: "signed.pdf", url: "/uploads/probe-signed.pdf" }] } as never);
  now = await prisma.serviceOrder.findUniqueOrThrow({ where: { id: a.id } });
  assert(now.status === "INVOICED" && !!now.lockedAt, `accepted → ${now.status}, locked`);
  assert(!(await isSettled(a.id)), "accepted, cost not yet recognised: still open for finance");
  await confirmOrderCost({ no: a.no, actorCode: fin.code, note: "probe: no salary record" });
  assert(await isSettled(a.id), "finance recognised the cost: settled");

  console.log("5. 普通客户，MD 单张允许（要原因）");
  await refused(() => allowInvoiceEarly({ no: b.no, actorCode: fin.code, reason: "x" }), /MD_ONLY/, "finance cannot allow it");
  await refused(() => allowInvoiceEarly({ no: b.no, actorCode: md.code, reason: " " }), /REASON_REQUIRED/, "a reason is required");
  await allowInvoiceEarly({ no: b.no, actorCode: md.code, reason: "probe: 客户不扣 WHT，先开票" });
  const ti2 = await issueTaxInvoice({ serviceOrderNo: b.no, actorCode: fin.code, lines });
  const bNow = await prisma.serviceOrder.findUniqueOrThrow({ where: { id: b.id }, include: { invoices: true } });
  assert(ti2.no && bNow.status === "IN_PROGRESS" && bNow.invoices.some((i) => i.taxInvoiceId === ti2.id), `TITH ${ti2.no} with its IVTH, order still IN_PROGRESS`);
  await refused(() => allowInvoiceEarly({ no: b.no, actorCode: md.code, reason: "", undo: true }), /EARLY_ALREADY_BILLED/, "the permission cannot be taken back once invoiced");
  const audit = await prisma.auditLog.count({ where: { action: { in: ["INVOICE_EARLY_ALLOWED", "TI_BEFORE_ACCEPTANCE"] }, target: { in: [b.no, ti2.no] } } });
  assert(audit === 2, "the permission and the early tax invoice are in the audit log");
  console.log("ALL OK");
}
main().then(() => prisma.$disconnect()).catch(async (e) => { console.error(e); await prisma.$disconnect(); process.exit(1); });
