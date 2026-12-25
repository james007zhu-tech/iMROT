/**
 * 国际贸易 against a real database — the flow of 朱总 2026-11-30:
 *   客户询价 → (向供应商询价 PRTH) → PFTH 报价, the costs of the Incoterm on lines of their own → 客户确认 PFI 或下 PO
 *   → 收预付款、开收据 → 向供应商下 POTH → 入库（分批）→ 出库（分批）→ 装箱单 DNTH → 确认出运 → 上传海关回执
 *   → 收尾款 RCTH → 关单. No TITH anywhere; the customer never gets a QTTH quotation.
 *   npx tsx scripts/dev/probe-intl-trade.ts
 */
import { prisma } from "../../src/lib/db";
import { createServiceOrder, confirmCustomerPo, poLinesFromQuote } from "../../src/server/slm";

import { recordStockDoc } from "../../src/server/scm";
import { addExportDocs, advanceOpen, confirmShipment, issueShipment, proformaGaps, proformaSignature, saveProforma, setProformaTerms, shipmentFor } from "../../src/server/export";
import { createPurchaseOrder, createSupplier, sendPurchaseOrder, skuGaps } from "../../src/server/purchasing";
import { approvePo, receivePurchaseOrder } from "./_probe";
import { reportsFor } from "../../src/lib/order-steps";
import { chainOf } from "../../src/lib/doc-chain";
import { advanceServiceOrder } from "../../src/server/slm";
import { issueTaxInvoice } from "./_probe";
import { recordPayment } from "./_probe";
import { buildFields } from "../../src/server/reports";
import { allocateNumber } from "../../src/lib/numbering-db";
import { setQuoteLines } from "./_probe";

const assert = (c: unknown, m: string) => { if (!c) throw new Error(`INTL FAIL: ${m}`); console.log("  ok  " + m); };
async function refused(f: () => Promise<unknown>, re: RegExp, m: string) {
  try { await f(); } catch (e) { assert(re.test((e as Error).message), `${m} (${(e as Error).message.slice(0, 90)})`); return; }
  throw new Error(`INTL FAIL: ${m} — was not refused`);
}

