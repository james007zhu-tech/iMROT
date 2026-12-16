import { beforeAcceptance, earlyInvoice } from "@/lib/early-invoice";
import { acceptEvidence } from "./slm-docs";
import { assertCostConfirmed } from "./job-cost";
import { actorWith } from "@/server/guard";
import { fxFields, rateFor } from "@/server/fx";
import { can, hasRole } from "@/lib/caps";
import { countryOfNo, isTestNo, taxInvoiceSerial } from "@/lib/numbering";
/**
 * T&O / FIN Phase 1 slice: TITH tax invoice (local currency, Thai text, VAT separate), IVTH invoice (also the payment record),
 * BLTH monthly statement for credit customers. Every amount is booked in CNY at the BoC rate of the document date.
 */
import { localIso } from "@/lib/dates";
import { z } from "zod";
import { prisma } from "@/lib/db";
import { allocateNumber } from "@/lib/numbering-db";
import { expectedReceipt, round2, totals } from "@/lib/money";
import type { Prisma } from "@prisma/client";
import { assertBusinessClosure } from "@/lib/closure";
import { audit } from "@/server/audit";
import { declineInvoiceLines } from "@/server/decline";
import { billsBeforeTax } from "@/lib/modes";
import { orderInvoiceRows } from "@/server/quote-rows";
import { withCustomerDoc } from "@/lib/quote-lead";

export async function bocRate(currency: string, onOrBefore: Date): Promise<number> {
  if (currency === "CNY") return 1;
  const r = await rateFor(currency, onOrBefore);
  if (!r) throw new Error(`No Bank of China rate for ${currency} on or before ${localIso(onOrBefore)!.slice(0, 10)} — run npm run fx:fetch`);
  return r.rateToCny;
}

export const TaxInvoiceInput = z.object({
  serviceOrderNo: z.string(),
  actorCode: z.string(),
  issuedAt: z.coerce.date().optional(),
  /** Thai description is mandatory on a Thai tax invoice; defaults to the quote line's descriptionLocal. */
  lines: z.array(z.object({ descriptionLocal: z.string().min(1), descriptionEn: z.string().optional(), qty: z.number().positive(), unit: z.string().optional(), unitPrice: z.number().min(0) })).optional(),
  vatRate: z.number().optional(),
  buyerTaxId: z.string().optional(),
  buyerBranch: z.string().optional(),
});

/** Issue TITH from the accepted order. Order must be ACCEPTED. Lines default to the quote lines.
 *  A declined order (客户拒绝报价) is invoiced from DECLINED for its inspection fee — one line per charged machine. */
