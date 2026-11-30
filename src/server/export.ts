/**
 * 国际贸易 — the shipment step (flow 国际贸易-流程图-v1, 2026-11-09). After the goods are issued from stock (OBTH):
 *  0. issueProforma (at the customer's PO): the PFTH proforma invoice (template 35) — the order's only invoice.
 *  1. issueShipment: the packing data → one DNTH (packing list, template 34). For customs the same PFTH prints as a
 *     commercial invoice (template 33, same number and amounts, now with HS codes, weights and transport). Saving
 *     again before departure updates the same DNTH.
 *  2. confirmShipment: the B/L or AWB number and the actual departure. The carrier's document stands in for the
 *     customer's signature: the DNTH is signed, the order is accepted and locked (signDelivery, as for every trade
 *     order) and moves to INVOICED, because the PFTH already exists. Payment and "project complete" follow as usual.
 * No TITH and no IVTH for an export (src/lib/export.ts — the accountant confirms).
 */
import { z } from "zod";
import type { Prisma } from "@prisma/client";
import { prisma } from "@/lib/db";
import { allocateNumber } from "@/lib/numbering-db";
import { audit } from "@/server/audit";
import { deliveryPlan, signDelivery } from "@/server/delivery";
import { assertNotLocked, progressOrder } from "@/server/slm";
import { advanceOf, chargesMissing, EXPORT_DOC_KINDS, exportCloseBlockers, INCOTERMS, isChargeKind, SHIP_MODES, shipmentProblems, shippedProblems, shipTotals, transportDoc, type ChargeKind, type Incoterm, type ShipLine, type Shipping, type TradeTerms } from "@/lib/export";
import { can, hasRole } from "@/lib/caps";
import type { RequestLine } from "@/lib/modes";

const r2 = (n: number) => Math.round(n * 100) / 100;

async function intlOrder(no: string) {
  const o = await prisma.serviceOrder.findUniqueOrThrow({ where: { no }, include: { lines: { orderBy: { lineNo: "asc" }, include: { part: { select: { sku: true } } } }, deliveries: { orderBy: { createdAt: "asc" } }, invoices: true, documents: true } });
  if (o.mode !== "INTERNATIONAL_TRADE") throw new Error(`NOT_INTL_TRADE:${no}`);
  return o;
}

/** The shipment of this order: the saved one, or lines prefilled from the PO, the quote prices and the inquiry's HS codes. */
export async function shipmentFor(no: string): Promise<{ dn: { no: string; status: string } | null; invoiceNo: string | null; shipping: Shipping; terms: TradeTerms }> {
  const o = await intlOrder(no);
  const terms = o.tradeTerms as unknown as TradeTerms;
  const dn = o.deliveries.find((d) => d.status !== "DRAFT" && d.shipping) ?? null;
  const ci = o.documents.find((d) => d.type === "PF" && !d.voidedAt); // the proforma invoice issued with the customer's PO
  if (dn) return { dn: { no: dn.no, status: dn.status }, invoiceNo: ci?.no ?? null, shipping: dn.shipping as unknown as Shipping, terms };
  const { lines } = await deliveryPlan(no);
  const asked = (o.requestLines as RequestLine[] | null) ?? [];
  const goods = lines.filter((l) => l.kind === "PO" && !l.isService);
  const shipLines: ShipLine[] = goods.map((l, i) => {
    const q = o.lines.find((x) => x.lineNo === l.poLineNo) ?? o.lines.find((x) => x.description === l.description);
    const r = asked.find((x) => x.sku && x.sku === (l.partSku ?? q?.part?.sku)) ?? asked[i];
    const qty = Math.max(0, l.expected - l.deliveredBefore), unitPrice = Number(q?.unitPrice ?? 0);
    return { key: l.key, lineNo: l.poLineNo ?? i + 1, sku: l.partSku ?? q?.part?.sku, description: l.description, hsCode: r?.hsCode ?? "", origin: r?.origin ?? "", qty, unit: q?.unit ?? "pcs", packages: 0, netKg: 0, grossKg: 0, unitPrice, amount: r2(qty * unitPrice) };
  });
  return { dn: null, invoiceNo: ci?.no ?? null, terms, shipping: { shipMode: terms?.shipMode ?? "SEA", portLoading: terms?.incoterm?.startsWith("F") || terms?.incoterm === "EXW" ? terms.place : "", portDischarge: terms?.destPort ?? "", packageKind: "carton", etd: "", lines: shipLines } };
}