async function main() {
  const md = await prisma.employee.findFirstOrThrow({ where: { role: "MD", active: true } });
  const entity = await prisma.legalEntity.findUniqueOrThrow({ where: { countryCode: "TH" } });
  const stamp = Date.now().toString().slice(-6);
  const customer = await prisma.$transaction(async (tx) => {
    const code = await allocateNumber(tx, { prefix: "C", createdByEmployeeCode: md.code, entityId: entity.id });
    return tx.customer.create({ data: { code, entityId: entity.id, name: `PT Sinar Probe ${stamp}`, addressEn: "Jl. Industri 7, Jakarta, Indonesia", paymentTermDays: 0 } });
  });
  const a = await prisma.part.create({ data: { binLocation: "T-01", sku: `SIE-G120X-${stamp}`, vendorPartNo: "6SL3210-1PE23-8UL0", name: "SINAMICS G120 PM240-2 18.5 kW", lastCost: 900 } });
  const b = await prisma.part.create({ data: { binLocation: "T-01", sku: `SIE-CU240X-${stamp}`, vendorPartNo: "6SL3244-0BB13-1PA1", name: "CU240E-2 PN", lastCost: 270 } });
  const terms = { currency: "USD", incoterm: "FOB", place: "Laem Chabang", destCountry: "Indonesia", destPort: "Jakarta", shipMode: "SEA", paymentTerms: "T/T, balance before shipment", paymentDays: 30, advancePct: 30 };

  console.log("1. order with trade terms, HS code and origin on the inquiry lines");
  await refused(() => createServiceOrder({ createdByEmployeeCode: md.code, customerId: customer.id, mode: "INTERNATIONAL_TRADE", replacesEquipment: false, requestLines: [{ sku: a.sku, qty: 1 }], tradeTerms: { ...terms, incoterm: "FOT" } }), /BAD_INCOTERM/, "unknown Incoterm refused");
  await refused(() => createServiceOrder({ createdByEmployeeCode: md.code, customerId: customer.id, mode: "INTERNATIONAL_TRADE", replacesEquipment: false, requestLines: [{ sku: a.sku, qty: 1 }], tradeTerms: { ...terms, place: "" } }), /TRADE_TERMS_REQUIRED:place/, "the named place is required");
  const o = await createServiceOrder({ createdByEmployeeCode: md.code, customerId: customer.id, mode: "INTERNATIONAL_TRADE", replacesEquipment: false, customerRef: `SE-RFQ-${stamp}`, tradeTerms: terms,
    requestLines: [{ sku: a.sku, description: a.name, qty: 4, unit: "pcs", hsCode: "8504.40.90", origin: "de" }, { sku: b.sku, qty: 4, unit: "pcs", hsCode: "8537.10", origin: "DE" }] });
  const row = await prisma.serviceOrder.findUniqueOrThrow({ where: { id: o.id } });
  assert(row.mode === "INTERNATIONAL_TRADE" && row.currency === "USD" && (row.tradeTerms as { incoterm: string }).incoterm === "FOB", "USD order on FOB Laem Chabang");
  assert((row.tradeTerms as { advancePct?: number }).advancePct === 30, "the terms carry the advance: 30 %");
  assert(((row.requestLines as { origin?: string }[])[0]).origin === "DE", "origin kept, upper-cased");

  console.log("2. PFTH 报价: USD, VAT 0 %, the costs of the Incoterm on lines of their own");
  const goods = [
    { partSku: a.sku, description: a.name, qty: 4, unit: "pcs", unitPrice: 1010, unitCost: 900 },
    { partSku: b.sku, description: b.name, qty: 4, unit: "pcs", unitPrice: 305, unitCost: 270 },
  ];
  await setQuoteLines({ serviceOrderNo: o.no, actorCode: md.code, lines: goods });
  const tt0 = (await prisma.serviceOrder.findUniqueOrThrow({ where: { id: o.id } })).tradeTerms as never;
  assert(proformaGaps(tt0, goods).join() === "INLAND,EXPORT_CLEARANCE,ORIGIN_CHARGES", "FOB asks for inland transport, export clearance and loading — goods alone do not answer the term");
  const pf0 = await saveProforma(o.no, md.code);
  assert(/^PFTH/.test(pf0.no) && pf0.made && (await prisma.invoice.count({ where: { serviceOrderId: o.id } })) === 0, `the quote is the proforma invoice ${pf0.no}; nothing is owed on it yet`);
  await refused(() => confirmCustomerPo({ no: o.no, actorCode: md.code, poLines: [], agreed: true }), /INCOTERM_CHARGES:INLAND,EXPORT_CLEARANCE,ORIGIN_CHARGES/, "the customer cannot be held to a PFTH that leaves the costs of the term open");
  // the customer asks for CIF Jakarta instead: the offer changes, the paper keeps its number
  const sig0 = await proformaSignature(o.no);
  await setProformaTerms({ no: o.no, actorCode: md.code, terms: { incoterm: "CIF", place: "Jakarta", chargesIncluded: ["INLAND", "EXPORT_CLEARANCE", "ORIGIN_CHARGES"] } });
  const lines = [...goods, { description: "Ocean freight to Jakarta", qty: 1, unit: "lot", unitPrice: 300, unitCost: 300, charge: "MAIN_CARRIAGE" }, { description: "Cargo insurance", qty: 1, unit: "lot", unitPrice: 40, unitCost: 30, charge: "INSURANCE" }];
  await setQuoteLines({ serviceOrderNo: o.no, actorCode: md.code, lines });
  const pf1 = await saveProforma(o.no, md.code, sig0);
  const q = await prisma.serviceOrder.findUniqueOrThrow({ where: { id: o.id }, include: { lines: { orderBy: { lineNo: "asc" } } } });
  assert(pf1.no === pf0.no && pf1.rev === 1 && !pf1.made, `changed to CIF Jakarta: the same ${pf1.no}, Rev. 1`);
  assert((await saveProforma(o.no, md.code, await proformaSignature(o.no))).rev === 1, "a save that changes nothing is not a revision");
  assert(Number(q.vatAmount) === 0 && Number(q.total) === 5600 && q.marginApproval === "NOT_NEEDED", `USD ${Number(q.total)} CIF without VAT; freight passed on at cost does not ask for the MD (${(Number(q.marginPct) * 100).toFixed(1)} % on the whole)`);
  assert(q.lines.filter((l) => l.charge).map((l) => l.charge).join() === "MAIN_CARRIAGE,INSURANCE" && proformaGaps(q.tradeTerms as never, q.lines.map((l) => ({ charge: l.charge, qty: Number(l.qty), unitPrice: Number(l.unitPrice) }))).length === 0, "CIF is answered: freight and insurance as lines, the rest declared in the price of the goods");
  assert((await skuGaps(o.no)).length === 0, "freight and insurance are not goods: nobody is asked for their part number");
  const po0 = await poLinesFromQuote(o.no);
  assert(po0.filter((l) => l.isService).length === 2 && po0.filter((l) => !l.isService).length === 2, "…and they are not delivered: 2 goods lines, 2 cost lines");
  const offer = await buildFields(pf0.no);
  const od = offer.values.L_DESC as string[], oa = offer.values.L_AMOUNT as string[];
  assert(offer.template === "35A" && od.join("|") === `${a.name}|${b.name}|Value of goods|Ocean freight to Jakarta|Cargo insurance` && oa[2] === "5,260.00" && offer.values.TOTAL === "5,600.00" && offer.values.INCOTERM_CODE === "CIF Jakarta", "the offer prints: goods, value of goods 5,260.00, freight, insurance — TOTAL CIF Jakarta 5,600.00");
  assert(String(offer.values.ISSUE_DATE).includes("Rev. 1") && String(offer.values.PAYMENT_TERMS).includes("Advance 30% USD 1,680.00, balance USD 3,920.00") && String(offer.values.INCOTERMS).includes("Goods price includes: inland transport, export clearance, origin handling") && !["DOC_NO", "CUSTOMER_PO", "INCOTERMS", "PAYMENT_TERMS", "ISSUE_DATE"].some((k) => String(offer.values[k]).includes(o.no)), "…Rev. 1, the advance of USD 1,680.00, what is in the goods price — and our QTTH number in none of the fields the paper prints");
  assert((offer.values.L_HS as string[])[0] === "8504.40.90" && offer.values.PACKING_LIST_NO === "—", "HS codes from the inquiry, before any shipment");
  assert(reportsFor({ type: "QT", templateCode: "30" }, false, true, "INTERNATIONAL_TRADE").length === 0, "the order offers no QTTH quotation to print");
  await refused(() => issueShipment({ no: o.no, actorCode: md.code, shipMode: "SEA", portLoading: "Laem Chabang", portDischarge: "Jakarta", etd: "2026-12-01", lines: [] }), /SHIPMENT_TOO_EARLY/, "no shipment before the customer agrees");

  console.log("3. 客户确认 PFI → the PFTH is owed; 收预付款 before the POTH leaves");
  await confirmCustomerPo({ no: o.no, actorCode: md.code, poLines: [], agreed: true, note: "confirmed by e-mail" });
  const pf = await prisma.invoice.findFirstOrThrow({ where: { serviceOrderId: o.id } });
  const o3 = await prisma.serviceOrder.findUniqueOrThrow({ where: { id: o.id } });
  assert(pf.no === pf0.no && pf.currency === "USD" && Number(pf.amountDue) === 5600 && !pf.taxInvoiceId && o3.status === "IN_PROGRESS" && !o3.simpleFlow, `confirmed without a PO number: ${pf.no} is now owed, USD 5,600, no TITH; not the simple repair route`);
  await refused(() => setProformaTerms({ no: o.no, actorCode: md.code, terms: { incoterm: "FOB" } }).then(async (t) => { if (t.incoterm === "CIF") throw new Error("TERMS_KEPT"); }), /TERMS_KEPT/, "after the customer agreed the Incoterm stays");
  await refused(() => setQuoteLines({ serviceOrderNo: o.no, actorCode: md.code, lines }), /QUOTE_AFTER_INVOICE/, "…and so do the prices");
  const adv0 = await advanceOpen(o.id);
  assert(adv0.due === 1680 && adv0.open === 1680, "30 % advance: USD 1,680 to come");
  const sup = await createSupplier({ actorCode: md.code, name: `Probe Drives Supply ${stamp}`, currency: "THB" });
  const po = await createPurchaseOrder({ actorCode: md.code, supplierId: sup.id, serviceOrderNo: o.no, currency: "THB", lines: [{ partSku: a.sku, description: a.name, qty: 4, unit: "pcs", unitPrice: 31000 }, { partSku: b.sku, description: b.name, qty: 4, unit: "pcs", unitPrice: 9300 }] });
  assert(!!po, `the PFTH does not settle the order: POTH ${po!.no} is drafted (this was refused as ORDER_SETTLED until 2026-11-30)`);
  await approvePo(po!.no);
  await refused(() => sendPurchaseOrder({ no: po!.no, actorCode: md.code }), /ADVANCE_FIRST:USD 1680\.00/, "the POTH does not leave before the advance is in");
  const adv = await recordPayment({ invoiceNo: pf.no, actorCode: md.code, paidAt: new Date(), paidAmount: 1680, bankRef: `TT-ADV-${stamp}` });
  assert(!adv.settled && /^(TEST-)?RCTH/.test(adv.receiptNo) && (await advanceOpen(o.id)).open === 0, `advance in, receipt ${adv.receiptNo}`);
  assert((await sendPurchaseOrder({ no: po!.no, actorCode: md.code })).status === "SENT", "now the POTH goes to the supplier");

  console.log("4. 入库、出库 — in batches");
  const in1 = await receivePurchaseOrder({ poNo: po!.no, actorCode: md.code, received: [{ lineNo: 1, qty: 4 }, { lineNo: 2, qty: 1 }] });
  const in2 = await receivePurchaseOrder({ poNo: po!.no, actorCode: md.code, received: [{ lineNo: 2, qty: 3 }] });
  assert(in1.ibthNo !== in2.ibthNo && in1.status === "PARTIAL" && in2.status === "RECEIVED", `two receipts ${in1.ibthNo}, ${in2.ibthNo}: partial, then the POTH is received in full`);
  const out1 = await recordStockDoc({ actorCode: md.code, direction: "OUT", serviceOrderNo: o.no, lines: [{ partSku: a.sku, qty: 4 }] });
  const out2 = await recordStockDoc({ actorCode: md.code, direction: "OUT", serviceOrderNo: o.no, lines: [{ partSku: b.sku, qty: 4 }] });
  assert(out1.no !== out2.no, `two issues ${out1.no}, ${out2.no}`);

  console.log("5. shipment: PL; customs data required");
  const pre = await shipmentFor(o.no);
  assert(pre.shipping.lines.length === 2 && pre.shipping.lines[0].hsCode === "8504.40.90", "the packing list carries the goods only — no freight line — with HS code and origin");
  const keys = pre.shipping.lines.map((l) => l.key);
  await refused(() => issueShipment({ no: o.no, actorCode: md.code, shipMode: "SEA", portLoading: "Laem Chabang", portDischarge: "Jakarta", etd: "2026-12-01", lines: [{ key: keys[0], packages: 2, netKg: 60, grossKg: 50 }] }), /SHIPMENT_INCOMPLETE:.*WEIGHT:1.*PACKAGES:2/, "gross below net and missing packages refused");
  const packing = [{ key: keys[0], packages: 2, netKg: 60, grossKg: 68 }, { key: keys[1], packages: 1, netKg: 4, grossKg: 5.5 }];
  const s1 = await issueShipment({ no: o.no, actorCode: md.code, shipMode: "SEA", portLoading: "Laem Chabang", portDischarge: "Jakarta", packageKind: "carton", marks: `SINAR\nJAKARTA\nC/NO. 1-3`, cbm: 0.42, etd: "2026-12-01", lines: packing });
  assert(s1.invoiceNo === pf.no && /^DNTH/.test(s1.dnNo) && (await prisma.document.count({ where: { serviceOrderId: o.id, type: "IV" } })) === 0, `PL ${s1.dnNo}; the invoice stays ${pf.no} — no IVTH`);
  const s2 = await issueShipment({ no: o.no, actorCode: md.code, shipMode: "SEA", portLoading: "Laem Chabang", portDischarge: "Tanjung Priok", etd: "2026-12-02", vessel: "WAN HAI 305 / 112S", lines: packing });
  assert(s2.dnNo === s1.dnNo && (await prisma.invoice.count({ where: { serviceOrderId: o.id } })) === 1, "saving again updates the same DNTH; one invoice");

  console.log("6. B/L → accepted, locked; customs papers; balance; closed");
  await refused(() => confirmShipment({ no: o.no, actorCode: md.code, blNo: " ", shippedAt: "2026-12-02" }), /BL_NO/, "B/L number required");
  await confirmShipment({ no: o.no, actorCode: md.code, blNo: `WHLC0${stamp}`, shippedAt: "2026-12-02", exportEntryNo: `A0011${stamp}` });
  const done = await prisma.serviceOrder.findUniqueOrThrow({ where: { id: o.id }, include: { deliveries: true } });
  assert(done.status === "INVOICED" && !!done.lockedAt && done.deliveries[0].status === "SIGNED", "shipped → locked, the PL counts as signed by the carrier");
  await refused(() => issueTaxInvoice({ serviceOrderNo: o.no, actorCode: md.code }), /EXPORT_NO_TAX_INVOICE/, "no TITH for an export");
  await refused(() => advanceServiceOrder(o.no, "CLOSED", md.code), /EXPORT_CLOSE_BLOCKED:UNPAID,EXPORT_PACKING_LIST,EXPORT_BL,EXPORT_ENTRY/, "not closed with the balance open and the customs papers missing");
  for (const kind of ["EXPORT_PACKING_LIST", "EXPORT_BL", "EXPORT_ENTRY"]) await addExportDocs({ no: o.no, actorCode: md.code, kind, files: [{ name: `${kind}.pdf`, url: `/uploads/probe-${kind}.pdf` }] });
  await refused(() => advanceServiceOrder(o.no, "CLOSED", md.code), /EXPORT_CLOSE_BLOCKED:UNPAID$/, "customs papers in; the balance is still open");
  const bal = await recordPayment({ invoiceNo: pf.no, actorCode: md.code, paidAt: new Date(), paidAmount: 3920, bankRef: `TT-BAL-${stamp}` });
  assert(bal.settled && bal.receiptNo !== adv.receiptNo, `balance USD 3,920 in, receipt ${bal.receiptNo}`);
  assert((await advanceServiceOrder(o.no, "CLOSED", md.code)).status === "CLOSED", "shipped, papers uploaded, paid in full → closed");

  console.log("7. documents and the chain");
  const ci = await buildFields(pf.no, "33");
  assert(ci.template === "33" && (ci.values.L_HS as string[])[0] === "8504.40.90" && String(ci.values.TRANSPORT_DOC).includes("B/L WHLC0") && ci.values.TOTAL === "5,600.00", "commercial invoice for customs: same number, HS codes, B/L, CIF total");
  const pl = await buildFields(s1.dnNo);
  assert(pl.template === "34" && pl.values.TOTAL_PACKAGES === "3 carton" && pl.values.TOTAL_GROSS === "73.5 kg" && pl.values.INVOICE_NO === pf.no, "packing list: 3 cartons, 73.5 kg gross, the PFTH number");
  const docs = await prisma.document.findMany({ where: { serviceOrderId: o.id, voidedAt: null }, orderBy: { issuedAt: "asc" }, select: { no: true, type: true } });
  const chain = chainOf("INTERNATIONAL_TRADE", docs, { customerPo: "PFI", advance: { asked: true, nos: [adv.receiptNo] }, customs: "3/3" });
  assert(chain.map((c) => c.key).join(" ") === "ENQ PR PF CPO ADV PO IB OB DN CUS RC", "the chain: 客户询价 → 询价 → PFTH → 客户确认 → 预付款 → POTH → 入库 → 出库 → 装箱单 → 海关回执 → 尾款");
  assert(chain.find((c) => c.key === "ADV")!.docs[0].no === adv.receiptNo && chain.find((c) => c.key === "RC")!.docs.map((x) => x.no).join() === bal.receiptNo && chain.find((c) => c.key === "ENQ")!.docs[0].no === o.no && chain.every((c) => c.done || c.optional), "the advance receipt under 预付款, the balance under 尾款, the order number under 客户询价; every step done");
  console.log(`\nINTL TRADE PASSED — ${o.no} · ${pf.no} · ${s1.dnNo} · ${adv.receiptNo} · ${bal.receiptNo}`);
  process.exit(0);
}
main().catch((e) => { console.error(e); process.exit(1); });