export async function issueTaxInvoice(input: z.input<typeof TaxInvoiceInput>) {
  await actorWith(input.actorCode, can.invoice); // 开出发票: finance or the MD — Sales ask for it (发起开票, 朱总 2026-12-16)
  assertBusinessClosure("TI");
  const d = TaxInvoiceInput.parse(input);
  const order = await prisma.serviceOrder.findUniqueOrThrow({ where: { no: d.serviceOrderNo }, include: { entity: true, customer: true, lines: true, assets: true, taxInvoices: true, decline: true } });
  // ACCEPTED for the first tax invoice; INVOICED is fine only when every earlier tax invoice of the order was voided (re-issue after a void).
  const reissue = order.status === "INVOICED" && order.taxInvoices.length > 0 && order.taxInvoices.every((t) => t.voidedAt);
  // 国际贸易: an export carries no TITH — the commercial invoice (IVTH 33) and the export entry stand in (src/lib/export.ts)
  if (order.mode === "INTERNATIONAL_TRADE") throw new Error(`EXPORT_NO_TAX_INVOICE:${order.no}`);
  // 自动化项目: invoiced per milestone on the project page (src/server/project.ts)
  if (order.mode === "AUTOMATION_PROJECT") throw new Error(`USE_MILESTONE_INVOICE:${order.no}`);
  const feeLines = order.decline ? await declineInvoiceLines(order.no) : null;
  if (order.decline && !feeLines?.length) throw new Error(`FEE_WAIVED:${order.no}`);
  const first = order.decline ? order.status === "DECLINED" : order.status === "ACCEPTED";
  // 带票交付 / 验收前开票 (朱总 2026-12-15): the customer's PO is confirmed and the customer is marked, or the MD allowed it on this order
  const allowEarly = !!earlyInvoice(order);
  // 请款和税票分开 (朱总 2026-11-29): the order was billed on an IVTH first — this tax invoice is the step after it and takes
  // that IVTH as its receivable instead of writing a second one
  const bare = !order.decline && billsBeforeTax(order.mode) && (order.status === "INVOICED" || allowEarly) && !order.taxInvoices.some((t) => !t.voidedAt)
    ? await prisma.invoice.findFirst({ where: { serviceOrderId: order.id, cancelledAt: null, taxInvoiceId: null }, orderBy: { issuedAt: "asc" } }) : null;
  const early = allowEarly && !order.taxInvoices.some((t) => !t.voidedAt);
  if (!first && !reissue && !bare && !early) throw new Error(order.status === "INVOICED" || order.taxInvoices.some((t) => !t.voidedAt) ? `TI_EXISTS:${order.taxInvoices.find((t) => !t.voidedAt)?.no ?? ""}` : `${order.no} must be ACCEPTED before invoicing (is ${order.status})`);
  if (!order.decline && Number(order.total ?? 0) <= 0) throw new Error(`INVOICE_ZERO:${order.no}`); // 0 元不开票 (V4-P0-06)
  if (order.noInvoiceAt) throw new Error(`NO_INVOICE_MARKED:${order.no}`); // 已标「不开票」
  if (order.fxPending) throw new Error(`FX_WAITS_MD:${order.no}`); // v5 P1-2: a rate more than 2 % off the BoC rate waits for the MD — no tax invoice meanwhile
  if (!order.decline && !allowEarly && !(await acceptEvidence(order))) throw new Error(`ACCEPT_EVIDENCE_MISSING:${order.no}`); // v5 P1-11 (before acceptance there is none yet: the acceptance follows, as a step of its own): no invoice on an acceptance with nothing behind it
  if (!bare && !allowEarly) await assertCostConfirmed(order); // (验收前开票: the cost is still being booked — finance recognises it after acceptance) 开票前成本认可 (朱总 2026-11-18): the real cost, read from the system, recognised by finance or the MD — settled with the IVTH when that went first
  const actor = await prisma.employee.findUniqueOrThrow({ where: { code: d.actorCode } });
  const issuedAt = d.issuedAt ?? new Date();
  const currency = order.entity.localCurrency;
  if (order.currency !== currency) throw new Error(`tax invoice must be in ${currency}; order is in ${order.currency}`);

  for (const l of d.lines || feeLines ? [] : order.lines) if (!l.descriptionLocal) throw new Error(`quote line ${l.lineNo} has no Thai description (descriptionLocal)`);
  // 一台设备一个总价 (朱总 2026-12-12 "报价单、发票，按照每一个设备的维修总价来报"): the tax invoice carries the same rows the
  // quotation printed — one per machine, the work listed in the description, the customer's own document number under it —
  // so the customer books it against the same entry of their ERP. Fixed here, at issue: a tax invoice already issued keeps its lines.
  const lines = d.lines ?? feeLines ?? (await orderInvoiceRows(order.id)).map((l) => l.grouped
    ? { descriptionLocal: withCustomerDoc(l.both, l.customerDocNo), qty: l.qty, unit: l.unit, unitPrice: l.unitPrice }
    : { descriptionLocal: l.descriptionLocal!, descriptionEn: withCustomerDoc(l.description, l.customerDocNo), qty: l.qty, unit: l.unit, unitPrice: l.unitPrice });
  const vatRate = d.vatRate ?? Number(order.entity.vatRate);
  const t = totals(lines, vatRate);
  const fx = await bocRate(currency, issuedAt);
  // the tax invoice and the IVTH it follows are one receivable: the same amount, or the IVTH is withdrawn first
  if (bare && Math.abs(Number(bare.amountDue) - t.total) > 0.005) throw new Error(`TI_NOT_AS_BILLED:${bare.no} ${Number(bare.amountDue).toFixed(2)} ≠ ${t.total.toFixed(2)}`);

  return prisma.$transaction(async (tx) => {
    const ti = await writeTaxInvoice(tx, { order, actor, issuedAt, currency, lines, vatRate, fx, buyerTaxId: d.buyerTaxId, buyerBranch: d.buyerBranch });
    const no = ti.no;
    // 开了税票就有应收 (需求清单 v3 P1-29): the IVTH is written in the same step, so a tax invoice never stands without
    // a receivable behind it. issueInvoice for this tax invoice afterwards answers with this one.
    if (bare) await tx.invoice.update({ where: { id: bare.id }, data: { taxInvoiceId: ti.id } });
    else await writeInvoice(tx, { order, actor, issuedAt, taxInvoice: ti });
    // before acceptance the order stays where it is (已开票 · 未验收); acceptance moves it on to INVOICED
    await tx.serviceOrder.update({ where: { id: order.id }, data: allowEarly ? { invoicedEarlyAt: order.invoicedEarlyAt ?? issuedAt } : { status: "INVOICED" } });
    if (allowEarly) await audit(actor.id, "TI_BEFORE_ACCEPTANCE", no, { order: order.no, by: earlyInvoice(order), reason: order.invoiceEarlyReason ?? null }, tx);
    for (const a of order.assets) {
      await tx.assetEvent.create({ data: { assetId: a.assetId, type: "INVOICED", actorId: actor.id, serviceOrderId: order.id, sourceDocNo: no, occurredAt: issuedAt, summary: `${currency} ${t.total.toFixed(2)} incl. VAT ${(vatRate * 100).toFixed(0)}%`, payload: { ...t, totalCny: round2(t.total * fx), fx } as Prisma.InputJsonValue } });
    }
    return ti;
  });
}

type TiLineIn = { descriptionLocal: string; descriptionEn?: string; qty: number; unit?: string; unitPrice: number };
/**
 * The TITH itself: number, เล่มที่ / เลขที่ในเล่ม, lines, totals, Document. Shared by the order's tax invoice and the
 * instalments of an automation project (src/server/project.ts). Status changes and events stay with the caller.
 */
export async function writeTaxInvoice(tx: Prisma.TransactionClient, a: {
  order: { id: string; entityId: string; customerId: string; entity: { taxInvoiceBookSize: number }; customer: { taxId: string | null; branchCode: string | null } };
  actor: { id: string; code: string }; issuedAt: Date; currency: string; lines: TiLineIn[]; vatRate: number; fx: number; buyerTaxId?: string; buyerBranch?: string;
}) {
  const { order, actor, issuedAt, currency, lines, vatRate, fx } = a;
  const t = totals(lines, vatRate);
  const no = await allocateNumber(tx, { prefix: "TI", createdByEmployeeCode: actor.code, entityId: order.entityId, date: issuedAt });
  // เล่มที่ / เลขที่ในเล่ม (朱总 2026-11-08): one running sequence per legal entity, books of `taxInvoiceBookSize`; a voided
  // tax invoice keeps its place in the book, exactly as a torn page in a paper book would.
  // A TEST- tax invoice takes no page in the book: the book starts with the first real one.
  const test = isTestNo(no);
  // the place in the book is the running serial of the number itself (朱总 2026-11-23: the serial carries on from the old system)
  const seq = test ? null : taxInvoiceSerial(no);
  const bookSize = Math.max(1, order.entity.taxInvoiceBookSize);
  const bookNo = seq ? String(Math.ceil(seq / bookSize)).padStart(3, "0") : null;
  const bookSeq = seq ? ((seq - 1) % bookSize) + 1 : null;
  const fxr = await rateFor(currency, issuedAt);
  const ti = await tx.taxInvoice.create({
    data: {
      ...(fxr && fxr.rateToCny === fx ? { fxRateDate: fxr.rateDate, fxSource: fxr.source === "CNY" ? "BOC" : fxr.source, fxBy: fxFields(fxr).fxBy } : {}),
      no, serviceOrderId: order.id, issuedAt, currency, seq, bookNo, bookSeq,
      lines: lines.map((l) => ({ ...l, amount: round2(l.qty * l.unitPrice) })) as Prisma.InputJsonValue,
      subtotal: t.subtotal, vatRate, vatAmount: t.vatAmount, total: t.total, fxRateToCny: fx, totalCny: round2(t.total * fx),
      buyerTaxId: a.buyerTaxId ?? order.customer.taxId, buyerBranch: a.buyerBranch ?? order.customer.branchCode,
    },
  });
  await tx.document.create({ data: { no, type: "TI", entityId: order.entityId, countryCode: countryOfNo(no), customerId: order.customerId, serviceOrderId: order.id, createdById: actor.id, issuedAt } });
  return ti;
}