/** Packing data per line; a field left out keeps what the shipment (or the inquiry line) already says. */
const LineIn = z.object({ key: z.string(), hsCode: z.string().optional(), origin: z.string().optional(), packages: z.coerce.number().optional(), netKg: z.coerce.number().optional(), grossKg: z.coerce.number().optional() });
export const ShipmentInput = z.object({
  no: z.string(), actorCode: z.string(),
  shipMode: z.enum(SHIP_MODES), portLoading: z.string(), portDischarge: z.string(), packageKind: z.string().default("carton"),
  marks: z.string().optional(), cbm: z.coerce.number().optional(), forwarder: z.string().optional(), vessel: z.string().optional(),
  etd: z.string(), eta: z.string().optional(), lines: z.array(LineIn),
});

/**
 * 形式发票 PFTH 就是报价 (朱总 2026-11-30: 国际贸易 "DCiT 报价 — 此时不是 QTTH，而是 Proforma Invoice，生成 PFTH，且其中的报价
 * 应该根据 incoterm 来调整"). The flow of an export order:
 *   客户询价 → 向供应商询价 PRTH → PFTH 报价 → 客户确认 PFI 或下 PO → 收预付款、开收据 → POTH → 入库 → 出库 → 装箱单 DNTH
 *   → 确认出运 → 上传海关回执 → 收尾款 RCTH、关单
 * The order keeps its QTTH number inside the company; what the customer gets is the PFTH.
 *  · the PFTH is made out when the quote is first saved by whoever sets the price: it gets its number then and keeps
 *    it; every later change before the customer agrees is a revision of the same paper ("Rev. n");
 *  · until the customer agrees it is an offer — nothing is owed on it. When the customer confirms (the PFI itself, or
 *    a PO), the same number becomes the receivable the advance and the balance are received on (confirmProforma);
 *  · the terms — Incoterm and place, payment, the advance — belong to the offer and change with it until then.
 */
export const ProformaTerms = z.object({
  incoterm: z.string().optional(), place: z.string().optional(), destPort: z.string().optional(), paymentTerms: z.string().optional(),
  paymentDays: z.coerce.number().optional(), advancePct: z.coerce.number().optional(), chargesIncluded: z.array(z.string()).optional(),
});
const beforeCustomer = (status: string) => ["RECEIVED", "ASSIGNED", "DIAGNOSING", "QUOTE_PENDING"].includes(status);

