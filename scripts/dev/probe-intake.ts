/**
 * 一个入口 + 自己核对 (朱总 2026-11-29 / 方案第 1、2 项) against a real database — everything after the reading: what a
 * paper is matched to, which checks it must pass, what the button does when pressed. The readings here are written by
 * hand in the shape the model returns (src/lib/intake.ts); the reading itself is measured on the test set
 * (scripts/dev/intake-read.mjs, on the machine that holds the test key).
 *   npx tsx scripts/dev/probe-intake.ts
 */
import { prisma } from "../../src/lib/db";
import { createServiceOrder } from "../../src/server/slm";
import { createSupplier, selectSupplierQuote, sendPurchaseOrder } from "../../src/server/purchasing";
import { recordStockDoc } from "../../src/server/scm";
import { issueDelivery, deliveryPlan } from "../../src/server/delivery";
import { issueInvoice } from "../../src/server/to";
import { onboardAsset } from "../../src/server/alm";
import { allocateNumber } from "../../src/lib/numbering-db";
import { decideAction } from "../../src/server/ai-actions";
import { proposeFor, type IntakeFile, type Proposal } from "../../src/server/intake";
import type { Reading } from "../../src/lib/intake";
import { setQuoteLines, approvePo, issueTaxInvoice } from "./_probe";

const assert = (c: unknown, m: string) => { if (!c) throw new Error(`INTAKE FAIL: ${m}`); console.log("  ok  " + m); };
const taxId = (base12: string) => { let s = 0; for (let i = 0; i < 12; i++) s += Number(base12[i]) * (13 - i); return base12 + String((11 - (s % 11)) % 10); };
const file = (name: string): IntakeFile[] => [{ name, url: `/api/uploads/probe-${name.replace(/[^A-Za-z0-9.]/g, "-")}`, mediaType: "application/pdf", bytes: Buffer.alloc(0) }];
const doc = (r: Partial<Reading> & Pick<Reading, "kind">): Reading => ({ files: [0], confidence: 0.95, summary: "", refs: [], lines: [], lowConfidence: [], ...r });
const has = (p: Proposal, code: string, level?: string) => p.checks.some((c) => c.code === code && (!level || c.level === level));
const press = (p: Proposal, label: string) => p.buttons.find((b) => b.label === label && b.id)?.id;
const codes = (p: Proposal) => p.checks.map((c) => `${c.level}:${c.code}`).join(" ");