export const InvoiceInput = z.object({
  serviceOrderNo: z.string(),
  actorCode: z.string(),
  taxInvoiceNo: z.string().optional(),
  issuedAt: z.coerce.date().optional(),
  dueDays: z.number().int().optional(),
  amountDue: z.number().optional(), // defaults to the tax invoice total
});

/** The IVTH row and its Document. Due by the customer's terms unless a number of days is given. */
export async function writeInvoice(tx: Prisma.TransactionClient, a: { order: { id: string; entityId: string; customerId: string; currency: string; total?: unknown; customer: { paymentTermDays: number } }; actor: { id: string; code: string }; issuedAt: Date; taxInvoice?: { id: string; currency: string; total: unknown } | null; amountDue?: number; dueDays?: number }) {
  const no = await allocateNumber(tx, { prefix: "IV", createdByEmployeeCode: a.actor.code, entityId: a.order.entityId, date: a.issuedAt });
  const amountDue = a.amountDue ?? (a.taxInvoice ? Number(a.taxInvoice.total) : Number(a.order.total ?? 0));
  const dueAt = new Date(a.issuedAt.getTime() + (a.dueDays ?? a.order.customer.paymentTermDays) * 86400000);
  const iv = await tx.invoice.create({ data: { no, serviceOrderId: a.order.id, taxInvoiceId: a.taxInvoice?.id, issuedAt: a.issuedAt, dueAt, currency: a.taxInvoice?.currency ?? a.order.currency, amountDue } });
  await tx.document.create({ data: { no, type: "IV", entityId: a.order.entityId, countryCode: countryOfNo(no), customerId: a.order.customerId, serviceOrderId: a.order.id, createdById: a.actor.id, issuedAt: a.issuedAt } });
  return iv;
}

/** 未收 = 发票 − 贷项 − 实收 − 预扣 (the credit note has already lowered amountDue). The one figure every page reads. */
export const outstandingOf = (i: { amountDue: unknown; paidAmount?: unknown; whtAmount?: unknown; cancelledAt?: Date | null }) => (i.cancelledAt ? 0 : round2(Number(i.amountDue) - Number(i.paidAmount ?? 0) - Number(i.whtAmount ?? 0)));
/** PAID in full, PARTIAL (something received, something left), OPEN, or VOID. `paidAt` is set only when nothing is left. */
export const invoiceState = (i: { amountDue: unknown; paidAmount?: unknown; whtAmount?: unknown; cancelledAt?: Date | null }) =>
  i.cancelledAt ? "VOID" as const : outstandingOf(i) <= 0.005 ? "PAID" as const : Number(i.paidAmount ?? 0) + Number(i.whtAmount ?? 0) > 0 ? "PARTIAL" as const : "OPEN" as const;

/**
 * 先开请款单 IVTH (朱总 2026-11-29: "3 也分开，先开 IVTH"). For the service businesses the order is billed on the IVTH — the
 * request for payment, VAT included — and the tax invoice is written as its own step afterwards (issueTaxInvoice then
 * takes this IVTH as its receivable). Everything that guarded the tax invoice guards this first paper instead: accepted,
 * the customer's signature behind it, the real cost recognised, something to bill, the rate settled.
 */
export async function issueInvoiceFirst(input: { serviceOrderNo: string; actorCode: string; issuedAt?: Date; dueDays?: number }) {
  await actorWith(input.actorCode, can.invoice); // Sales ask; finance or the MD issue (2026-12-16)
  assertBusinessClosure("IV");
  const order = await prisma.serviceOrder.findUniqueOrThrow({ where: { no: input.serviceOrderNo }, include: { entity: true, customer: true, assets: true, taxInvoices: true, invoices: true, decline: true } });
  if (order.decline || !billsBeforeTax(order.mode)) throw new Error(`IV_FIRST_NOT_FOR_MODE:${order.no}`);
  const live = order.invoices.find((i) => !i.cancelledAt);
  if (live) throw new Error(`IV_EXISTS:${live.no}`);
  const allowEarly = !!earlyInvoice(order); // 带票交付 / 验收前开票 (朱总 2026-12-15)
  if (order.status !== "ACCEPTED" && !allowEarly) throw new Error(`${order.no} must be ACCEPTED before invoicing (is ${order.status})`);
  if (Number(order.total ?? 0) <= 0) throw new Error(`INVOICE_ZERO:${order.no}`);
  if (order.noInvoiceAt) throw new Error(`NO_INVOICE_MARKED:${order.no}`);
  if (order.fxPending) throw new Error(`FX_WAITS_MD:${order.no}`);
  if (!allowEarly && !(await acceptEvidence(order))) throw new Error(`ACCEPT_EVIDENCE_MISSING:${order.no}`);
  if (!allowEarly) await assertCostConfirmed(order);
  if (order.currency !== order.entity.localCurrency) throw new Error(`tax invoice must be in ${order.entity.localCurrency}; order is in ${order.currency}`);
  const actor = await prisma.employee.findUniqueOrThrow({ where: { code: input.actorCode } });
  const issuedAt = input.issuedAt ?? new Date();
  return prisma.$transaction(async (tx) => {
    const iv = await writeInvoice(tx, { order, actor, issuedAt, dueDays: input.dueDays }); // amount = the order's total, VAT included
    await tx.serviceOrder.update({ where: { id: order.id }, data: allowEarly ? { invoicedEarlyAt: order.invoicedEarlyAt ?? issuedAt } : { status: "INVOICED" } });
    for (const a of order.assets) await tx.assetEvent.create({ data: { assetId: a.assetId, type: "INVOICED", actorId: actor.id, serviceOrderId: order.id, sourceDocNo: iv.no, occurredAt: issuedAt, summary: `${iv.currency} ${Number(iv.amountDue).toFixed(2)} incl. VAT · IVTH, tax invoice to follow`, payload: { invoice: iv.no, amountDue: Number(iv.amountDue), taxInvoice: null } as Prisma.InputJsonValue } });
    await audit(actor.id, "IV_ISSUED_FIRST", iv.no, { order: order.no, amountDue: Number(iv.amountDue), ...(allowEarly ? { beforeAcceptance: earlyInvoice(order), reason: order.invoiceEarlyReason ?? null } : {}) }, tx);
    return iv;
  });
}

