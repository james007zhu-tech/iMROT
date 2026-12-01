/**
 * 供应商门户 第一步 — 追踪 (朱总 2026-11-30): ATH → ERTH → PRTH (the handover to ONE partner, before the quote) → the
 * partner's quote on the PRTH → QTTH → 客户 PO → POTH (takes the custody over) → the partner delivers in batches, every
 * machine tied to ATH · ERTH · PRTH · POTH → the last invoice waits for all machines → paid in full = POTH closed and
 * the warranty starts. Declined by the customer: back unrepaired on the PRTH, nothing paid.
 *   npx tsx scripts/dev/probe-partner-handover.ts
 */
import { prisma } from "../../src/lib/db";
import { thaiTaxIdFrom } from "../../src/lib/supplier";
import { onboardAsset } from "../../src/server/alm";
import { createServiceOrder, confirmCustomerPo, poLinesFromQuote } from "../../src/server/slm";
import { receiveEquipment } from "../../src/server/slm-docs";
import { addSupplierQuote, createSupplier, selectSupplierQuote } from "../../src/server/purchasing";
import { handOverToPartner, machinesAtPartners, recordRetest, registerSupplierInvoice, returnFromHandover, returnFromPartner, savePartnerProfile, custodyForOrder } from "../../src/server/srm";
import { createEmployee } from "../../src/server/opd";
import { allocateNumber } from "../../src/lib/numbering-db";
import { setQuoteLines, payInvoice, approvePo } from "./_probe";

const assert = (c: unknown, m: string) => { if (!c) throw new Error(`HANDOVER FAIL: ${m}`); console.log("  ok  " + m); };
const refused = async (fn: () => Promise<unknown>, re: RegExp, m: string) => { try { await fn(); } catch (e) { assert(re.test((e as Error).message), `${m} (${(e as Error).message.split("\n")[0].slice(0, 80)})`); return; } throw new Error(`HANDOVER FAIL: ${m} — was not refused`); };
const photo = (n: string) => [{ name: `${n}.jpg`, url: `/api/uploads/probe-${n}.jpg` }];