/** The terms as the PFTH page sent them, laid over what the order has. Before the customer agrees only; afterwards the MD may still change the advance. */
export async function setProformaTerms(input: { no: string; actorCode: string; terms: z.input<typeof ProformaTerms>; /** only say what the terms would be — nothing is written (the page checks the costs of the term against them first) */ preview?: boolean }): Promise<TradeTerms> {
  const o = await intlOrder(input.no);
  const actor = await prisma.employee.findUniqueOrThrow({ where: { code: input.actorCode } });
  if (!can.editPrice(actor)) throw new Error("NO_PERMISSION");
  const d = ProformaTerms.parse(input.terms), was = o.tradeTerms as unknown as TradeTerms;
  const open = beforeCustomer(o.status);
  const next: TradeTerms = { ...was };
  if (open) {
    if (d.incoterm) { const k = d.incoterm.trim().toUpperCase(); if (!(INCOTERMS as readonly string[]).includes(k)) throw new Error(`BAD_INCOTERM:${k}`); next.incoterm = k as Incoterm; }
    if (d.place !== undefined) { if (!d.place.trim()) throw new Error("TRADE_TERMS_REQUIRED:place"); next.place = d.place.trim(); }
    if (d.destPort !== undefined) next.destPort = d.destPort.trim() || undefined;
    if (d.paymentTerms !== undefined) { if (!d.paymentTerms.trim()) throw new Error("TRADE_TERMS_REQUIRED:paymentTerms"); next.paymentTerms = d.paymentTerms.trim(); }
    if (d.paymentDays !== undefined) next.paymentDays = Math.max(0, Math.round(d.paymentDays) || 0);
    if (d.chargesIncluded) next.chargesIncluded = d.chargesIncluded.filter(isChargeKind) as ChargeKind[];
  }
  if (d.advancePct !== undefined && (open || hasRole(actor, "MD"))) {
    if (!(d.advancePct >= 0 && d.advancePct <= 100)) throw new Error(`BAD_ADVANCE:${d.advancePct}`);
    next.advancePct = Math.round(d.advancePct * 100) / 100;
  }
  if (input.preview || JSON.stringify(next) === JSON.stringify(was)) return next;
  await prisma.serviceOrder.update({ where: { id: o.id }, data: { tradeTerms: next as unknown as Prisma.InputJsonValue } });
  await audit(actor.id, "TRADE_TERMS_CHANGED", o.no, { from: was, to: next } as unknown as Record<string, unknown>);
  return next;
}

/** What the Incoterm asks for and the quote lines (as about to be saved) do not answer. */
export function proformaGaps(terms: Pick<TradeTerms, "incoterm" | "chargesIncluded">, lines: { charge?: string | null; qty: number; unitPrice: number }[]): ChargeKind[] {
  return chargesMissing(terms.incoterm, lines.map((l) => ({ charge: l.charge, amount: l.qty * l.unitPrice })), terms.chargesIncluded);
}

/**
 * After the quote lines are saved by whoever sets the price: the PFTH of the order — made out now if it has none,
 * else the same number, counted as a revision when what it says changed. Returns its number.
 */
export async function saveProforma(no: string, actorCode: string, before?: string): Promise<{ no: string; rev: number; made: boolean }> {
  const o = await intlOrder(no);
  if (!o.lines.length || o.total == null) throw new Error("QUOTE_NEEDS_LINE");
  const actor = await prisma.employee.findUniqueOrThrow({ where: { code: actorCode } });
  const terms = o.tradeTerms as unknown as TradeTerms;
  const had = o.documents.find((d) => d.type === "PF" && !d.voidedAt);
  if (!had) {
    return prisma.$transaction(async (tx) => {
      const now = new Date();
      const pfNo = await allocateNumber(tx, { prefix: "PF", createdByEmployeeCode: actor.code, entityId: o.entityId, date: now });
      await tx.document.create({ data: { no: pfNo, type: "PF", entityId: o.entityId, countryCode: pfNo.slice(2, 4), customerId: o.customerId, serviceOrderId: o.id, createdById: actor.id, templateCode: "35", issuedAt: now } });
      await audit(actor.id, "PROFORMA_ISSUE", pfNo, { order: o.no, total: Number(o.total), currency: o.currency, incoterm: terms?.incoterm, offer: true }, tx);
      return { no: pfNo, rev: 0, made: true };
    });
  }
  const now = await proformaSignature(no);
  if (before === undefined || before === now) return { no: had.no, rev: terms?.pfRev ?? 0, made: false };
  const rev = (terms?.pfRev ?? 0) + 1;
  await prisma.$transaction(async (tx) => {
    await tx.serviceOrder.update({ where: { id: o.id }, data: { tradeTerms: { ...terms, pfRev: rev } as unknown as Prisma.InputJsonValue } });
    await tx.document.update({ where: { no: had.no }, data: { issuedAt: new Date() } }); // the paper carries the day of its latest revision
    await audit(actor.id, "PROFORMA_REVISED", had.no, { order: o.no, rev, total: Number(o.total), currency: o.currency, incoterm: terms?.incoterm }, tx);
  });
  return { no: had.no, rev, made: false };
}
/** What the PFTH says, as one string: taken before and after a save to tell a revision from a save that changed nothing. */
export async function proformaSignature(no: string): Promise<string> {
  const o = await prisma.serviceOrder.findUniqueOrThrow({ where: { no }, select: { total: true, tradeTerms: true, lines: { orderBy: { lineNo: "asc" }, select: { description: true, qty: true, unit: true, unitPrice: true, charge: true, part: { select: { sku: true } } } } } });
  const { pfRev: _rev, ...terms } = (o.tradeTerms as unknown as TradeTerms | null) ?? ({} as TradeTerms);
  return JSON.stringify([Number(o.total ?? 0), terms, o.lines.map((l) => [l.part?.sku ?? "", l.description, Number(l.qty), l.unit, Number(l.unitPrice), l.charge ?? ""])]);
}