async function main() {
  const md = await prisma.employee.findUniqueOrThrow({ where: { code: "ECTH26001" } });
  const eng = await prisma.employee.findUniqueOrThrow({ where: { code: "ETH2611002" } });
  const entity = await prisma.legalEntity.findUniqueOrThrow({ where: { countryCode: "TH" } });
  const stamp = Date.now().toString().slice(-6);
  const cTax = taxId(`010556${stamp}`), sTax = taxId(`010557${stamp}`), nTax = taxId(`010558${stamp}`);
  const customer = await prisma.$transaction(async (tx) => { const code = await allocateNumber(tx, { prefix: "C", createdByEmployeeCode: md.code, entityId: entity.id }); return tx.customer.create({ data: { code, entityId: entity.id, name: `Intake Tyre ${stamp} Co., Ltd.`, nameLocal: `บริษัท อินเทค ไทร์ ${stamp} จำกัด`, taxId: cTax, branchCode: "00000", paymentTermDays: 30 } }); });
  const b = await prisma.part.create({ data: { binLocation: "T-01", sku: `SIE-CU-${stamp}`, vendorPartNo: `6SL3244-0BB13-${stamp}`, name: "CU240E-2 PN", nameLocal: "ชุดควบคุม CU240E-2 PN", lastCost: 9000 } });
  const c = await prisma.part.create({ data: { binLocation: "T-01", sku: `SIE-OP-${stamp}`, vendorPartNo: `6SL3255-0AA00-${stamp}`, name: "IOP-2 operator panel", nameLocal: "แผงควบคุม IOP-2", lastCost: 4000 } });
  const sup = await createSupplier({ actorCode: md.code, name: `Siam Drive Supply ${stamp} Co., Ltd.`, taxId: sTax, address: "Bangkok" });

  console.log("1. 供应商报价 → the PRTH it answers, line by line");
  const o = await createServiceOrder({ createdByEmployeeCode: md.code, customerId: customer.id, mode: "DOMESTIC_TRADE", replacesEquipment: false, customerRef: `RFQ-${stamp}`, requestLines: [{ sku: b.sku, qty: 2, unit: "pcs" }, { sku: c.sku, qty: 5, unit: "pcs" }] });
  const inq = await prisma.purchaseInquiry.findFirstOrThrow({ where: { serviceOrderId: o.id } });
  const near = c.vendorPartNo.replace("0AA00", "0AA0"); // one character dropped, as copied by hand
  const quote = doc({ kind: "SUPPLIER_QUOTE", issuer: { name: `SIAM DRIVE SUPPLY ${stamp} CO.,LTD.`, taxId: sTax }, recipient: { name: "DUCHENG INDUSTRIAL (THAILAND) CO., LTD." }, docNo: `SQ-${stamp}`, docDate: "2026-11-30", currency: "THB", subtotal: 38000, vatAmount: 2660, total: 40660, leadTimeDays: 14, paymentTerms: "30 days",
    lines: [{ partNo: b.vendorPartNo.replace(/-/g, " "), description: "CU240E-2 PN", qty: 2, unit: "pcs", unitPrice: 9000, amount: 18000 }, { partNo: near, description: "IOP-2", qty: 5, unit: "pcs", unitPrice: 4000, amount: 20000 }] });
  let p = await proposeFor(quote, file("quote.pdf"), md.code);
  assert(has(p, "SUPPLIER_FOUND_TAX_ID", "ok") && has(p, "INQUIRY_BY_LINES", "ok") && p.facts.some((f) => f.k === "inquiry" && f.v === inq.no), `the supplier is found by tax ID and the inquiry ${inq.no} by its part numbers (${codes(p)})`);
  assert(has(p, "LINE_MATH_OK") && has(p, "SUM_OK") && has(p, "VAT_OK") && has(p, "TOTAL_OK"), "the paper's arithmetic is verified: lines, sum, VAT 7 %, total");
  assert(p.lines?.[0].state === "ok" && p.lines?.[1].state === "near" && has(p, "LINES_NEAR", "warn"), "spaces for dashes match exactly; a part number one character short is matched as near and marked");
  const eq = press(p, "ENTER_QUOTE");
  assert(eq && (await prisma.supplierQuote.count({ where: { inquiryId: inq.id } })) === 0, "a button to enter it — and nothing written before it is pressed");
  const r1 = await decideAction(eq!, md.code, true);
  const sq = await prisma.supplierQuote.findFirstOrThrow({ where: { inquiryId: inq.id } });
  assert(sq.supplierId === sup.id && sq.quoteNo === `SQ-${stamp}` && Number(sq.subtotal) === 38000 && (sq.lines as unknown[]).length === 2 && (sq.attachments as { url: string }[])[0].url.includes("probe-quote.pdf") && r1.href === `/purchasing/inquiries/${inq.no}`, `pressed: the quote is in ${inq.no}'s comparison with its file (${r1.summary})`);
  p = await proposeFor(quote, file("quote.pdf"), md.code);
  assert(has(p, "QUOTE_DUP", "fail") && !p.buttons.some((x) => x.id), "the same quotation a second time: already entered, no button");
  p = await proposeFor({ ...quote, docNo: `SQ2-${stamp}`, subtotal: 39000 }, file("quote2.pdf"), md.code);
  assert(has(p, "SUM_MISMATCH", "fail") && has(p, "TOTAL_MISMATCH", "fail") && !p.buttons.some((x) => x.id) && p.buttons.some((x) => x.href), "lines that do not add up to the printed subtotal: no one-click, only the link to the page");
  p = await proposeFor({ ...quote, docNo: `SQ3-${stamp}`, issuer: { name: `Rayong New Vendor ${stamp} Ltd.`, taxId: nTax, phone: "038-000-000" } }, file("quote3.pdf"), md.code);
  assert(has(p, "SUPPLIER_NEW", "warn") && has(p, "TAX_ID_OK") && !!press(p, "ENTER_QUOTE"), "a supplier without a file: said so, and the button opens the file with the quote");
  await decideAction(press(p, "ENTER_QUOTE")!, md.code, true);
  const made = await prisma.supplier.findUniqueOrThrow({ where: { taxId: nTax } });
  assert(made.phone === "038-000-000" && (await prisma.supplierQuote.count({ where: { inquiryId: inq.id, supplierId: made.id } })) === 1, `pressed: ${made.code} opened from the paper and its quote entered`);
  p = await proposeFor({ ...quote, docNo: `SQ4-${stamp}`, lines: [{ partNo: "ZZZ-000-111", qty: 1, unitPrice: 5, amount: 5 }], subtotal: 5, vatAmount: 0.35, total: 5.35 }, file("q4.pdf"), md.code);
  assert(has(p, "INQUIRY_NOT_FOUND", "fail") && !p.buttons.some((x) => x.id), "a quote whose parts are on no open inquiry: asks for the PRTH number, writes nothing");
  p = await proposeFor({ ...quote, docNo: `SQ4-${stamp}`, lines: [{ partNo: "ZZZ-000-111", qty: 1, unitPrice: 5, amount: 5 }], subtotal: 5, vatAmount: 0.35, total: 5.35 }, file("q4.pdf"), md.code, `这是 ${inq.no} 的报价`);
  assert(has(p, "INQUIRY_BY_NO", "ok") && has(p, "LINES_UNMATCHED", "fail") && !p.buttons.some((x) => x.id), "…told the PRTH number it finds the inquiry, and still enters no line it cannot match");
  p = await proposeFor(quote, file("quote.pdf"), eng.code);
  assert(has(p, "ROLE") && !p.buttons.length && !p.facts.some((f) => f.k === "total"), "an engineer drops a supplier's quote: told who handles it, no prices, no button");

  console.log("2. 客户 PO → the quote it accepts, to the satang");
  await selectSupplierQuote({ inquiryNo: inq.no, quoteId: sq.id, actorCode: md.code });
  await setQuoteLines({ serviceOrderNo: o.no, actorCode: md.code, lines: [{ partSku: b.sku, description: b.name, descriptionLocal: b.nameLocal!, qty: 2, unit: "pcs", unitPrice: 12000, unitCost: 9000 }, { partSku: c.sku, description: c.name, descriptionLocal: c.nameLocal!, qty: 5, unit: "pcs", unitPrice: 5500, unitCost: 4000 }] });
  const q = await prisma.serviceOrder.findUniqueOrThrow({ where: { id: o.id } });
  const po = doc({ kind: "CUSTOMER_PO", issuer: { name: customer.name, taxId: cTax }, recipient: { name: "Ducheng Industrial (Thailand) Co., Ltd." }, docNo: `PO-${stamp}`, docDate: "2026-11-30", currency: "THB", subtotal: Number(q.subtotal), vatAmount: Number(q.vatAmount), total: Number(q.total),
    lines: [{ partNo: b.vendorPartNo, qty: 2, unitPrice: 12000, amount: 24000 }, { partNo: c.vendorPartNo, qty: 5, unitPrice: 5500, amount: 27500 }] });
  p = await proposeFor({ ...po, total: Number(q.total) + 2000, subtotal: Number(q.subtotal) + 1869.16, vatAmount: undefined, lines: [] }, file("po-wrong.pdf"), md.code, o.no);
  assert(has(p, "ORDER_BY_NO", "ok") && has(p, "AMOUNT_DIFF", "fail") && p.checks.find((x) => x.code === "AMOUNT_DIFF")?.p?.diff === "2,000.00" && !p.buttons.some((x) => x.id), "a PO 2,000 above the quote: the difference is named and there is no one-click");
  p = await proposeFor(po, file("po.pdf"), md.code);
  assert(has(p, "CUSTOMER_FOUND_TAX_ID", "ok") && has(p, "ORDER_BY_AMOUNT", "ok") && has(p, "AMOUNT_SAME", "ok") && has(p, "LINES_MATCHED", "ok"), `no QTTH number on the PO: found by customer and amount, amounts equal, lines matched (${codes(p)})`);
  await decideAction(press(p, "CONFIRM_PO")!, md.code, true);
  const started = await prisma.serviceOrder.findUniqueOrThrow({ where: { id: o.id } });
  assert(started.status === "IN_PROGRESS" && started.customerRef === `PO-${stamp}` && (started.attachments as { url: string; kind: string }[]).some((a) => a.kind === "PO" && a.url.includes("probe-po.pdf")), `pressed: ${o.no} in progress, PO number kept verbatim, the PO file on the order`);
  p = await proposeFor(po, file("po.pdf"), md.code, o.no);
  assert(has(p, "ORDER_NOT_WAITING", "fail") && !p.buttons.some((x) => x.id), "the same PO again: the order is not waiting for one");
  p = await proposeFor(po, file("po.pdf"), md.code);
  assert(has(p, "PO_ALREADY_ON", "fail") && p.buttons[0].href === `/service-orders/${o.no}` && !p.buttons.some((x) => x.id), `…and without our number on it: this PO is already on ${o.no}`);

  console.log("3. 供应商送货单 → the POTH, into stock");
  const poth = await prisma.purchaseOrder.findFirstOrThrow({ where: { serviceOrderId: o.id } });
  const dnote = doc({ kind: "SUPPLIER_DELIVERY", issuer: { name: sup.name, taxId: sTax }, docNo: `DO-${stamp}`, refs: [poth.no], lines: [{ partNo: b.vendorPartNo, qty: 2 }] });
  p = await proposeFor(dnote, file("do.pdf"), md.code);
  assert(has(p, "PO_BY_NO", "ok") && has(p, "PO_NOT_APPROVED", "fail") && !p.buttons.some((x) => x.id), `${poth.no} is not approved yet: nothing is received on it`);
  await approvePo(poth.no); await sendPurchaseOrder({ no: poth.no, actorCode: md.code });
  p = await proposeFor({ ...dnote, lines: [{ partNo: b.vendorPartNo, qty: 3 }] }, file("do.pdf"), md.code);
  assert(has(p, "RECEIPT_OVER", "fail") && !p.buttons.some((x) => x.id), "three delivered where two are open: refused before anything is written");
  p = await proposeFor(dnote, file("do.pdf"), eng.code);
  assert(!!press(p, "RECEIVE_PO") && !p.facts.some((f) => f.k === "total") && p.lines?.every((l) => l.price == null), "an engineer may receive it (they run the store) and sees no price");
  for (const x of p.buttons) if (x.id) await decideAction(x.id, eng.code, false);
  p = await proposeFor(dnote, file("do.pdf"), md.code);
  const got = await decideAction(press(p, "RECEIVE_PO")!, md.code, true);
  assert(/^(TEST-)?IBTH/.test(got.summary) && (await prisma.purchaseOrder.findUniqueOrThrow({ where: { id: poth.id } })).status === "PARTIAL", `pressed: ${got.summary}`);
  p = await proposeFor(doc({ kind: "SUPPLIER_DELIVERY", issuer: { name: sup.name }, docNo: `DO2-${stamp}`, lines: [{ partNo: c.vendorPartNo, qty: 5 }] }), file("do2.pdf"), md.code);
  assert(has(p, "SUPPLIER_FOUND_NAME", "ok") && has(p, "PO_BY_LINES", "ok"), "a delivery note without our PO number: found by the supplier's name and the part numbers");
  await decideAction(press(p, "RECEIVE_PO")!, md.code, true);
  assert((await prisma.purchaseOrder.findUniqueOrThrow({ where: { id: poth.id } })).status === "RECEIVED", `${poth.no} received in full`);

  console.log("4. 客户签回的送货单 → signed");
  await recordStockDoc({ actorCode: md.code, direction: "OUT", serviceOrderNo: o.no, lines: [{ partSku: b.sku, qty: 2 }, { partSku: c.sku, qty: 5 }] });
  const plan = await deliveryPlan(o.no);
  const dn = await issueDelivery({ serviceOrderNo: o.no, actorCode: md.code, deliverOn: new Date(), delivered: Object.fromEntries(plan.lines.map((l) => [l.key, l.expected - l.deliveredBefore])) });
  const signed = doc({ kind: "SIGNED_DELIVERY", docNo: dn.no, signed: { hasSignature: true, signedBy: "Khun Buyer", signedAt: "2026-11-30" } });
  p = await proposeFor({ ...signed, signed: { hasSignature: false } }, file("dn.jpg"), md.code);
  assert(has(p, "DN_FOUND", "ok") && has(p, "NO_SIGNATURE", "fail") && has(p, "SIGNER_UNREADABLE", "fail") && !p.buttons.some((x) => x.id), "a delivery note without a signature on it is not signed for");
  p = await proposeFor(signed, file("dn.jpg"), md.code);
  assert(p.facts.find((f) => f.k === "signedBy")?.doubt === true, "the signer's name is handwriting: always marked for the person to check");
  await decideAction(press(p, "SIGN_DN")!, md.code, true);
  const dnNow = await prisma.deliveryNote.findUniqueOrThrow({ where: { no: dn.no } });
  assert(dnNow.status === "SIGNED" && dnNow.signedBy === "Khun Buyer" && (await prisma.serviceOrder.findUniqueOrThrow({ where: { id: o.id } })).status === "ACCEPTED", `pressed: ${dn.no} signed, the trade order accepted`);
  p = await proposeFor(signed, file("dn.jpg"), md.code);
  assert(has(p, "DN_ALREADY_SIGNED", "fail"), "a second time: already signed");

  console.log("5. 银行水单 → the invoice the money is for");
  const ti = await issueTaxInvoice({ serviceOrderNo: o.no, actorCode: md.code });
  const iv = await issueInvoice({ serviceOrderNo: o.no, actorCode: md.code, taxInvoiceNo: ti.no });
  const due = Number(iv.amountDue), sub = Number(q.subtotal);
  p = await proposeFor(doc({ kind: "BANK_SLIP", currency: "THB", payment: { amount: due, paidAt: "2026-11-30", payerName: customer.name, payeeName: "DUCHENG INDUSTRIAL (THAILAND) CO., LTD.", bankRef: `KB${stamp}` } }), file("slip.jpg"), md.code);
  assert(has(p, "INVOICE_AMOUNT_SAME", "ok") && p.buttons[0].href === `/service-orders/${o.no}/payment` && !p.buttons.some((x) => x.id), `the slip's amount is what ${iv.no} owes: the link to the payment page — money is never registered by one click`);
  p = await proposeFor(doc({ kind: "BANK_SLIP", currency: "THB", payment: { amount: Math.round((due - sub * 0.03) * 100) / 100, payerName: customer.name } }), file("slip.jpg"), md.code);
  assert(has(p, "INVOICE_AMOUNT_WHT", "warn"), "less 3 % withholding tax: still found, and said so");
  p = await proposeFor(doc({ kind: "BANK_SLIP", payment: { amount: 12.34, payerName: "DUCHENG INDUSTRIAL (THAILAND) CO., LTD.", payeeName: sup.name } }), file("slip.jpg"), md.code);
  assert(has(p, "SLIP_OUTGOING"), "a slip of money we paid out goes to payables");
  p = await proposeFor(doc({ kind: "BANK_SLIP", payment: { amount: due } }), file("slip.jpg"), eng.code);
  assert(has(p, "ROLE") && !p.buttons.length, "an engineer drops a bank slip: not theirs to file");

  console.log("6. 公司资料 → an existing file completed, a new company opened");
  p = await proposeFor(doc({ kind: "COMPANY_PAPER", issuer: { name: sup.name, taxId: sTax, phone: "02-111-2222", address: "Somewhere else" } }), file("pp20.pdf"), md.code);
  assert(has(p, "SUPPLIER_FOUND_TAX_ID") && p.facts.find((f) => f.k === "adds")?.v === "phone", "an existing supplier: only what its file lacks is added — the address it has is not overwritten");
  await decideAction(press(p, "UPDATE_SUPPLIER")!, md.code, true);
  const upd = await prisma.supplier.findUniqueOrThrow({ where: { id: sup.id } });
  assert(upd.phone === "02-111-2222" && upd.address === "Bangkok" && (upd.files as unknown[]).length === 1, "pressed: phone added, address kept, the paper filed");
  const bad = sTax.slice(0, 12) + String((Number(sTax[12]) + 1) % 10);
  p = await proposeFor(doc({ kind: "COMPANY_PAPER", issuer: { name: `Brand New ${stamp} Co., Ltd.`, nameLocal: `บริษัท แบรนด์นิว ${stamp} จำกัด`, taxId: bad } }), file("dbd.pdf"), md.code);
  assert(has(p, "TAX_ID_BAD", "fail") && !p.buttons.some((x) => x.id), "a tax ID that fails its check digit: nothing is opened from it");
  const fresh = taxId(`010559${stamp}`);
  p = await proposeFor(doc({ kind: "COMPANY_PAPER", issuer: { name: `Brand New ${stamp} Co., Ltd.`, nameLocal: `บริษัท แบรนด์นิว ${stamp} จำกัด`, taxId: fresh, branchCode: "00000", address: "99 หมู่ 1 ระยอง" } }), file("dbd.pdf"), md.code);
  assert(has(p, "COMPANY_NEW") && !!press(p, "CREATE_SUPPLIER") && !!press(p, "CREATE_CUSTOMER"), "a company in neither file: offered as supplier or as customer");
  await decideAction(press(p, "CREATE_CUSTOMER")!, md.code, true); await decideAction(press(p, "CREATE_SUPPLIER")!, md.code, false);
  assert((await prisma.customer.count({ where: { taxId: fresh } })) === 1 && (await prisma.supplier.count({ where: { taxId: fresh } })) === 0, "pressed 'customer': the customer file is opened, the other offer is dropped");

  console.log("7. 铭牌 → the machine we know, or a new file");
  const model = await prisma.model.findFirstOrThrow();
  const m = await onboardAsset({ createdByEmployeeCode: md.code, type: "VFD", serialNumber: `NP-${stamp}`, modelId: model.id, customerId: customer.id, origin: "TAKEOVER" });
  p = await proposeFor(doc({ kind: "NAMEPLATE", nameplate: { model: model.code, serialNumber: `np-${stamp}` } }), file("plate.jpg"), md.code);
  assert(has(p, "ASSET_KNOWN") && p.buttons[0].href === `/assets/${m.code}`, `a serial number on file (whatever its case): ${m.code}`);
  p = await proposeFor(doc({ kind: "NAMEPLATE", nameplate: { model: "XX-UNKNOWN-1", serialNumber: `NEW-${stamp}` } }), file("plate.jpg"), md.code);
  assert(has(p, "ASSET_NEW") && has(p, "MODEL_NEW", "warn") && p.buttons[0].href === `/assets/new?serial=NEW-${stamp}`, "an unknown serial number: the new-machine form, serial filled in");

  console.log(`\nINTAKE PASSED — ${o.no} · ${inq.no} · ${poth.no} · ${dn.no} · ${iv.no}`);
  process.exit(0);
}
main().catch((e) => { console.error(e); process.exit(1); });