async function main() {
  const md = await prisma.employee.findUniqueOrThrow({ where: { code: "ETH2611001" } });
  const entity = await prisma.legalEntity.findUniqueOrThrow({ where: { countryCode: "TH" } });
  const stamp = Date.now().toString().slice(-6);
  const fin = await createEmployee({ actorCode: md.code, entityCode: "DCiT", name: `Handover Probe Fin ${stamp}`, role: "FINANCE", email: `hf${stamp}@dcit.test`, password: "probe123" });
  const customer = await prisma.$transaction(async (tx) => { const code = await allocateNumber(tx, { prefix: "C", createdByEmployeeCode: md.code, entityId: entity.id }); return tx.customer.create({ data: { code, entityId: entity.id, name: `Handover Tyre Co ${stamp}`, taxId: `01088${Date.now().toString().slice(-8)}`, branchCode: "00000", paymentTermDays: 30 } }); });
  const model = await prisma.model.findFirstOrThrow();
  const mk = (n: number) => onboardAsset({ createdByEmployeeCode: md.code, type: "MOTOR", serialNumber: `HO-${stamp}-${n}`, modelId: model.id, customerId: customer.id, origin: "TAKEOVER" });
  const [m1, m2, m3] = [await mk(1), await mk(2), await mk(3)];
  const a = await createSupplier({ actorCode: md.code, name: `Rayong Rewind ${stamp}`, taxId: thaiTaxIdFrom(`01066${stamp}0`.padEnd(12, "0").slice(0, 12)), address: "Rayong" });
  const b = await createSupplier({ actorCode: md.code, name: `Chonburi Motor ${stamp}`, address: "Chonburi" });
  for (const s of [a, b]) await savePartnerProfile({ code: s.code!, actorCode: md.code, isPartner: true, capabilities: ["MOTOR"], countryCode: "TH" });

  console.log("1. 交接: the machines go to one partner on the PRTH, before any quote");
  const o = await createServiceOrder({ createdByEmployeeCode: md.code, customerId: customer.id, assetCodes: [m1.code, m2.code, m3.code], mode: "PARTNER_REPAIR", partnerReason: "motor rewinding", reportedSymptom: "overheats" });
  const base = { no: o.no, actorCode: md.code, supplierId: a.id, deliveredBy: "Fluke", receivedBy: "Khun Somchai", at: new Date(Date.now() - 20 * 86_400_000), place: "Rayong Rewind workshop" };
  await refused(() => handOverToPartner({ ...base, items: [{ assetCode: m1.code, photos: photo("m1") }] }), /HANDOVER_NEEDS_ERTH/, "a machine that never came in on an ERTH is not handed over");
  const ers: Record<string, string> = {};
  for (const m of [m1, m2, m3]) ers[m.code] = (await receiveEquipment({ serviceOrderNo: o.no, assetCode: m.code, actorCode: md.code, accessories: "Fan cover × 1", condition: "dusty", serialChecked: true })).sourceDocNo!;
  await refused(() => handOverToPartner({ ...base, items: [{ assetCode: m1.code, photos: [] }] }), /HANDOVER_NEEDS_PHOTO/, "…nor one without a photo");
  await refused(() => handOverToPartner({ ...base, receivedBy: " ", items: [{ assetCode: m1.code, photos: photo("m1") }] }), /HANDOVER_NEEDS:receivedBy/, "…nor without the person who took it");
  const ho = await handOverToPartner({ ...base, items: [m1, m2, m3].map((m, i) => ({ assetCode: m.code, photos: photo(`m${i + 1}`), accessories: "Fan cover × 1", condition: "dusty" })) });
  const inq = await prisma.purchaseInquiry.findUniqueOrThrow({ where: { no: ho.no } });
  const h = inq.handover as { items: { assetCode: string; erNo: string; serial: string }[]; receivedBy: string; place: string };
  assert(/^PRTH/.test(ho.no) && inq.kind === "SUBCONTRACT" && inq.supplierId === a.id && h.items.length === 3 && h.items.every((i) => i.erNo === ers[i.assetCode] && i.serial.startsWith("HO-")), `${ho.no}: three machines to one partner, each with its serial number and its ERTH; dated 20 days back (a machine already out there is entered the same way)`);
  await refused(() => handOverToPartner({ ...base, items: [{ assetCode: m1.code, photos: photo("m1") }] }), /SUBCONTRACT_INQUIRY_OPEN/, "a machine is in one pair of hands: no second handover while this PRTH is open");
  let board = await machinesAtPartners({ id: o.id });
  assert(board.length === 3 && board.every((r) => r.prNo === ho.no && r.poNo === null && r.days >= 19 && r.erNo === ers[r.assetCode]), "the board lists the three machines: partner, PRTH, ERTH, 20 days out");

  console.log("2. the partner's quote on the PRTH → QTTH → 客户 PO → POTH takes the custody over");
  await refused(() => addSupplierQuote({ inquiryNo: ho.no, actorCode: md.code, supplierId: b.id, warrantyDays: 90, lines: [{ lineNo: 1, qty: 1, unitPrice: 1 }] }), /PRTH_ONE_PARTNER/, "another supplier cannot quote on this PRTH");
  const q = await addSupplierQuote({ inquiryNo: ho.no, actorCode: md.code, supplierId: a.id, quoteNo: "RR-7", leadTimeDays: 10, warrantyDays: 90, solution: "rewind", lines: [1, 2, 3].map((n) => ({ lineNo: n, qty: 1, unitPrice: 2000 })) });
  await setQuoteLines({ serviceOrderNo: o.no, actorCode: md.code, warrantyDays: 90, lines: [m1, m2, m3].map((m) => ({ assetCode: m.code, description: "Motor rewind", descriptionLocal: "ซ่อมมอเตอร์", qty: 1, unit: "set", unitPrice: 3500 })) });
  await selectSupplierQuote({ inquiryNo: ho.no, quoteId: q.id, actorCode: md.code });
  await confirmCustomerPo({ no: o.no, actorCode: md.code, customerRef: `PO-${stamp}`, poLines: await poLinesFromQuote(o.no) });
  const po = await prisma.purchaseOrder.findFirstOrThrow({ where: { serviceOrderId: o.id, kind: "SUBCONTRACT" }, include: { milestones: true } });
  assert(po.inquiryId === inq.id && po.milestones.filter((m) => m.stage === "SENT" && m.sourceDocNo === ho.no).length === 3 && (await custodyForOrder(o.no)).every((c) => c.state === "AT_PARTNER"), `${po.no} is raised from ${ho.no} and holds the three machines as sent since the handover — no second 外送 paper`);
  await approvePo(po.no);
  board = await machinesAtPartners({ id: o.id });
  assert(board.length === 3 && board.every((r) => r.poNo === po.no), "the board now shows the POTH next to the PRTH");

  console.log("3. 分批交付: every delivery ties each machine to ATH · ERTH · PRTH · POTH");
  const d1 = await returnFromPartner({ poNo: po.no, actorCode: md.code, assetCodes: [m1.code, m2.code], partnerSigned: "Khun Somchai" });
  const mv1 = await prisma.stockMovement.findMany({ where: { no: d1.no }, orderBy: { lineNo: "asc" } });
  assert(/^IBTH/.test(d1.no) && mv1.length === 2 && mv1.every((m) => m.purchaseOrderId === po.id && m.refNo === ho.no) && d1.machines.every((m) => m.prNo === ho.no && m.erNo === ers[m.assetCode]), `first delivery ${d1.no}: two machines on one paper, each with its ERTH, the PRTH and the POTH`);
  assert((await machinesAtPartners({ id: o.id })).map((r) => r.assetCode).join() === m3.code, "one machine is still out — the board says which");
  await refused(() => returnFromPartner({ poNo: po.no, actorCode: md.code, assetCodes: [m1.code] }), /NOT_AT_PARTNER/, "a machine that is back cannot come back again");
  await recordRetest({ poNo: po.no, actorCode: md.code, assetCode: m1.code, passed: true });
  await recordRetest({ poNo: po.no, actorCode: md.code, assetCode: m2.code, passed: true });

  console.log("4. 付款不要太随意: part invoices as machines pass; the last one waits for every machine");
  const i1 = await registerSupplierInvoice({ poNo: po.no, actorCode: md.code, invoiceNo: `RR-INV-1-${stamp}`, invoiceDate: new Date(), subtotal: 4000 });
  await refused(() => registerSupplierInvoice({ poNo: po.no, actorCode: md.code, invoiceNo: `RR-INV-2-${stamp}`, invoiceDate: new Date(), subtotal: 2000 }), new RegExp(`LAST_INVOICE_WAITS:${m3.code}`), "the invoice that completes the POTH is refused while a machine is still with the partner");
  await payInvoice({ id: i1.id, actorCode: fin.code });
  assert(!(await prisma.purchaseOrder.findUniqueOrThrow({ where: { id: po.id } })).closedAt, "two machines paid: the POTH stays open");
  const d2 = await returnFromPartner({ poNo: po.no, actorCode: md.code, assetCode: m3.code });
  await recordRetest({ poNo: po.no, actorCode: md.code, assetCode: m3.code, passed: true });
  assert(d2.no !== d1.no && (await machinesAtPartners({ id: o.id })).length === 0, `second delivery ${d2.no}: nothing is left with the partner`);
  const i2 = await registerSupplierInvoice({ poNo: po.no, actorCode: md.code, invoiceNo: `RR-INV-2-${stamp}`, invoiceDate: new Date(), subtotal: 2000 });

  console.log("5. 付清 = POTH 关闭, 质保起算");
  await payInvoice({ id: i2.id, actorCode: fin.code });
  const closed = await prisma.purchaseOrder.findUniqueOrThrow({ where: { id: po.id } });
  const days = Math.round((closed.warrantyUntil!.getTime() - closed.closedAt!.getTime()) / 86_400_000);
  assert(!!closed.closedAt && days === 90, `paid in full: ${po.no} is closed and the partner's warranty runs 90 days from today (the days promised to the customer)`);
  const ev = await prisma.assetEvent.findFirst({ where: { asset: { code: m3.code }, sourceDocNo: po.no, summary: { contains: "质保至" } } });
  assert(!!ev, "the warranty end is written on each machine's record");

  console.log("6. 客户不接受: back unrepaired on the PRTH, nothing paid");
  const m4 = await mk(4);
  const o2 = await createServiceOrder({ createdByEmployeeCode: md.code, customerId: customer.id, assetCodes: [m4.code], mode: "PARTNER_REPAIR", partnerReason: "motor rewinding", reportedSymptom: "noise" });
  await receiveEquipment({ serviceOrderNo: o2.no, assetCode: m4.code, actorCode: md.code, condition: "ok", serialChecked: true });
  const ho2 = await handOverToPartner({ ...base, no: o2.no, at: new Date(), items: [{ assetCode: m4.code, photos: photo("m4") }] });
  const back = await returnFromHandover({ inquiryNo: ho2.no, actorCode: md.code, assetCodes: [m4.code], note: "customer declined" });
  const inq2 = await prisma.purchaseInquiry.findUniqueOrThrow({ where: { no: ho2.no }, include: { orders: true } });
  assert(/^IBTH/.test(back.no) && inq2.status === "CANCELLED" && inq2.orders.length === 0 && (await machinesAtPartners({ id: o2.id })).length === 0, `${back.no}: the machine is back on ${ho2.no}; no POTH, nothing owed to the partner`);
  await refused(() => returnFromHandover({ inquiryNo: ho2.no, actorCode: md.code, assetCodes: [m4.code] }), /ALREADY_RETURNED/, "…and it cannot come back twice");
  console.log(`\nHANDOVER PASSED — ${o.no} · ${ho.no} · ${po.no} · ${d1.no} · ${d2.no}`);
  process.exit(0);
}
main().catch((e) => { console.error(e); process.exit(1); });