/**
 * The customer agreed (confirmed the PFI, or sent a PO): the PFTH becomes what is owed — the whole of it, in the
 * order's currency, VAT 0 %; the advance and the balance are received on it and each gets its receipt. Idempotent.
 * An order confirmed without a PFTH (one from before 2026-11-30) gets it here, as it always did.
 */
export async function issueProforma(no: string, actorCode: string): Promise<string> {
  let o = await intlOrder(no);
  if (!o.documents.some((d) => d.type === "PF" && !d.voidedAt)) { await saveProforma(no, actorCode); o = await intlOrder(no); }
  const pf = o.documents.find((d) => d.type === "PF" && !d.voidedAt)!;
  if (o.invoices.some((i) => i.no === pf.no)) return pf.no;
  if (!o.lines.length || o.total == null) throw new Error("QUOTE_NEEDS_LINE");
  const actor = await prisma.employee.findUniqueOrThrow({ where: { code: actorCode } });
  const terms = o.tradeTerms as unknown as TradeTerms;
  await prisma.$transaction(async (tx) => {
    const now = new Date();
    await tx.invoice.create({ data: { no: pf.no, serviceOrderId: o.id, issuedAt: now, dueAt: new Date(now.getTime() + (terms?.paymentDays ?? 0) * 86_400_000), currency: o.currency, amountDue: Number(o.total) } });
    await audit(actor.id, "PROFORMA_CONFIRMED", pf.no, { order: o.no, total: Number(o.total), currency: o.currency, advance: advanceOf(Number(o.total), terms?.advancePct) }, tx);
  });
  return pf.no;
}

/**
 * 先收预付款，再向供应商下单 (朱总 2026-11-30). What of the advance is still to come on this export order: 0 when the
 * terms ask for none, when it is in, or when the order is not an export order at all. Counted on receipts that are
 * written (the MD approved, the bank slip is in) — a request under way is not money yet.
 */
export async function advanceOpen(orderId: string): Promise<{ due: number; received: number; open: number; currency: string; pfNo: string | null }> {
  const o = await prisma.serviceOrder.findUniqueOrThrow({ where: { id: orderId }, select: { mode: true, currency: true, tradeTerms: true, invoices: { where: { cancelledAt: null }, select: { no: true, amountDue: true, paidAmount: true, whtAmount: true } }, documents: { where: { type: "PF", voidedAt: null }, select: { no: true } } } });
  const pfNo = o.documents[0]?.no ?? null, iv = o.invoices.find((i) => i.no === pfNo);
  if (o.mode !== "INTERNATIONAL_TRADE" || !iv) return { due: 0, received: 0, open: 0, currency: o.currency, pfNo };
  const due = advanceOf(Number(iv.amountDue), (o.tradeTerms as unknown as TradeTerms | null)?.advancePct);
  const received = r2(Number(iv.paidAmount ?? 0) + Number(iv.whtAmount ?? 0));
  return { due, received, open: Math.max(0, r2(due - received)), currency: o.currency, pfNo };
}
/** Stops the purchase for an export order whose advance is not in yet. */
export async function assertAdvanceIn(order: { id: string; no: string; mode: string } | null | undefined) {
  if (!order || order.mode !== "INTERNATIONAL_TRADE") return;
  const a = await advanceOpen(order.id);
  if (a.open > 0.004) throw new Error(`ADVANCE_FIRST:${a.currency} ${a.open.toFixed(2)}`);
}

