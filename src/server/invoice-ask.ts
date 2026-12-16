/**
 * 发起开票 → 确认开票 (朱总 2026-12-16 10:05): "销售同事不能开票，但是他可以发起开票，也就是他不能自己一个人把所有的事情搞完 …
 * 让财务同事点击确认之后出具发票。这里面的内容都是芒果来完成的，其实都不需要财务同事再去填什么东西 … 只要两个人，一个人发起，
 * 一个人批复就行了。这个批复的人或者是财务，或者是我，只有这两个选择。销售不能自己又发起又批复的。"
 *
 * Sales (or anyone in L2C) asks; what will be issued is prepared at that moment — the lines and amounts from the quote, the
 * Thai names from the quote or, where it has none, written by 芒果 — and kept on the ask. Finance or the MD, never the one
 * who asked, issues it with one click; the order's cost is recognised in the same click when nothing about it is left to
 * decide. 芒果 does not approve these: the second person is finance or the MD, nobody else.
 */
import { prisma } from "@/lib/db";
import { can } from "@/lib/caps";
import { actorWith } from "@/server/guard";
import { audit } from "@/server/audit";
import { dayNow } from "@/lib/dates";
import { earlyInvoice } from "@/lib/early-invoice";
import { billsBeforeTax } from "@/lib/modes";
import { declineInvoiceLines } from "@/server/decline";
import { issueInvoice, issueInvoiceFirst, issueTaxInvoice } from "@/server/to";
import { confirmOrderCost } from "@/server/job-cost";
import { translateFields } from "@/server/ai";

export type InvoiceKind = "BILL_FIRST" | "TAX";
export type AskPayload = { th: string[]; issuedAt: string | null; byMango: number[] };

/** The lines a TITH carries: the quote's (or a declined quote's fees), with the Thai names given — the page's own rule. */
export async function taxLines(no: string, th: (string | null | undefined)[]) {
  const o = await prisma.serviceOrder.findUniqueOrThrow({ where: { no }, include: { lines: { orderBy: { lineNo: "asc" } }, decline: { select: { id: true } } } });
  const fees = o.decline ? await declineInvoiceLines(no) : null;
  return fees ? fees.map((l, i) => ({ ...l, descriptionLocal: th[i]?.trim() || l.descriptionLocal || "" }))
    : o.lines.map((l, i) => ({ descriptionLocal: th[i]?.trim() || l.descriptionLocal || "", descriptionEn: l.description, qty: Number(l.qty), unit: l.unit, unitPrice: Number(l.unitPrice) }));
}

/** Issue now: finance or the MD — the page's own button, and the click that confirms an ask. Returns the numbers issued. */
export async function issueNow(input: { no: string; actorCode: string; kind: InvoiceKind; th?: (string | null | undefined)[]; issuedAt?: Date }): Promise<string[]> {
  if (input.kind === "BILL_FIRST") return [(await issueInvoiceFirst({ serviceOrderNo: input.no, actorCode: input.actorCode, issuedAt: input.issuedAt })).no];
  const lines = await taxLines(input.no, input.th ?? []);
  const missing = lines.findIndex((l) => !l.descriptionLocal);
  if (missing >= 0) throw new Error(`THAI_NAME_REQUIRED:${missing + 1}`);
  const ti = await issueTaxInvoice({ serviceOrderNo: input.no, actorCode: input.actorCode, issuedAt: input.issuedAt, lines });
  const iv = await issueInvoice({ serviceOrderNo: input.no, actorCode: input.actorCode, taxInvoiceNo: ti.no, issuedAt: input.issuedAt });
  return [ti.no, iv.no];
}

/** 发起开票: one open ask per order; 芒果 writes the Thai names the quote lacks (the one who asks sees them and may change them). */
export async function askInvoice(input: { no: string; actorCode: string; kind: InvoiceKind; th: (string | null | undefined)[]; issuedAt?: string | null }) {
  const actor = await actorWith(input.actorCode, can.bill);
  const o = await prisma.serviceOrder.findUniqueOrThrow({ where: { no: input.no }, select: { id: true, no: true, invoiceAsks: { where: { status: "ASKED" }, select: { id: true } } } });
  if (o.invoiceAsks.length) throw new Error(`INVOICE_ASK_OPEN:${o.no}`);
  const th = [...input.th].map((x) => x?.trim() || "");
  const byMango: number[] = [];
  if (input.kind === "TAX") {
    const lines = await taxLines(o.no, th);
    const gaps = lines.map((l, i) => (l.descriptionLocal ? -1 : i)).filter((i) => i >= 0);
    if (gaps.length) {
      try {
        const out = await translateFields(Object.fromEntries(gaps.map((i) => [String(i), String(lines[i].descriptionEn ?? "")])), "th");
        for (const i of gaps) if (out[String(i)]?.trim()) { th[i] = out[String(i)].trim(); byMango.push(i + 1); }
      } catch (e) { console.error("[invoice-ask] Thai names", (e as Error).message); }
      const still = (await taxLines(o.no, th)).findIndex((l) => !l.descriptionLocal);
      if (still >= 0) throw new Error(`THAI_NAME_REQUIRED:${still + 1}`);
    }
    th.splice(0, th.length, ...Array.from({ length: lines.length }, (_, i) => th[i] ?? ""));
  }
  const payload: AskPayload = { th: input.kind === "TAX" ? Array.from(th, (x) => x ?? "") : [], issuedAt: input.issuedAt?.trim() || null, byMango };
  const ask = await prisma.invoiceAsk.create({ data: { serviceOrderId: o.id, kind: input.kind, payload, askedBy: actor.code } });
  await audit(actor.id, "INVOICE_ASKED", o.no, { kind: input.kind, byMango });
  return ask;
}