/**
 * Withdraw an IVTH that has no tax invoice yet (wrong amount, billed too early). The MD alone, with a reason; nothing can
 * have been received on it (a receipt needs the tax invoice first). The order is "accepted, not invoiced" again.
 */
export async function withdrawInvoiceFirst(input: { invoiceNo: string; actorCode: string; reason: string }) {
  const actor = await prisma.employee.findUniqueOrThrow({ where: { code: input.actorCode } });
  if (!hasRole(actor, "MD")) throw new Error("MD_ONLY");
  if (!input.reason?.trim()) throw new Error("VOID_REASON_REQUIRED");
  const iv = await prisma.invoice.findUniqueOrThrow({ where: { no: input.invoiceNo }, include: { receipts: true, receiptRequests: true, serviceOrder: { select: { id: true, no: true, status: true } } } });
  if (iv.cancelledAt) throw new Error(`INVOICE_CANCELLED:${iv.no}`);
  if (iv.taxInvoiceId) throw new Error(`IV_HAS_TI:${iv.no}`); // with a tax invoice on it the way is the tax invoice's void
  if (iv.statementId || iv.receipts.some((r) => !r.voidedAt) || iv.receiptRequests.some((q) => q.status === "REQUESTED" || q.status === "APPROVED")) throw new Error(`IV_IN_USE:${iv.no}`);
  const now = new Date();
  return prisma.$transaction(async (tx) => {
    const upd = await tx.invoice.update({ where: { id: iv.id }, data: { cancelledAt: now, cancelReason: input.reason.trim() } });
    await tx.document.updateMany({ where: { no: iv.no }, data: { voidedAt: now } });
    if (iv.serviceOrder.status === "INVOICED" && !(await tx.invoice.count({ where: { serviceOrderId: iv.serviceOrder.id, cancelledAt: null } }))) await tx.serviceOrder.update({ where: { id: iv.serviceOrder.id }, data: { status: "ACCEPTED" } });
    await audit(actor.id, "IV_WITHDRAWN", iv.no, { order: iv.serviceOrder.no, reason: input.reason.trim() }, tx);
    return upd;
  });
}

/** IVTH — what the customer pays against. */
export async function issueInvoice(input: z.input<typeof InvoiceInput>) {
  await actorWith(input.actorCode, can.invoice); // 开出发票: finance or the MD — Sales ask for it (发起开票, 朱总 2026-12-16)
  assertBusinessClosure("IV");
  const d = InvoiceInput.parse(input);
  const order = await prisma.serviceOrder.findUniqueOrThrow({ where: { no: d.serviceOrderNo }, include: { customer: true, taxInvoices: true } });
  const actor = await prisma.employee.findUniqueOrThrow({ where: { code: d.actorCode } });
  const ti = d.taxInvoiceNo ? order.taxInvoices.find((t) => t.no === d.taxInvoiceNo) : order.taxInvoices.at(-1);
  // the tax invoice already brought its IVTH with it: answer with that one, never a second receivable for the same paper
  if (ti) { const have = await prisma.invoice.findFirst({ where: { taxInvoiceId: ti.id, cancelledAt: null } }); if (have) return have; }
  const issuedAt = d.issuedAt ?? new Date();
  return prisma.$transaction((tx) => writeInvoice(tx, { order, actor, issuedAt, taxInvoice: ti, amountDue: d.amountDue, dueDays: d.dueDays }));
}

export const PaymentInput = z.object({
  invoiceNo: z.string(),
  actorCode: z.string(),
  paidAt: z.coerce.date(),
  paidAmount: z.number().min(0),
  whtAmount: z.number().min(0).default(0),
  whtCertRef: z.string().optional(),
  bankRef: z.string().optional(),
  account: z.string().optional(), /// which of our accounts received it
  attachments: z.array(z.object({ name: z.string(), url: z.string(), kind: z.string().optional() })).optional(),
});

/**
 * Record payment on the IVTH: writes the RCTH and counts the invoice as paid. Since 2026-11-18 (朱总: 收款也是一样) this
 * is the last of three steps and is reached only through server/collect.ts — finance asks, the MD approves, finance
 * confirms with the bank slip. `approved` is the request that was approved; without it nothing is recorded.
 */
