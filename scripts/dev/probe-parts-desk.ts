/**
 * 备件询价走默认供应商 against a real database (朱总 2026-12-29, rules 129–133): a trade inquiry raises a PRTH that shows in
 * the default supplier's portal and has a link without a sign-in; the supplier quotes in its own currency, the cost
 * lands on the customer's quote in the order's currency; the customer's PO makes the draft POTH and starts 24 hours of
 * comparing; the POTH goes to the MD when they are over; the supplier tells us the waybill.
 *   npx tsx scripts/dev/probe-parts-desk.ts
 */
import { prisma } from "../../src/lib/db";
import { allocateNumber } from "../../src/lib/numbering-db";
import { createServiceOrder, confirmCustomerPo, poLinesFromQuote } from "../../src/server/slm";
import { createSupplier, sendPurchaseOrder } from "../../src/server/purchasing";
import { closeCompares, comparesOpen, purchasingWork, openInquiry, partsInquiries, partsInquiry, partsWaiting, saveShipment, setPartsDefault, shareOf, submitPartsQuote } from "../../src/server/parts-desk";
import { xlsx } from "../../src/lib/xlsx-lite";
import { rateFor } from "../../src/server/fx";
import { approvePo, setQuoteLines } from "./_probe";

const assert = (c: unknown, m: string) => { if (!c) throw new Error(`PARTS-DESK FAIL: ${m}`); console.log("  ok  " + m); };
async function refused(f: () => Promise<unknown>, re: RegExp, m: string) {
  try { await f(); } catch (e) { assert(re.test((e as Error).message), `${m} (${(e as Error).message})`); return; }
  throw new Error(`PARTS-DESK FAIL: ${m} — was not refused`);
}