/** 确认开票 / 退回: finance or the MD, never the one who asked. Confirming issues exactly what was asked for. */
export async function decideInvoiceAsk(input: { id: string; actorCode: string; issue: boolean; note?: string }) {
  const actor = await actorWith(input.actorCode, can.invoice);
  const ask = await prisma.invoiceAsk.findUniqueOrThrow({ where: { id: input.id }, include: { serviceOrder: { include: { customer: { select: { invoiceWithDelivery: true } }, decline: { select: { id: true } }, invoices: { select: { cancelledAt: true, taxInvoiceId: true } } } } } });
  if (ask.status !== "ASKED") throw new Error(`INVOICE_ASK_DONE:${ask.status}`);
  if (ask.askedBy === actor.code) throw new Error("INVOICE_ASK_SAME_PERSON"); // 销售不能自己又发起又批复
  const o = ask.serviceOrder, p = ask.payload as AskPayload;
  if (!input.issue) {
    if (!input.note?.trim()) throw new Error("REASON_REQUIRED");
    await prisma.invoiceAsk.update({ where: { id: ask.id }, data: { status: "RETURNED", decidedBy: actor.code, decidedAt: new Date(), note: input.note.trim() } });
    await audit(actor.id, "INVOICE_ASK_RETURNED", o.no, { note: input.note.trim(), askedBy: ask.askedBy });
    return [];
  }
  // the cost: recognised with this click when nothing about it is left to decide (not before acceptance, not for the
  // TITH that only follows its IVTH); if something is, the cost card on the page says what — finance's own decision
  const bareTax = ask.kind === "TAX" && billsBeforeTax(o.mode) && o.invoices.some((i) => !i.cancelledAt && !i.taxInvoiceId);
  if (!o.costConfirmedAt && !earlyInvoice(o) && !bareTax) {
    // what the system lacks (a salary record, a part's price) is written down for the record by this click — 芒果 prepares,
    // the approver confirms; what still needs a decision (open purchases or expenses, Sales' estimates) stops it and says so
    try { await confirmOrderCost({ no: o.no, actorCode: actor.code }); }
    catch (e) {
      const m = /^COST_GAPS_NEED_NOTE:(.*)$/.exec((e as Error).message);
      if (!m) throw e;
      await confirmOrderCost({ no: o.no, actorCode: actor.code, note: `确认开票时一并认可（${actor.code}）。系统缺：${m[1]}` });
    }
  }
  const nos = await issueNow({ no: o.no, actorCode: actor.code, kind: ask.kind as InvoiceKind, th: p.th, issuedAt: dayNow(p.issuedAt ?? undefined) });
  await prisma.invoiceAsk.update({ where: { id: ask.id }, data: { status: "ISSUED", decidedBy: actor.code, decidedAt: new Date(), issuedNos: nos } });
  await audit(actor.id, "INVOICE_ASK_ISSUED", o.no, { nos, askedBy: ask.askedBy });
  return nos;
}

/** Withdrawn by the one who asked (or finance / the MD) while it waits. */
export async function withdrawInvoiceAsk(input: { id: string; actorCode: string }) {
  const actor = await prisma.employee.findUniqueOrThrow({ where: { code: input.actorCode } });
  const ask = await prisma.invoiceAsk.findUniqueOrThrow({ where: { id: input.id }, include: { serviceOrder: { select: { no: true } } } });
  if (ask.status !== "ASKED") throw new Error(`INVOICE_ASK_DONE:${ask.status}`);
  if (ask.askedBy !== actor.code && !can.invoice(actor)) throw new Error("NO_PERMISSION");
  await prisma.invoiceAsk.update({ where: { id: ask.id }, data: { status: "WITHDRAWN", decidedBy: actor.code, decidedAt: new Date() } });
  await audit(actor.id, "INVOICE_ASK_WITHDRAWN", ask.serviceOrder.no, {});
}