export async function recordPayment(input: z.input<typeof PaymentInput>, approved?: { requestId: string }) {
  await actorWith(input.actorCode, can.bill); // 统一角色权限表
  if (!approved) throw new Error("RC_THREE_STEPS");
  { const rq = await prisma.receiptRequest.findUnique({ where: { id: approved.requestId } }); if (!rq || rq.status !== "APPROVED") throw new Error("RC_NEEDS_MD"); }
  assertBusinessClosure("PAYMENT");
  const d = PaymentInput.parse(input);
  const iv = await prisma.invoice.findUniqueOrThrow({ where: { no: d.invoiceNo }, include: { serviceOrder: { include: { assets: true } } } });
  if (iv.cancelledAt) throw new Error(`INVOICE_CANCELLED:${iv.no}`);
  if (round2(d.paidAmount + d.whtAmount) <= 0) throw new Error("PAYMENT_NEEDS_AMOUNT");
  const actor = await prisma.employee.findUniqueOrThrow({ where: { code: d.actorCode } });
  const outstanding = expectedReceipt(Number(iv.amountDue), Number(iv.paidAmount ?? 0) + Number(iv.whtAmount ?? 0), 0);
  const settled = round2(d.paidAmount + d.whtAmount) >= outstanding;

  const taxInvoice = iv.taxInvoiceId ? await prisma.taxInvoice.findUnique({ where: { id: iv.taxInvoiceId }, select: { no: true } }) : null;
  const proofs = (d.attachments ?? []).map((a) => ({ ...a, kind: a.kind ?? "PAYMENT_PROOF" }));

  return prisma.$transaction(async (tx) => {
    const updated = await tx.invoice.update({
      where: { id: iv.id },
      data: { paidAmount: round2(Number(iv.paidAmount ?? 0) + d.paidAmount), whtAmount: round2(Number(iv.whtAmount ?? 0) + d.whtAmount), whtCertRef: d.whtCertRef ?? iv.whtCertRef, paidAt: settled ? d.paidAt : null, bankRef: d.bankRef ?? iv.bankRef,
        attachments: [...((iv.attachments as unknown[] | null) ?? []), ...proofs] as Prisma.InputJsonValue },
    });
    // RCTH — one receipt per payment received (決定 2026-11-07): this payment's cash, WHT and settled amount against the TITH.
    const rcNo = await allocateNumber(tx, { prefix: "RC", createdByEmployeeCode: actor.code, entityId: iv.serviceOrder.entityId });
    const receipt = await tx.receipt.create({ data: { no: rcNo, invoiceId: iv.id, taxInvoiceNo: taxInvoice?.no, receivedAt: d.paidAt, currency: iv.currency, cashAmount: round2(d.paidAmount), whtAmount: round2(d.whtAmount), settledAmount: round2(d.paidAmount + d.whtAmount), bankRef: d.bankRef, account: d.account || null, whtCertRef: d.whtCertRef, attachments: proofs as Prisma.InputJsonValue } });
    await tx.document.create({ data: { no: rcNo, type: "RC", entityId: iv.serviceOrder.entityId, countryCode: countryOfNo(rcNo), customerId: iv.serviceOrder.customerId, serviceOrderId: iv.serviceOrderId, createdById: actor.id, issuedAt: d.paidAt } });
    for (const a of iv.serviceOrder.assets) {
      await tx.assetEvent.create({ data: { assetId: a.assetId, type: "PAID", actorId: actor.id, serviceOrderId: iv.serviceOrderId, sourceDocNo: rcNo, occurredAt: d.paidAt, summary: `${iv.currency} ${d.paidAmount.toFixed(2)}${d.whtAmount ? ` + WHT ${d.whtAmount.toFixed(2)}` : ""} · ${iv.no}`, payload: { paidAmount: d.paidAmount, whtAmount: d.whtAmount, whtCertRef: d.whtCertRef, bankRef: d.bankRef, receiptNo: rcNo, settled } as Prisma.InputJsonValue, attachments: proofs as Prisma.InputJsonValue } });
    }
    // Settlement no longer closes the order by itself (decision 2026-11-08): the person presses "项目完成" on the QTTH (INVOICED → CLOSED).
    return { ...updated, receiptNo: receipt.no, settled };
  });
}

/**
 * 已开票未回款 — what may go on a BLTH: this customer's invoices that stand (not cancelled, their TITH not voided), are
 * not fully paid, and are on no statement yet.
 */
export const billableWhere = (customerId?: string): Prisma.InvoiceWhereInput => ({
  ...(customerId ? { serviceOrder: { customerId } } : {}), paidAt: null, cancelledAt: null, statementId: null, taxInvoice: { is: { voidedAt: null } },
});
const openOf = (i: { amountDue: Prisma.Decimal; paidAmount: Prisma.Decimal | null; whtAmount: Prisma.Decimal | null }) => round2(Number(i.amountDue) - Number(i.paidAmount ?? 0) - Number(i.whtAmount ?? 0));

/**
 * BLTH — the statement (ใบวางบิล) of a customer's issued, unpaid tax invoices for a month (YYMM).
 * 朱总 2026-11-28: finance picks the customer, sees every invoiced and unpaid TITH, ticks the ones to bill, and the
 * BLTH of that month is made from them. `invoiceIds` are the ticked ones; without them, every billable invoice.
 * A customer billed this way is a 月结 customer from then on (the 2026-11-08 rule kept statements to credit customers;
 * a customer who is sent a statement is one).
 */
export async function issueMonthlyStatement(customerCode: string, period: string, actorCode: string, invoiceIds?: string[]) {
  await actorWith(actorCode, can.bill); // 统一角色权限表
  assertBusinessClosure("BL");
  if (!/^\d{2}(0[1-9]|1[0-2])$/.test(period)) throw new Error("BL_PERIOD");
  const customer = await prisma.customer.findUniqueOrThrow({ where: { code: customerCode } });
  const actor = await prisma.employee.findUniqueOrThrow({ where: { code: actorCode } });
  const invoices = await prisma.invoice.findMany({ where: { ...billableWhere(customer.id), ...(invoiceIds ? { id: { in: invoiceIds } } : {}) }, orderBy: { issuedAt: "asc" } });
  if (!invoices.length) throw new Error("BL_NOTHING");
  if (invoiceIds && invoices.length !== new Set(invoiceIds).size) throw new Error("BL_NOT_BILLABLE"); // one of the ticked invoices was paid, voided or billed meanwhile
  if (new Set(invoices.map((i) => i.currency)).size > 1) throw new Error("BL_ONE_CURRENCY");
  const currency = invoices[0].currency;
  const total = round2(invoices.reduce((s, i) => s + openOf(i), 0));
  return prisma.$transaction(async (tx) => {
    const no = await allocateNumber(tx, { prefix: "BL", createdByEmployeeCode: actor.code, entityId: customer.entityId });
    const bl = await tx.monthlyStatement.create({ data: { no, customerId: customer.id, period, issuedAt: new Date(), currency, total, invoices: { connect: invoices.map((i) => ({ id: i.id })) } } });
    await tx.document.create({ data: { no, type: "BL", entityId: customer.entityId, countryCode: countryOfNo(no), customerId: customer.id, createdById: actor.id } });
    if (!customer.monthlyStatement) await tx.customer.update({ where: { id: customer.id }, data: { monthlyStatement: true } });
    await audit(actor.id, "STATEMENT_ISSUED", no, { customer: customer.code, period, currency, total, invoices: invoices.map((i) => i.no) }, tx);
    return bl;
  });
}

// ── TITH void (decision 2026-11-08: anyone may request, only the MD decides) ──────────────────────────────────