async function main() {
  const md = await prisma.employee.findFirstOrThrow({ where: { role: "MD", active: true } });
  const entity = await prisma.legalEntity.findUniqueOrThrow({ where: { countryCode: "TH" } });
  const stamp = Date.now().toString().slice(-6);
  // a rate for the day, so that CNY → THB is known (5 THB a yuan: 1 THB = 0.2 CNY)
  await prisma.fxRate.deleteMany({ where: { note: { startsWith: "probe " } } });
  await prisma.fxRate.create({ data: { rateDate: new Date(new Date().toISOString().slice(0, 10)), currency: "THB", rateToCny: 0.2, source: "MANUAL", setBy: md.code, note: `probe ${stamp}` } }).catch(() => null); // a hand-set rate of the day stands: the probe reads whichever is in force
  const thb = (await rateFor("THB"))!.rateToCny, inThb = (cny: number) => Math.round((cny / thb) * 100) / 100;
  const customer = await prisma.$transaction(async (tx) => {
    const code = await allocateNumber(tx, { prefix: "C", createdByEmployeeCode: md.code, entityId: entity.id });
    return tx.customer.create({ data: { code, entityId: entity.id, name: `Parts Desk Probe ${stamp} Co.`, taxId: `01055${Date.now().toString().slice(-8)}`, branchCode: "00000", paymentTermDays: 30 } });
  });
  const a = await prisma.part.create({ data: { binLocation: "T-01", sku: `PD-A-${stamp}`, vendorPartNo: `VPN-A-${stamp}`, name: "Contactor 3RT 37 kW" } });
  const b = await prisma.part.create({ data: { binLocation: "T-01", sku: `PD-B-${stamp}`, vendorPartNo: `VPN-B-${stamp}`, name: "Proximity switch M18" } });

  console.log("1. the default parts supplier");
  const made = await createSupplier({ actorCode: md.code, name: `Probe Parts Trading ${stamp}`, currency: "CNY", countryCode: "CN" } as Parameters<typeof createSupplier>[0]);
  const sup = await prisma.supplier.findUniqueOrThrow({ where: { id: (made as { id: string }).id } });
  await setPartsDefault({ supplierCode: sup.code!, actorCode: md.code, on: true });
  assert((await prisma.supplier.count({ where: { partsDefault: true, OR: [{ entityId: sup.entityId }, { entityId: null }] } })) === 1, `${sup.code} is the one default parts supplier`);
  const login = await prisma.supplierLogin.create({ data: { supplierId: sup.id, name: "Probe Seller", login: `${sup.code}-1`, passwordHash: "x" } });
  const me = { id: login.id, login: login.login, name: login.name, supplierId: sup.id };

  console.log("2. a trade inquiry → PRTH shown to it, with a link");
  const o = await createServiceOrder({ createdByEmployeeCode: md.code, customerId: customer.id, mode: "DOMESTIC_TRADE", replacesEquipment: false, customerRef: `RFQ-${stamp}`, requestLines: [{ sku: a.sku, description: a.name, qty: 4, unit: "pcs" }, { sku: b.sku, description: b.name, qty: 10, unit: "pcs" }] });
  const inq = await prisma.purchaseInquiry.findFirstOrThrow({ where: { serviceOrderId: o.id } });
  assert(inq.kind === "PARTS" && inq.askedSupplierId === sup.id && !inq.supplierId && !!inq.shareToken, `${inq.no} is shown to the default supplier and has a link`);
  const share = await shareOf(inq.no);
  assert(share?.asked?.code === sup.code && share.link.endsWith(`/partner/open/${inq.shareToken}`), "the buyer's page shows who it went to and the link");
  assert((await partsWaiting()).some((w) => w.no === inq.no && w.supplier === sup.name && !!w.link), "the MD's notice has it with the link while no answer is in");
  const pub = await openInquiry(inq.shareToken!);
  assert(pub?.no === inq.no && pub.lines.length === 2 && pub.lines[0].vendorPartNo === a.vendorPartNo, "the link shows the goods");
  const leak = JSON.stringify(pub);
  assert(!leak.includes(customer.name) && !leak.includes(o.no) && !leak.includes(`RFQ-${stamp}`) && !/price|cost|note/i.test(Object.keys(pub!).join()), "the link carries no customer, no order number, no price and no note");
  assert((await openInquiry("nope")) === null && (await openInquiry("A".repeat(24))) === null, "a wrong link shows nothing");
  assert(xlsx(pub!.no, [["No."], [1]]).length > 500, "the spreadsheet is written");

  console.log("3. the supplier's portal: its inquiry, its quote in CNY");
  const mine = await partsInquiries(me);
  assert(mine.length === 1 && mine[0].no === inq.no && mine[0].state === "TO_QUOTE" && !JSON.stringify(mine).includes(customer.name), "the supplier sees its inquiry, to quote — and no customer");
  const other = await prisma.supplierLogin.create({ data: { supplierId: (await prisma.supplier.create({ data: { name: `Other ${stamp}`, code: `STHX${stamp}` } })).id, name: "Other", login: `STHX${stamp}-1`, passwordHash: "x" } });
  assert((await partsInquiry({ id: other.id, login: other.login, name: other.name, supplierId: other.supplierId }, inq.no)) === null, "another supplier does not see it");
  await refused(() => submitPartsQuote(me, inq.no, { lines: [{ lineNo: 1, unitPrice: 0 }, { lineNo: 2, unitPrice: 30 }], leadTimeDays: 7 }), /PARTS_QUOTE_PRICE:1/, "a line needs a price or 不能供");
  await refused(() => submitPartsQuote(me, inq.no, { lines: [{ lineNo: 1, unitPrice: 100 }], leadTimeDays: 0 }), /PARTNER_QUOTE_DAYS/, "the lead time is asked");
  const first = await submitPartsQuote(me, inq.no, { lines: [{ lineNo: 1, unitPrice: 1000 }, { lineNo: 2, unitPrice: 30 }], leadTimeDays: 7, validDays: 30, quoteNo: `SQ-${stamp}` });
  assert(first.currency === "CNY" && first.subtotal === 4300 && first.taken, "the quote is in, CNY 4,300.00, and taken as the cost");
  const drafted = await prisma.serviceOrder.findUniqueOrThrow({ where: { id: o.id }, include: { lines: { orderBy: { lineNo: "asc" } } } });
  assert(drafted.lines.length === 2 && Number(drafted.lines[0].unitCost) === inThb(1000) && Number(drafted.lines[1].unitCost) === inThb(30), `the customer's quote is drafted with the cost in THB by the day's rate (${drafted.lines.map((l) => Number(l.unitCost)).join(", ")})`);
  assert(Number(drafted.lines[0].unitPrice) > inThb(1000), "and a price above the cost");
  const again = await submitPartsQuote(me, inq.no, { lines: [{ lineNo: 1, unitPrice: 900 }, { lineNo: 2, unitPrice: 30 }], leadTimeDays: 5 });
  assert(again.taken && (await prisma.supplierQuote.count({ where: { inquiryId: inq.id } })) === 1, "a new entry replaces the earlier one");
  assert((await partsInquiry(me, inq.no))?.state === "QUOTED", "the supplier sees it as quoted");

  console.log("4. the customer's PO: draft POTH, 24 hours of comparing, then the MD");
  await setQuoteLines({ serviceOrderNo: o.no, actorCode: md.code, lines: [{ partSku: a.sku, description: a.name, qty: 4, unit: "pcs", unitPrice: 7000, unitCost: 4500 }, { partSku: b.sku, description: b.name, qty: 10, unit: "pcs", unitPrice: 250, unitCost: 150 }] });
  await confirmCustomerPo({ no: o.no, actorCode: md.code, customerRef: `PO-${stamp}`, poLines: await poLinesFromQuote(o.no) });
  const po = await prisma.purchaseOrder.findFirstOrThrow({ where: { inquiryId: inq.id } });
  assert(po.status === "DRAFT" && po.supplierId === sup.id && po.currency === "CNY" && Number(po.subtotal) === 3900, `${po.no} is drafted to the supplier in its currency (CNY 3,900.00)`);
  const after = await prisma.purchaseInquiry.findUniqueOrThrow({ where: { id: inq.id } });
  const hours = (after.compareBy!.getTime() - Date.now()) / 3_600_000;
  assert(hours > 23.9 && hours <= 24, "the 24 hours run from the customer's PO");
  assert((await comparesOpen()).some((c) => c.no === inq.no && !c.over && !c.asked), "purchasing has it in its notices");
  const work = (await purchasingWork()).find((x) => x.no === inq.no);
  assert(!!work && work.compare?.draftOrders[0] === po.no && work.quotes.length === 1 && work.quotes[0].chosen && work.lines.length === 2 && !JSON.stringify(work).includes(customer.name) && !JSON.stringify(work).includes(o.no), "the purchasing colleagues' worklist has it — goods, quotes, deadline, draft POTH — and no customer");
  assert((await partsInquiry(me, inq.no))?.orders.length === 0, "the supplier sees no order while it is a draft");
  assert((await closeCompares()) === 0 && !(await prisma.purchaseOrder.findUniqueOrThrow({ where: { id: po.id } })).approvalAskedAt, "nothing is asked of the MD while the 24 hours run");
  await closeCompares(new Date(Date.now() + 25 * 3_600_000));
  const asked = await prisma.purchaseOrder.findUniqueOrThrow({ where: { id: po.id } });
  assert(!!asked.approvalAskedAt && asked.approvalAskedBy === "SYSTEM" && !asked.approvedAt && asked.status === "DRAFT", "when they are over the draft goes to the MD — asked, not approved");

  console.log("5. approved and sent: the supplier's order and the waybill");
  await approvePo(po.no);
  await sendPurchaseOrder({ no: po.no, actorCode: md.code });
  const ord = (await partsInquiry(me, inq.no))!;
  assert(ord.state === "ORDERED" && ord.orders[0]?.no === po.no && ord.orders[0].subtotal === 3900, "the supplier sees its order");
  await refused(() => saveShipment(me, po.no, {}), /SHIPMENT_EMPTY/, "an empty shipping note is refused");
  await refused(() => saveShipment({ id: other.id, login: other.login, name: other.name, supplierId: other.supplierId }, po.no, { trackingNo: "X" }), /PARTNER_ORDER_UNKNOWN/, "another supplier cannot write on it");
  await saveShipment(me, po.no, { shippedAt: "2027-01-05", etaAt: "2027-01-12", carrier: "SF Express", trackingNo: `SF${stamp}` });
  const shipped = await prisma.purchaseOrder.findUniqueOrThrow({ where: { id: po.id } });
  assert((shipped.shipment as { trackingNo?: string })?.trackingNo === `SF${stamp}` && shipped.expectedAt?.toISOString().slice(0, 10) === "2027-01-12", "the waybill and the arrival day are on the POTH");
  await refused(() => submitPartsQuote(me, inq.no, { lines: [{ lineNo: 1, unitPrice: 1 }], leadTimeDays: 1 }), /PARTNER_QUOTE_FIXED|INQUIRY_CLOSED/, "an ordered inquiry takes no new quote");

  console.log("6. without a default supplier nothing changes");
  await setPartsDefault({ supplierCode: sup.code!, actorCode: md.code, on: false });
  const o2 = await createServiceOrder({ createdByEmployeeCode: md.code, customerId: customer.id, mode: "DOMESTIC_TRADE", replacesEquipment: false, requestLines: [{ sku: a.sku, description: a.name, qty: 1, unit: "pcs" }] });
  const inq2 = await prisma.purchaseInquiry.findFirstOrThrow({ where: { serviceOrderId: o2.id } });
  assert(!inq2.askedSupplierId && !!inq2.shareToken, "the PRTH is raised as before, shown to nobody, with its link");
  await prisma.fxRate.deleteMany({ where: { note: `probe ${stamp}` } });
  console.log("PARTS-DESK OK");
}
main().catch((e) => { console.error(e); process.exit(1); }).finally(() => prisma.$disconnect());