/** PL (DNTH, template 34) for the whole order, or an update of the packing data before departure. The invoice is the PFTH. */
export async function issueShipment(input: z.input<typeof ShipmentInput>) {
  const d = ShipmentInput.parse(input);
  const o = await intlOrder(d.no);
  assertNotLocked(o);
  if (!["IN_PROGRESS", "ACCEPTANCE_PENDING"].includes(o.status)) throw new Error(`SHIPMENT_TOO_EARLY:${o.status}`);
  if (!o.lines.length || o.total == null) throw new Error("QUOTE_NEEDS_LINE");
  const actor = await prisma.employee.findUniqueOrThrow({ where: { code: d.actorCode } });
  const current = await shipmentFor(d.no);
  if (current.dn?.status === "SIGNED") throw new Error(`SHIPMENT_DONE:${current.dn.no}`);
  // only the packing data comes from the form; SKU, description, quantity and price come from the PO and the quote
  const lines: ShipLine[] = current.shipping.lines.map((l) => {
    const f = d.lines.find((x) => x.key === l.key);
    return { ...l, hsCode: (f?.hsCode ?? l.hsCode).trim(), origin: (f?.origin ?? l.origin).trim().toUpperCase(), packages: f?.packages ?? l.packages, netKg: f?.netKg ?? l.netKg, grossKg: f?.grossKg ?? l.grossKg };
  });
  const shipping: Shipping = { ...current.shipping, shipMode: d.shipMode, portLoading: d.portLoading.trim(), portDischarge: d.portDischarge.trim(), packageKind: d.packageKind.trim() || "carton",
    marks: d.marks?.trim() || undefined, cbm: d.cbm || undefined, forwarder: d.forwarder?.trim() || undefined, vessel: d.vessel?.trim() || undefined, etd: d.etd, eta: d.eta || undefined, lines };
  const problems = shipmentProblems(shipping);
  if (problems.length) throw new Error(`SHIPMENT_INCOMPLETE:${problems.join(",")}`);
  const etd = new Date(`${d.etd}T00:00:00Z`);
  const terms = current.terms;

  return prisma.$transaction(async (tx) => {
    if (current.dn) {
      const dn = await tx.deliveryNote.update({ where: { no: current.dn.no }, data: { shipping: shipping as unknown as Prisma.InputJsonValue, deliverOn: etd } });
      await audit(actor.id, "SHIPMENT_UPDATE", dn.no, { totals: shipTotals(lines) }, tx);
      return { dnNo: dn.no, invoiceNo: current.invoiceNo };
    }
    const { lines: plan } = await deliveryPlan(o.no);
    const dnNo = await allocateNumber(tx, { prefix: "DN", createdByEmployeeCode: actor.code, entityId: o.entityId, date: etd });
    await tx.deliveryNote.create({ data: {
      no: dnNo, serviceOrderId: o.id, status: "ISSUED", deliverOn: etd, plantId: o.plantId,
      address: [shipping.portDischarge, terms.destCountry].filter(Boolean).join(", "),
      lines: plan.map((l) => ({ ...l, delivered: l.kind === "PO" && !l.isService ? Math.max(0, l.expected - l.deliveredBefore) : 0 })) as unknown as Prisma.InputJsonValue,
      shipping: shipping as unknown as Prisma.InputJsonValue,
    } });
    await tx.document.create({ data: { no: dnNo, type: "DN", entityId: o.entityId, countryCode: dnNo.slice(2, 4), customerId: o.customerId, serviceOrderId: o.id, createdById: actor.id, templateCode: "34" } });
    const ivNo = current.invoiceNo; // the PFTH — issued with the customer's PO, nothing new is invoiced at shipment
    await audit(actor.id, "SHIPMENT_ISSUE", dnNo, { invoiceNo: ivNo, totals: shipTotals(lines), incoterm: terms.incoterm }, tx);
    return { dnNo, invoiceNo: ivNo };
  });
}