/** Ask to void a tax invoice. Refused when a payment was already recorded against it (then a credit note is the way, not a void). */
export async function requestTaxInvoiceVoid(input: { taxInvoiceNo: string; actorCode: string; reason: string }) {
  await actorWith(input.actorCode, can.bill); // 统一角色权限表
  const ti = await prisma.taxInvoice.findUniqueOrThrow({ where: { no: input.taxInvoiceNo }, include: { invoices: { include: { receipts: true } }, serviceOrder: true } });
  const actor = await prisma.employee.findUniqueOrThrow({ where: { code: input.actorCode } });
  if (ti.voidedAt) throw new Error(`TI_ALREADY_VOID:${ti.no}`);
  if (ti.voidStatus === "REQUESTED") throw new Error(`TI_VOID_PENDING:${ti.no}`);
  if (!input.reason.trim()) throw new Error("VOID_REASON_REQUIRED");
  const upd = await prisma.taxInvoice.update({ where: { id: ti.id }, data: { voidStatus: "REQUESTED", voidRequestedAt: new Date(), voidRequestedById: actor.id, voidRequestReason: input.reason.trim(), voidDecidedAt: null, voidDecidedById: null, voidDecisionNote: null } });
  await audit(actor.id, "TI_VOID_REQUEST", ti.no, { reason: input.reason.trim(), order: ti.serviceOrder.no });
  return upd;
}

/**
 * MD decision. APPROVED voids the tax invoice (number kept, never reused), cancels its unpaid IVTH so nothing is
 * receivable against it, and lets the order take a new TITH + IVTH. REJECTED leaves everything as it was.
 */
export async function decideTaxInvoiceVoid(input: { taxInvoiceNo: string; actorCode: string; decision: "APPROVED" | "REJECTED"; note?: string }) {
  const actor = await prisma.employee.findUniqueOrThrow({ where: { code: input.actorCode } });
  if (!hasRole(actor, "MD")) throw new Error("MD_ONLY");
  const ti = await prisma.taxInvoice.findUniqueOrThrow({ where: { no: input.taxInvoiceNo }, include: { invoices: { include: { receipts: true } }, serviceOrder: { include: { assets: true } } } });
  if (ti.voidStatus !== "REQUESTED") throw new Error(`TI_VOID_NOT_REQUESTED:${ti.no}`);
  const now = new Date();
  return prisma.$transaction(async (tx) => {
    const upd = await tx.taxInvoice.update({ where: { id: ti.id }, data: {
      voidStatus: input.decision, voidDecidedAt: now, voidDecidedById: actor.id, voidDecisionNote: input.note,
      ...(input.decision === "APPROVED" ? { voidedAt: now, voidReason: ti.voidRequestReason ?? input.note ?? "void" } : {}),
    } });
    if (input.decision === "APPROVED") {
      // 应收和回款跟着改回去: its IVTH is cancelled, the receipts against it are voided with it, the money shows as not received
      const rcs = ti.invoices.flatMap((iv) => iv.receipts).filter((r) => !r.voidedAt);
      await tx.receipt.updateMany({ where: { id: { in: rcs.map((r) => r.id) } }, data: { voidedAt: now, voidStatus: "APPROVED", voidDecidedById: actor.id, voidDecidedAt: now, voidRequestReason: `${ti.no} voided` } });
      await tx.document.updateMany({ where: { no: { in: [ti.no, ...ti.invoices.map((i) => i.no), ...rcs.map((r) => r.no)] } }, data: { voidedAt: now } });
      await tx.invoice.updateMany({ where: { taxInvoiceId: ti.id }, data: { paidAmount: null, whtAmount: null, paidAt: null } });
      await tx.invoice.updateMany({ where: { taxInvoiceId: ti.id, cancelledAt: null }, data: { cancelledAt: now, cancelReason: `TITH ${ti.no} voided` } });
      await tx.creditNote.updateMany({ where: { taxInvoiceId: ti.id, voidedAt: null }, data: { voidedAt: now, voidReason: `${ti.no} voided` } });
      // 作废后开票状态回滚 (需求清单 v3 P1-22): with no live tax invoice left the order is "accepted, not invoiced" again
      // (a declined order: back to DECLINED, its fee uninvoiced). Projects keep their own milestone state.
      const live = await tx.taxInvoice.count({ where: { serviceOrderId: ti.serviceOrderId, voidedAt: null, id: { not: ti.id } } });
      if (!live && ti.serviceOrder.mode !== "AUTOMATION_PROJECT" && ["INVOICED", "CLOSED"].includes(ti.serviceOrder.status)) {
        const declined = await tx.quoteDecline.count({ where: { serviceOrderId: ti.serviceOrderId } }).catch(() => 0);
        await tx.serviceOrder.update({ where: { id: ti.serviceOrderId }, data: { status: declined ? "DECLINED" : "ACCEPTED" } });
      } else if (ti.serviceOrder.status === "CLOSED") await tx.serviceOrder.update({ where: { id: ti.serviceOrderId }, data: { status: "INVOICED" } });
      for (const a of ti.serviceOrder.assets) await tx.assetEvent.create({ data: { assetId: a.assetId, type: "INVOICED", actorId: actor.id, serviceOrderId: ti.serviceOrderId, sourceDocNo: ti.no, occurredAt: now, summary: `VOID ${ti.no}: ${ti.voidRequestReason ?? ""}`, payload: { void: true, reason: ti.voidRequestReason, invoicesCancelled: ti.invoices.map((i) => i.no) } as Prisma.InputJsonValue } });
    }
    await audit(actor.id, input.decision === "APPROVED" ? "TI_VOID_APPROVE" : "TI_VOID_REJECT", ti.no, { note: input.note, invoices: ti.invoices.map((i) => i.no) }, tx);
    return upd;
  });
}


// ── RCTH void (朱总 2026-11-15: every money document can be voided; anyone asks, the MD decides) ─────────────────

export async function requestReceiptVoid(input: { receiptNo: string; actorCode: string; reason: string }) {
  await actorWith(input.actorCode, can.bill); // 统一角色权限表
  const rc = await prisma.receipt.findUniqueOrThrow({ where: { no: input.receiptNo } });
  const actor = await prisma.employee.findUniqueOrThrow({ where: { code: input.actorCode } });
  if (rc.voidedAt) throw new Error(`RC_ALREADY_VOID:${rc.no}`);
  if (rc.voidStatus === "REQUESTED") throw new Error(`RC_VOID_PENDING:${rc.no}`);
  if (!input.reason.trim()) throw new Error("VOID_REASON_REQUIRED");
  await audit(actor.id, "RC_VOID_REQUEST", rc.no, { reason: input.reason.trim() });
  return prisma.receipt.update({ where: { id: rc.id }, data: { voidStatus: "REQUESTED", voidRequestedById: actor.id, voidRequestReason: input.reason.trim(), voidDecidedAt: null, voidDecidedById: null, voidDecisionNote: null } });
}

/** MD decision. APPROVED voids the receipt (number kept) and gives its cash and WHT back to the IVTH: the receivable is open again. */
export async function decideReceiptVoid(input: { receiptNo: string; actorCode: string; decision: "APPROVED" | "REJECTED"; note?: string }) {
  const actor = await prisma.employee.findUniqueOrThrow({ where: { code: input.actorCode } });
  if (!hasRole(actor, "MD")) throw new Error("MD_ONLY");
  const rc = await prisma.receipt.findUniqueOrThrow({ where: { no: input.receiptNo }, include: { invoice: { include: { receipts: true } } } });
  if (rc.voidStatus !== "REQUESTED") throw new Error(`RC_VOID_NOT_REQUESTED:${rc.no}`);
  const now = new Date();
  return prisma.$transaction(async (tx) => {
    const upd = await tx.receipt.update({ where: { id: rc.id }, data: { voidStatus: input.decision, voidDecidedAt: now, voidDecidedById: actor.id, voidDecisionNote: input.note, ...(input.decision === "APPROVED" ? { voidedAt: now } : {}) } });
    if (input.decision === "APPROVED") {
      const left = rc.invoice.receipts.filter((r) => r.id !== rc.id && !r.voidedAt);
      const cash = round2(left.reduce((s, r) => s + Number(r.cashAmount), 0)), wht = round2(left.reduce((s, r) => s + Number(r.whtAmount), 0));
      const lastAt = left.map((r) => r.receivedAt).sort((a, b) => b.getTime() - a.getTime())[0] ?? null;
      const stillSettled = left.length > 0 && round2(cash + wht) >= Number(rc.invoice.amountDue) - 0.005;
      await tx.invoice.update({ where: { id: rc.invoiceId }, data: { paidAmount: left.length ? cash : null, whtAmount: left.length ? wht : null, paidAt: stillSettled ? lastAt : null } });
      await tx.document.updateMany({ where: { no: rc.no }, data: { voidedAt: now } });
    }
    await audit(actor.id, input.decision === "APPROVED" ? "RC_VOID_APPROVE" : "RC_VOID_REJECT", rc.no, { note: input.note, invoice: rc.invoice.no }, tx);
    return upd;
  });
}

// ── CNTH credit note ─────────────────────────────────────────────────────────────────────────────────────────

export const CreditNoteInput = z.object({ taxInvoiceNo: z.string(), actorCode: z.string(), reason: z.string().trim().min(1, "CREDIT_REASON_REQUIRED"), subtotal: z.number().positive("CREDIT_NEEDS_AMOUNT"), issuedAt: z.coerce.date().optional() });

/**
 * 开贷项单: lowers a tax invoice by an amount before VAT (a price correction, a return, a discount given afterwards).
 * Finance or the MD. Never more than what is left of the tax invoice. The IVTH's amount due goes down by the same
 * total; where the customer had already paid more than what is left, the difference shows as owed back to them.
 */
export async function issueCreditNote(input: z.input<typeof CreditNoteInput>) {
  assertBusinessClosure("TI");
  const d = CreditNoteInput.parse(input);
  const actor = await prisma.employee.findUniqueOrThrow({ where: { code: d.actorCode } });
  if (!hasRole(actor, "MD") && !hasRole(actor, "FINANCE")) throw new Error("FINANCE_ONLY");
  const ti = await prisma.taxInvoice.findUniqueOrThrow({ where: { no: d.taxInvoiceNo }, include: { serviceOrder: true, creditNotes: { where: { voidedAt: null } }, invoices: { where: { cancelledAt: null }, orderBy: { issuedAt: "desc" } } } });
  if (ti.voidedAt) throw new Error(`TI_ALREADY_VOID:${ti.no}`);
  const left = round2(Number(ti.subtotal) - ti.creditNotes.reduce((s, c) => s + Number(c.subtotal), 0));
  if (d.subtotal > left + 0.005) throw new Error(`CREDIT_EXCEEDS_TI:${d.subtotal.toFixed(2)}>${left.toFixed(2)}`);
  const vatAmount = round2(d.subtotal * Number(ti.vatRate)), total = round2(d.subtotal + vatAmount);
  const iv = ti.invoices[0] ?? null;
  const issuedAt = d.issuedAt ?? new Date();
  return prisma.$transaction(async (tx) => {
    const no = await allocateNumber(tx, { prefix: "CN", createdByEmployeeCode: actor.code, entityId: ti.serviceOrder.entityId, date: issuedAt });
    const cn = await tx.creditNote.create({ data: { no, taxInvoiceId: ti.id, invoiceId: iv?.id, issuedAt, reason: d.reason, currency: ti.currency, subtotal: d.subtotal, vatAmount, total, createdById: actor.id } });
    await tx.document.create({ data: { no, type: "CN", entityId: ti.serviceOrder.entityId, countryCode: countryOfNo(no), customerId: ti.serviceOrder.customerId, serviceOrderId: ti.serviceOrderId, createdById: actor.id, issuedAt } });
    if (iv) { const due = round2(Number(iv.amountDue) - total), got = Number(iv.paidAmount ?? 0) + Number(iv.whtAmount ?? 0);
      await tx.invoice.update({ where: { id: iv.id }, data: { amountDue: due, paidAt: got > 0 && got >= due - 0.005 ? iv.paidAt ?? issuedAt : iv.paidAt && got < due - 0.005 ? null : iv.paidAt } }); }
    await audit(actor.id, "CREDIT_NOTE", no, { taxInvoice: ti.no, invoice: iv?.no, subtotal: d.subtotal, total, reason: d.reason }, tx);
    return cn;
  });
}