export const ShippedInput = z.object({
  no: z.string(), actorCode: z.string(), blNo: z.string(), shippedAt: z.string(), vessel: z.string().optional(), exportEntryNo: z.string().optional(), eta: z.string().optional(),
  attachments: z.array(z.object({ name: z.string(), url: z.string(), kind: z.string().optional() })).optional(),
});

/** The goods left: B/L or AWB and the departure date. Signs the DNTH for the carrier, accepts and locks the order. */
export async function confirmShipment(input: z.input<typeof ShippedInput>) {
  const d = ShippedInput.parse(input);
  const cur = await shipmentFor(d.no);
  if (!cur.dn) throw new Error("SHIPMENT_NOT_ISSUED");
  if (cur.dn.status === "SIGNED") throw new Error(`SHIPMENT_DONE:${cur.dn.no}`);
  const shipping: Shipping = { ...cur.shipping, blNo: d.blNo.trim(), shippedAt: d.shippedAt, vessel: d.vessel?.trim() || cur.shipping.vessel, exportEntryNo: d.exportEntryNo?.trim() || cur.shipping.exportEntryNo, eta: d.eta || cur.shipping.eta };
  const missing = shippedProblems(shipping);
  if (missing.length) throw new Error(`SHIPMENT_INCOMPLETE:${missing.join(",")}`);
  const at = new Date(`${d.shippedAt}T00:00:00Z`);
  await prisma.deliveryNote.update({ where: { no: cur.dn.no }, data: { shipping: shipping as unknown as Prisma.InputJsonValue } });
  await signDelivery({ no: cur.dn.no, actorCode: d.actorCode, signedBy: `${transportDoc(shipping.shipMode)} ${shipping.blNo}${shipping.vessel ? `\n${shipping.vessel}` : ""}`, signedAt: at, attachments: (d.attachments ?? []).map((a) => ({ ...a, kind: a.kind ?? "SHIPPING" })) });
  const o = await prisma.serviceOrder.findUniqueOrThrow({ where: { no: d.no } });
  if (o.status === "ACCEPTED") {
    const actor = await prisma.employee.findUniqueOrThrow({ where: { code: d.actorCode } });
    await prisma.$transaction((tx) => progressOrder(tx, o, "INVOICED", actor.id, cur.dn!.no));
  }
  return { dnNo: cur.dn.no, blNo: shipping.blNo };
}

/** 出口单证: add the uploaded copies (packing list, B/L, export entry, proof of delivery) to the order. Allowed on a locked order — they are evidence, not terms. */
export async function addExportDocs(input: { no: string; actorCode: string; kind: string; files: { name: string; url: string }[] }) {
  if (!(EXPORT_DOC_KINDS as readonly string[]).includes(input.kind)) throw new Error(`BAD_EXPORT_DOC:${input.kind}`);
  if (!input.files.length) throw new Error("FILE_REQUIRED");
  const o = await intlOrder(input.no);
  const actor = await prisma.employee.findUniqueOrThrow({ where: { code: input.actorCode } });
  const merged = [...((o.attachments as { name: string; url: string; kind: string }[] | null) ?? []), ...input.files.map((f) => ({ ...f, kind: input.kind }))];
  await prisma.serviceOrder.update({ where: { id: o.id }, data: { attachments: merged as unknown as Prisma.InputJsonValue } });
  await audit(actor.id, "EXPORT_DOC_ADD", o.no, { kind: input.kind, files: input.files.map((f) => f.name) });
  return merged.length;
}

/** What still stops "project complete" on this export order (src/lib/export.ts). */
export async function exportBlockersOf(no: string): Promise<string[]> {
  const o = await intlOrder(no);
  return exportCloseBlockers({ incoterm: (o.tradeTerms as unknown as TradeTerms | null)?.incoterm, shipped: o.deliveries.some((d) => d.status === "SIGNED" && d.shipping), unpaid: o.invoices.filter((i) => !i.paidAt && !i.cancelledAt).length, attachments: o.attachments as { kind?: string }[] | null });
}