/** A wrong credit note is voided by the MD: the amount goes back onto the IVTH. */
export async function voidCreditNote(input: { no: string; actorCode: string; reason: string }) {
  const actor = await prisma.employee.findUniqueOrThrow({ where: { code: input.actorCode } });
  if (!hasRole(actor, "MD")) throw new Error("MD_ONLY");
  if (!input.reason.trim()) throw new Error("VOID_REASON_REQUIRED");
  const cn = await prisma.creditNote.findUniqueOrThrow({ where: { no: input.no } });
  if (cn.voidedAt) throw new Error(`CN_ALREADY_VOID:${cn.no}`);
  const now = new Date();
  return prisma.$transaction(async (tx) => {
    if (cn.invoiceId) { const iv = await tx.invoice.findUniqueOrThrow({ where: { id: cn.invoiceId } }); if (!iv.cancelledAt) { const due = round2(Number(iv.amountDue) + Number(cn.total)), got = Number(iv.paidAmount ?? 0) + Number(iv.whtAmount ?? 0); await tx.invoice.update({ where: { id: iv.id }, data: { amountDue: due, paidAt: got >= due - 0.005 && got > 0 ? iv.paidAt : null } }); } }
    await tx.document.updateMany({ where: { no: cn.no }, data: { voidedAt: now } });
    await audit(actor.id, "CREDIT_NOTE_VOID", cn.no, { reason: input.reason.trim() }, tx);
    return tx.creditNote.update({ where: { id: cn.id }, data: { voidedAt: now, voidReason: input.reason.trim() } });
  });
}


/** 撤回作废申请 (需求清单 v3 P1-28): the person who asked, finance or the MD takes a pending void request back; the paper stays valid. */
export async function withdrawVoidRequest(input: { no: string; actorCode: string }) {
  const actor = await prisma.employee.findUniqueOrThrow({ where: { code: input.actorCode } });
  const ti = await prisma.taxInvoice.findUnique({ where: { no: input.no } });
  const rc = ti ? null : await prisma.receipt.findUnique({ where: { no: input.no } });
  const row = ti ?? rc;
  if (!row) throw new Error(`NOT_FOUND:${input.no}`);
  if (row.voidStatus !== "REQUESTED" || row.voidedAt) throw new Error(`VOID_NOT_PENDING:${input.no}`);
  if (!(row.voidRequestedById === actor.id || can.bill(actor))) throw new Error("NO_PERMISSION");
  const data = { voidStatus: "NONE" as const, voidRequestedById: null, voidRequestReason: null };
  if (ti) await prisma.taxInvoice.update({ where: { id: ti.id }, data }); else await prisma.receipt.update({ where: { id: rc!.id }, data });
  await audit(actor.id, "VOID_REQUEST_WITHDRAWN", input.no, { reason: row.voidRequestReason });
}

/**
 * 不开票 (派修单 v4 C): finance or the MD takes an accepted order out of the invoice candidates — a test order, a job
 * billed another way — with a reason. It moves to the 已排除 list with who, when and why; undoing it is logged too.
 */
export async function markNoInvoice(input: { no: string; actorCode: string; reason?: string; undo?: boolean }) {
  const actor = await actorWith(input.actorCode, can.bill);
  const o = await prisma.serviceOrder.findUniqueOrThrow({ where: { no: input.no } });
  if (input.undo) {
    if (!o.noInvoiceAt) return o;
    await audit(actor.id, "NO_INVOICE_UNDONE", o.no, { was: o.noInvoiceReason, by: o.noInvoiceBy });
    return prisma.serviceOrder.update({ where: { id: o.id }, data: { noInvoiceAt: null, noInvoiceBy: null, noInvoiceReason: null } });
  }
  if (!input.reason?.trim()) throw new Error("REASON_REQUIRED");
  await audit(actor.id, "NO_INVOICE_MARKED", o.no, { reason: input.reason.trim() });
  return prisma.serviceOrder.update({ where: { id: o.id }, data: { noInvoiceAt: new Date(), noInvoiceBy: actor.code, noInvoiceReason: input.reason.trim() } });
}

/**
 * 验收前开票 on one order (朱总 2026-12-15): the MD allows it, with a reason, for a customer not marked 带票交付; the MD may
 * take it back while nothing has been issued on it yet.
 */
export async function allowInvoiceEarly(input: { no: string; actorCode: string; reason: string; undo?: boolean }) {
  const actor = await prisma.employee.findUniqueOrThrow({ where: { code: input.actorCode } });
  if (!hasRole(actor, "MD")) throw new Error("MD_ONLY");
  const o = await prisma.serviceOrder.findUniqueOrThrow({ where: { no: input.no }, include: { customer: { select: { invoiceWithDelivery: true } }, decline: { select: { id: true } } } });
  if (input.undo) {
    const live = (await prisma.taxInvoice.count({ where: { serviceOrderId: o.id, voidedAt: null } })) + (await prisma.invoice.count({ where: { serviceOrderId: o.id, cancelledAt: null } }));
    if (live && !o.lockedAt && beforeAcceptance(o.status)) throw new Error(`EARLY_ALREADY_BILLED:${o.no}`);
    await prisma.serviceOrder.update({ where: { id: o.id }, data: { invoiceEarlyAt: null, invoiceEarlyById: null, invoiceEarlyReason: null } });
    await audit(actor.id, "INVOICE_EARLY_UNDONE", o.no, { was: o.invoiceEarlyReason });
    return;
  }
  if (!input.reason?.trim()) throw new Error("REASON_REQUIRED");
  if (!beforeAcceptance(o.status)) throw new Error(`EARLY_NOT_NOW:${o.no}`); // the customer's PO confirmed, not yet accepted
  if (!earlyInvoice({ ...o, invoiceEarlyAt: new Date() })) throw new Error(`EARLY_NOT_FOR:${o.no}`); // a project, an export, a declined quote, a PO to confirm again
  await prisma.serviceOrder.update({ where: { id: o.id }, data: { invoiceEarlyAt: new Date(), invoiceEarlyById: actor.id, invoiceEarlyReason: input.reason.trim() } });
  await audit(actor.id, "INVOICE_EARLY_ALLOWED", o.no, { reason: input.reason.trim() });
}
