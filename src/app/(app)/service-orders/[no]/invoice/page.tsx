import Link from "next/link";
import { can, hasRole } from "@/lib/caps";
import { fxFields, rateFor } from "@/server/fx";
import { fxMark } from "@/lib/fx-label";
import { assertOrderAccess } from "@/server/scope";
import { localIso } from "@/lib/dates";
import { getTranslations } from "next-intl/server";
import { prisma } from "@/lib/db";
import { decideTaxInvoiceVoid, issueCreditNote, issueInvoice, issueInvoiceFirst, issueTaxInvoice, allowInvoiceEarly, requestTaxInvoiceVoid, voidCreditNote, withdrawInvoiceFirst, withdrawVoidRequest } from "@/server/to";
import { billsBeforeTax } from "@/lib/modes";
import { liveNumbers } from "@/lib/numbering";
import { currentEmployee } from "@/server/auth";
import { guarded } from "@/lib/action-result";
import { businessClosureOn } from "@/lib/closure";
import { Alert, Card, Field, Grid, Table, Tag, Value, btnGhost, inputCls } from "@/components/ui";
import { beforeAcceptance, earlyInvoice } from "@/lib/early-invoice";
import { StepPage, dayNow, loadOrder, str } from "../_shell";
import { confirmOrderCost, costChoices, isSettled, lineCosts, openCostItems, orderCost, standingTotal, type LineCost, type OrderCost } from "@/server/job-cost";
import { declineInvoiceLines } from "@/server/decline";
import { totals } from "@/lib/money";
import { askInvoice, decideInvoiceAsk, issueNow, taxLines, withdrawInvoiceAsk, type AskPayload } from "@/server/invoice-ask";
import { InvoiceAskCard } from "@/components/InvoiceAskCard";
import { chosenBranch } from "@/lib/tax-branch";

export const dynamic = "force-dynamic";

/** 开票 — wireframe 9 (top half): TITH tax invoice in THB with Thai item names and VAT shown separately, then IVTH. */
export default async function Invoice({ params, searchParams }: { params: Promise<{ no: string }>; searchParams: Promise<{ ok?: string; error?: string }> }) {
  const [{ no }, { ok, error }] = await Promise.all([params, searchParams]);
  const order = await loadOrder(no);
  const [t, u] = await Promise.all([getTranslations("common"), getTranslations("ui")]);
  const me = await currentEmployee(); await assertOrderAccess(me, no);
  const fx = await rateFor(order.currency); // what the tax invoice will be booked at: 中国银行价, or 财务手工价 of the day
  const taxInvoices = await prisma.taxInvoice.findMany({ where: { serviceOrderId: order.id }, orderBy: { issuedAt: "asc" }, include: { invoices: { select: { no: true, cancelledAt: true, paidAmount: true } }, creditNotes: { orderBy: { issuedAt: "asc" } } } });
  const mayCredit = can.invoice(me);
  // 发起开票 → 确认开票 (朱总 2026-12-16): Sales ask, finance or the MD issue with one click — never the one who asked
  const issuer = can.invoice(me);
  const asks = await prisma.invoiceAsk.findMany({ where: { serviceOrderId: order.id }, orderBy: { askedAt: "desc" }, take: 5 });
  const ask = asks.find((a) => a.status === "ASKED");
  const returned = !ask ? asks.find((a) => a.status === "RETURNED") : undefined;
  const askPeople = new Map((await prisma.employee.findMany({ where: { code: { in: asks.flatMap((a) => [a.askedBy, a.decidedBy ?? ""]) } }, select: { code: true, name: true } })).map((e) => [e.code, e.name]));
  const active = taxInvoices.find((x) => !x.voidedAt);
  const mayIssue = can.bill(me); // 开票 is L2C: Sales, finance, the MD (朱总 2026-12-15)
  // 需求清单 v4 V4-P0-06: an invoice is issued only for an accepted order worth more than zero (or the inspection fee of
  // a refused quote), and only after finance has checked it — the button is not offered otherwise, and says why.
  const reissue = order.status === "INVOICED" && taxInvoices.length > 0 && taxInvoices.every((x) => x.voidedAt);
  // 请款和税票分开 (朱总 2026-11-29): a service order is billed on the IVTH first; the tax invoice is the step after it
  const bill = billsBeforeTax(order.mode) && !order.decline;
  const bare = bill && !active && (order.status === "INVOICED" || !!earlyInvoice(order)) ? order.invoices.find((i) => !i.cancelledAt && !i.taxInvoiceId) : undefined; // the IVTH waiting for its tax invoice
  // 带票交付 / 验收前开票 (朱总 2026-12-15): the customer's PO is confirmed and the customer is marked, or the MD allowed it here
  const earlyWhy = earlyInvoice(order);
  const stage = order.decline ? order.status === "DECLINED" : order.status === "ACCEPTED" || reissue || !!bare || !!earlyWhy;
  const mayAllowEarly = hasRole(me, "MD") && !earlyWhy && beforeAcceptance(order.status) && !!earlyInvoice({ ...order, invoiceEarlyAt: new Date() });
  const canIssue0 = !active && mayIssue;
  // 客户拒绝报价: the tax invoice carries the inspection fee, one line per charged machine, instead of the declined quote
  const feeLines = order.decline ? await declineInvoiceLines(no) : null;
  const entity = await prisma.legalEntity.findUniqueOrThrow({ where: { id: order.entityId } });
  const shown = feeLines ? feeLines.map((l, i) => ({ id: `fee${i}`, lineNo: i + 1, descriptionLocal: l.descriptionLocal, description: l.descriptionEn, qty: 1, unitPrice: l.unitPrice, amount: l.unitPrice }))
    : order.lines.map((l) => ({ id: l.id, lineNo: l.lineNo, descriptionLocal: l.descriptionLocal, description: l.description, qty: Number(l.qty), unitPrice: Number(l.unitPrice), amount: Number(l.amount) }));
  const sum = feeLines ? totals(feeLines, Number(entity.vatRate)) : { subtotal: Number(order.subtotal ?? 0), vatAmount: Number(order.vatAmount ?? 0), total: Number(order.total ?? 0) };
  const whyNot = !stage ? "notAccepted" : sum.total <= 0 ? "zero" : null;
  // Sales issue the invoice (L2C) but never see what we paid: until finance (or the MD) has recognised the order's real
  // cost, the page says so instead of offering a form that would be refused (朱总 2026-12-15)
  // an ask waiting: no second way in until it is confirmed, returned or withdrawn
  const canIssue = canIssue0 && !whyNot && !ask; // first issue, or re-issue after every earlier TITH was voided
  const today = localIso(new Date())!.slice(0, 10);
  const due = localIso(new Date(Date.now() + order.customer.paymentTermDays * 86400000))!.slice(0, 10);
  async function save(f: FormData) {
    "use server";
    await guarded(async () => {
      const me = await currentEmployee(); await assertOrderAccess(me, no);
      if (f.get("checked") !== "on") throw new Error("INVOICE_NOT_CHECKED");
      const o = await prisma.serviceOrder.findUniqueOrThrow({ where: { no }, include: { lines: { orderBy: { lineNo: "asc" } }, decline: { select: { id: true } } } });
      const count = o.decline ? (await declineInvoiceLines(no)).length : o.lines.length;
      const th = Array.from({ length: count }, (_, i) => str(f, `th${i}`));
      // 开票的时候要可选 (朱总 2026-12-23): 总公司 / 分公司 / 不印 is chosen here, by who issues or asks
      const buyerBranch = chosenBranch(String(f.get("branchKind") ?? ""), String(f.get("branchNo") ?? ""));
      if (!can.invoice(me)) { await askInvoice({ no, actorCode: me.code, kind: "TAX", th, issuedAt: str(f, "issuedAt"), buyerBranch }); return { ok: "invoiceAsked", to: `/service-orders/${no}/invoice` }; }
      const nos = await issueNow({ no, actorCode: me.code, kind: "TAX", th, issuedAt: dayNow(str(f, "issuedAt")), buyerBranch });
      return { ok: nos.join(" · "), to: `/service-orders/${no}` };
    }, `/service-orders/${no}/invoice`);
  }
  async function billFirst(f: FormData) {
    "use server";
    await guarded(async () => {
      const me = await currentEmployee(); await assertOrderAccess(me, no);
      if (f.get("checked") !== "on") throw new Error("INVOICE_NOT_CHECKED");
      if (!can.invoice(me)) { await askInvoice({ no, actorCode: me.code, kind: "BILL_FIRST", th: [], issuedAt: str(f, "issuedAt") }); return { ok: "invoiceAsked", to: `/service-orders/${no}/invoice` }; }
      const [iv] = await issueNow({ no, actorCode: me.code, kind: "BILL_FIRST", issuedAt: dayNow(str(f, "issuedAt")) });
      return { ok: iv, to: `/service-orders/${no}/invoice` };
    }, `/service-orders/${no}/invoice`);
  }
  async function decideAsk(f: FormData) {
    "use server";
    await guarded(async () => {
      const me = await currentEmployee(); await assertOrderAccess(me, no);
      const issue = f.get("issue") === "1";
      const nos = await decideInvoiceAsk({ id: String(f.get("id")), actorCode: me.code, issue, note: String(f.get("note") ?? "") });
      return issue ? { ok: nos.join(" · "), to: `/service-orders/${no}` } : "askReturnedOk";
    }, `/service-orders/${no}/invoice`);
  }
  async function withdrawAsk(f: FormData) {
    "use server";
    await guarded(async () => { const me = await currentEmployee(); await assertOrderAccess(me, no); await withdrawInvoiceAsk({ id: String(f.get("id")), actorCode: me.code }); return "askWithdrawnOk"; }, `/service-orders/${no}/invoice`);
  }
  async function allowEarly(f: FormData) {
    "use server";
    await guarded(async () => { const me = await currentEmployee(); await assertOrderAccess(me, no); await allowInvoiceEarly({ no, actorCode: me.code, reason: String(f.get("reason") ?? ""), undo: f.get("undo") === "1" }); return f.get("undo") === "1" ? "earlyUndone" : "earlyAllowed"; }, `/service-orders/${no}/invoice`);
  }
  async function withdrawBill(f: FormData) {
    "use server";
    await guarded(async () => { const me = await currentEmployee(); await assertOrderAccess(me, no); await withdrawInvoiceFirst({ invoiceNo: String(f.get("iv")), actorCode: me.code, reason: String(f.get("reason") ?? "") }); return "ivWithdrawn"; }, `/service-orders/${no}/invoice`);
  }
  // 开票前成本认可 (朱总 2026-11-18)
  const seeCost = can.invoice(me);
  // 开票即结算 (朱总 2026-11-18 11:59): with a tax invoice standing, what was recognised is frozen and shown as it was
  const frozen = seeCost && !!order.costDetail && (await isSettled(order.id));
  // invoiced before acceptance: the cost is recognised here once the order is accepted
  // 成本认可在关单前 (朱总 2026-12-18): shown from acceptance on until it is recognised; it stops the close, never the invoice
  const settleAfterEarly = ["ACCEPTED", "INVOICED", "CLOSED"].includes(order.status) && !order.costConfirmedAt && !order.decline;
  const snap = order.costDetail as unknown as (OrderCost & { lines?: LineCost[]; map?: Record<string, string>; note?: string | null; recordsTotal?: number; standing?: number }) | null;
  const cost: OrderCost | null = !seeCost ? null : frozen ? snap : await orderCost(order.id);
  // 总成本 = 系统单据 + 报价时写、没有单据的成本 (朱总 2026-11-28)
  const liveLines: LineCost[] = !cost || frozen ? [] : await lineCosts(order.id, cost, snap?.map ?? {});
  const records = !cost ? 0 : frozen ? snap?.recordsTotal ?? cost.total : cost.total;
  const standing = !cost ? 0 : frozen ? snap?.standing ?? 0 : standingTotal(liveLines);
  const grand = Math.round((records + standing) * 100) / 100;
  const costOk = frozen || (!!order.costConfirmedAt && !!cost && Math.abs(grand - Number(order.costActual ?? 0)) <= 0.005);
  const costLines: LineCost[] = !cost ? [] : frozen || costOk ? snap?.lines ?? [] : liveLines;
  const choices = cost ? costChoices(cost) : [];
  const openItems = cost && !frozen ? await openCostItems(order) : [];
  async function okCost(f: FormData) {
    "use server";
    await guarded(async () => {
      const me = await currentEmployee(); await assertOrderAccess(me, no);
      const map: Record<string, string> = {}; for (const [k, v] of f.entries()) if (k.startsWith("m") && typeof v === "string" && v) map[k.slice(1)] = v;
      await confirmOrderCost({ no, actorCode: me.code, map, note: str(f, "note") }); return "costConfirmed";
    }, `/service-orders/${no}/invoice`);
  }
  async function requestVoid(f: FormData) {
    "use server";
    await guarded(async () => { const me = await currentEmployee(); await assertOrderAccess(me, no); await requestTaxInvoiceVoid({ taxInvoiceNo: String(f.get("ti")), actorCode: me.code, reason: String(f.get("reason") ?? "") }); return "voidRequested"; }, `/service-orders/${no}/invoice`);
  }
  async function decideVoid(f: FormData) {
    "use server";
    await guarded(async () => { const me = await currentEmployee(); await assertOrderAccess(me, no); await decideTaxInvoiceVoid({ taxInvoiceNo: String(f.get("ti")), actorCode: me.code, decision: f.get("decision") as "APPROVED", note: str(f, "note") }); return f.get("decision") === "APPROVED" ? "voidApproved" : "voidRejected"; }, `/service-orders/${no}/invoice`);
  }
  async function credit(f: FormData) {
    "use server";
    await guarded(async () => { const me = await currentEmployee(); await assertOrderAccess(me, no); const cn = await issueCreditNote({ taxInvoiceNo: String(f.get("ti")), actorCode: me.code, reason: String(f.get("reason") ?? ""), subtotal: Number(f.get("subtotal")) }); return { ok: cn.no, to: `/service-orders/${no}/invoice` }; }, `/service-orders/${no}/invoice`);
  }
  async function voidCredit(f: FormData) {
    "use server";
    await guarded(async () => { const me = await currentEmployee(); await assertOrderAccess(me, no); await voidCreditNote({ no: String(f.get("cn")), actorCode: me.code, reason: String(f.get("reason") ?? "") }); return { ok: String(f.get("cn")), to: `/service-orders/${no}/invoice` }; }, `/service-orders/${no}/invoice`);
  }
  async function withdrawVoid(f: FormData) {
    "use server";
    await guarded(async () => { const me = await currentEmployee(); await assertOrderAccess(me, no); await withdrawVoidRequest({ no: String(f.get("docNo")), actorCode: me.code }); return "voidWithdrawn"; }, `/service-orders/${no}/invoice`);
  }
  const voidTag = (x: (typeof taxInvoices)[number]) => x.voidedAt ? <Tag hot>{u("tiVoided")}</Tag> : x.voidStatus === "REQUESTED" ? <Tag hot>{u("tiVoidRequested")}</Tag> : x.voidStatus === "REJECTED" ? <Tag>{u("tiVoidRejected")}</Tag> : <Tag>{u("tiValid")}</Tag>;
  return (
    <StepPage order={order} title={feeLines ? u("step_invoiceFee") : u("step_invoice")} ok={ok === "costConfirmed" ? u("costConfirmed") : ok === "ivWithdrawn" ? u("ivWithdrawn") : ok === "voidWithdrawn" ? u("voidWithdrawn") : ok === "voidRequested" ? u("tiVoidRequested") : ok === "voidApproved" ? u("tiVoided") : ok === "voidRejected" ? u("tiVoidRejected") : ok === "invoiceAsked" ? u("invoiceAskedOk") : ok === "askReturnedOk" ? u("askReturnedOk") : ok === "askWithdrawnOk" ? u("askWithdrawnOk") : ok === "earlyAllowed" ? u("earlyAllowedOk") : ok === "earlyUndone" ? u("earlyUndoneOk") : ok} error={error} saveLabel={businessClosureOn() && canIssue ? (issuer ? u(bare ? "issueTiOnly" : bill ? "issueIvFirst" : "issueTiIv") : u(bare ? "askTiOnly" : bill ? "askIvFirst" : "askTiIv")) : ""} notice={businessClosureOn() ? undefined : u("closureOffNotice")}>
      {taxInvoices.length > 0 && (
        <Card title={<>{u("taxInvoicesIssued")} <Tag>{taxInvoices.length}</Tag></>}>
          <Table head={["TITH", u("bookNo"), u("issueDate"), t("total"), "IVTH", t("status"), u("voidReason"), ""]}>
            {taxInvoices.map((x) => (
              <tr key={x.id} className={x.voidedAt ? "text-navy/50 line-through" : ""}>
                <td className="font-mono"><a className="text-blue hover:underline" href={`/api/documents/${x.no}/render?format=pdf`}>{x.no}</a></td>
                <td className="font-mono text-xs">{x.bookNo ? `${x.bookNo} / ${x.bookSeq}` : "—"}</td>
                <td>{localIso(x.issuedAt)!.slice(0, 10)}</td><td>{x.currency} {Number(x.total).toFixed(2)}</td>
                <td className="font-mono text-xs">{x.invoices.map((i) => <a key={i.no} data-paper={i.no} href={`/api/documents/${i.no}/render?format=pdf`} target="_blank" rel="noopener" className={`block text-blue hover:underline ${i.cancelledAt ? "line-through" : ""}`}>{i.no}</a>)}</td>
                <td className="no-underline">{voidTag(x)}</td>
                <td className="text-xs">{x.voidRequestReason ?? ""}{x.voidDecisionNote ? <span className="block text-navy/60">MD: {x.voidDecisionNote}</span> : null}</td>
                <td className="space-y-1 text-xs no-underline">
                  {!x.voidedAt && x.voidStatus !== "REQUESTED" && <details><summary className={`${btnGhost} inline-flex cursor-pointer items-center whitespace-nowrap`}>{u("voidBtn")}</summary>
                    <form action={requestVoid} className="mt-1 flex flex-wrap gap-1"><input type="hidden" name="ti" value={x.no} /><input name="reason" required placeholder={u("voidReason")} className={`${inputCls} w-44`} /><button className={`${btnGhost} whitespace-nowrap`}>{u("requestVoid")}</button></form></details>}
                  {!x.voidedAt && mayCredit && <details><summary className={`${btnGhost} inline-flex cursor-pointer items-center whitespace-nowrap`}>{u("creditBtn")}</summary>
                    <form action={credit} className="mt-1 flex flex-wrap gap-1"><input type="hidden" name="ti" value={x.no} /><input name="subtotal" type="number" step="0.01" min="0.01" inputMode="decimal" required placeholder={u("creditAmountPh")} className={`${inputCls} w-40`} /><input name="reason" required placeholder={u("creditReason")} className={`${inputCls} w-44`} /><button className={`${btnGhost} whitespace-nowrap`}>{u("creditIssue")}</button></form></details>}
                  {x.voidStatus === "REQUESTED" && hasRole(me, "MD") && <form action={decideVoid} className="flex flex-wrap gap-1"><input type="hidden" name="ti" value={x.no} /><input name="note" placeholder={t("note")} className={`${inputCls} w-36`} /><button name="decision" value="APPROVED" className="min-h-10 whitespace-nowrap rounded-lg border border-alert px-3 text-sm font-semibold text-alert-ink">{u("approveVoid")}</button><button name="decision" value="REJECTED" className={`${btnGhost} whitespace-nowrap`}>{u("rejectVoid")}</button></form>}
                  {x.voidStatus === "REQUESTED" && !hasRole(me, "MD") && <span className="text-navy/60">{u("awaitingMd")}</span>}
                  {x.voidStatus === "REQUESTED" && !x.voidedAt && (x.voidRequestedById === me.id || can.bill(me)) && <form action={withdrawVoid}><input type="hidden" name="docNo" value={x.no} /><button className="text-xs text-blue underline">{u("voidWithdraw")}</button></form>}
                </td>
              </tr>
            ))}
          </Table>
          <p className="text-xs text-navy/70">{u("voidRules")}</p>
          {taxInvoices.some((x) => x.creditNotes.length > 0) && <Table head={["CNTH", "TITH", u("issueDate"), u("creditAmount"), t("total"), u("creditReason"), ""]}>
            {taxInvoices.flatMap((x) => x.creditNotes.map((c) => <tr key={c.id} className={c.voidedAt ? "text-navy/50 line-through" : ""}>
              <td className="font-mono">{c.no}</td><td className="font-mono text-xs">{x.no}</td><td>{localIso(c.issuedAt)!.slice(0, 10)}</td><td className="text-right">−{Number(c.subtotal).toFixed(2)}</td><td className="text-right">−{c.currency} {Number(c.total).toFixed(2)}</td><td className="text-xs">{c.reason}{c.voidReason ? ` · ${u("tiVoided")}: ${c.voidReason}` : ""}</td>
              <td className="no-underline">{c.voidedAt ? <Tag hot>{u("tiVoided")}</Tag> : hasRole(me, "MD") ? <details><summary className={`${btnGhost} inline-flex cursor-pointer items-center whitespace-nowrap`}>{u("voidBtn")}</summary><form action={voidCredit} className="mt-1 flex flex-wrap gap-1"><input type="hidden" name="cn" value={c.no} /><input name="reason" required placeholder={u("voidReason")} className={`${inputCls} w-44`} /><button className={`${btnGhost} whitespace-nowrap`}>{u("approveVoid")}</button></form></details> : null}</td></tr>))}
          </Table>}
        </Card>
      )}
      {bill && !active && <Card title={u("billStepsTitle")}>
        <ol className="grid gap-2 text-sm md:grid-cols-3">
          <li className={`rounded-lg border px-3 py-2 ${bare ? "border-navy/30 bg-blue/10" : "border-blue ring-1 ring-blue"}`}><b>1 · {u("billStep1")}</b><span className="block text-xs text-navy/70">{bare ? <>✓ <a className="font-mono text-blue underline" href={`/api/documents/${bare.no}/render?format=pdf`}>{bare.no}</a> · {order.currency} {Number(bare.amountDue).toFixed(2)} · {localIso(bare.issuedAt)!.slice(0, 10)}</> : u("billStep1Say")}</span></li>
          <li className={`rounded-lg border px-3 py-2 ${bare ? "border-blue ring-1 ring-blue" : "border-navy/25 text-navy/60"}`}><b>2 · {u("billStep2")}</b><span className="block text-xs text-navy/70">{u("billStep2Say")}</span></li>
          <li className="rounded-lg border border-navy/25 px-3 py-2 text-navy/60"><b>3 · {u("billStep3")}</b><span className="block text-xs text-navy/70">{u("billStep3Say")}</span></li>
        </ol>
        {bare && hasRole(me, "MD") && <details className="mt-2 text-xs"><summary className={`${btnGhost} inline-flex cursor-pointer items-center whitespace-nowrap`}>{u("ivWithdrawBtn")}</summary>
          <form action={withdrawBill} data-nodraft className="mt-1 flex flex-wrap gap-1"><input type="hidden" name="iv" value={bare.no} /><input name="reason" required placeholder={u("voidReason")} className={`${inputCls} w-56`} /><button className={`${btnGhost} whitespace-nowrap`}>{u("approveVoid")}</button></form></details>}
        {bare && !hasRole(me, "MD") && <p className="mt-2 text-xs text-navy/60">{u("ivWithdrawMd")}</p>}
      </Card>}
      {businessClosureOn() && !liveNumbers() && <Alert>{u("testSeriesNotice")}</Alert>}
      {!mayIssue && !active && <Alert>{u(stage ? "invoiceByFinance" : "invoiceNotYet")}</Alert>}
      {mayIssue && !active && whyNot && <Alert>{u(`invoiceWhyNot_${whyNot}`)}</Alert>}
      {earlyWhy && !order.lockedAt && <div className="rounded-lg border border-[#E6A23C] bg-[#FFF4E5] px-4 py-2 text-sm text-[#7A4A00]" role="status">
        <b>{u(earlyWhy === "CUSTOMER" ? "earlyByCustomer" : "earlyByMd")}</b>{earlyWhy === "MD" && order.invoiceEarlyReason ? <> · {order.invoiceEarlyReason}</> : null}
        <span className="block">{u("earlySay")}</span>
        {earlyWhy === "MD" && hasRole(me, "MD") && !order.invoices.some((i) => !i.cancelledAt) && !active && <form action={allowEarly} className="mt-1"><input type="hidden" name="undo" value="1" /><button className="text-xs text-blue underline">{u("earlyUndo")}</button></form>}
      </div>}
      {mayAllowEarly && <form action={allowEarly} data-nodraft className="flex flex-wrap items-end gap-2 rounded-lg border border-navy/20 bg-white px-4 py-3 text-sm">
        <span className="w-full font-semibold text-navy">{u("earlyAllowTitle")}</span>
        <span className="w-full text-xs text-navy/70">{u("earlyAllowHint")}</span>
        <input name="reason" required placeholder={u("earlyReason")} className={`${inputCls} min-w-64 flex-1`} />
        <button className={btnGhost}>{u("earlyAllowBtn")}</button>
      </form>}
      {settleAfterEarly && !seeCost && <Alert>{u("earlyCostAfter")}</Alert>}
      {ask && <InvoiceAskCard ask={ask} names={askPeople} me={me.code} issuer={issuer} lines={ask.kind === "TAX" ? await taxLines(no, (ask.payload as AskPayload).th) : null} total={Number(order.total ?? 0)} currency={order.currency} u={u} decide={decideAsk} withdraw={withdrawAsk} />}
      {returned && <Alert>{u("askReturned", { who: askPeople.get(returned.decidedBy ?? "") ?? returned.decidedBy ?? "", note: returned.note ?? "" })}</Alert>}
      {!issuer && canIssue && <p className="text-sm text-navy/70">{u("askHint")}</p>}
      {active && <Alert>{u("tiExistsNotice", { no: active.no })}</Alert>}
      {cost && (frozen || (!active && stage && !earlyWhy) || settleAfterEarly) && <div id="cost" className="scroll-mt-20"><Card title={<>{u("costCard")} {frozen ? <Tag>{u("costFrozenTag")}</Tag> : null} {costOk ? <Tag>{u("costOkTag", { by: order.costConfirmedBy ?? "", at: localIso(order.costConfirmedAt!)!.slice(0, 16).replace("T", " ") })}</Tag> : <Tag hot>{order.costConfirmedAt ? u("costChangedTag") : u("costWaitTag")}</Tag>}</>} accent={!costOk}>
        <p className="mb-2 text-sm">{u("costSay")}</p>
        <Table head={[u("costKind"), u("costRef"), u("costWhat"), t("qty"), u("unitCost"), t("amount")]}>
          {([["costParts", cost.parts], ["costPurchases", cost.purchases], ["costLabour", cost.labour], ["costExpenses", cost.expenses]] as const).flatMap(([k, rows]) => rows.map((r, i) => <tr key={`${k}${i}`}>
            <td className="whitespace-nowrap">{u(k)}</td><td className="whitespace-nowrap font-mono text-xs">{r.ref}</td><td>{r.what}{r.note ? <span className="block text-xs text-navy/60">{r.note}</span> : null}</td>
            <td className="whitespace-nowrap tabular-nums">{r.qty} {r.unit}</td><td className={`text-right tabular-nums ${r.unitCost == null ? "font-semibold text-alert-ink" : ""}`}>{r.unitCost == null ? u("costNone") : r.unitCost.toFixed(2)}</td><td className="text-right tabular-nums">{r.amount.toFixed(2)}</td></tr>))}
          {standing > 0 && costLines.filter((l) => l.stands && l.real != null).map((l) => <tr key={`st${l.lineNo}`}>
            <td className="whitespace-nowrap">{u("costStanding")}</td><td className="whitespace-nowrap font-mono text-xs">#{l.lineNo}</td><td>{l.description}<span className="block text-xs text-navy/60">{u(l.source === "NO_ISSUE" ? "costSrcNoIssue" : "costSrcKeep")}</span></td>
            <td className="whitespace-nowrap tabular-nums">1</td><td className="text-right tabular-nums">{l.real!.toFixed(2)}</td><td className="text-right tabular-nums">{l.real!.toFixed(2)}</td></tr>)}
          {grand === 0 && <tr><td colSpan={6} className="text-navy/60">{u("costEmpty")}</td></tr>}
        </Table>
        <p className="mt-2 text-right text-[13px]">{u("costParts")} {cost.partsTotal.toFixed(2)} · {u("costPurchases")} {cost.purchasesTotal.toFixed(2)} · {u("costLabour")} {cost.labourTotal.toFixed(2)}（{cost.hours} h）· {u("costExpenses")} {cost.expensesTotal.toFixed(2)}{standing > 0 ? ` · ${u("costStanding")} ${standing.toFixed(2)}` : ""}</p>
        <p className="text-right text-sm"><b>{u("costActualTotal")} {order.currency} {grand.toFixed(2)}</b> · {u("costQuoted")} {order.costTotal != null ? Number(order.costTotal).toFixed(2) : "—"} · {u("costRealMargin")} {sum.subtotal > 0 ? `${(((sum.subtotal - grand) / sum.subtotal) * 100).toFixed(1)}%` : "—"}</p>
        {cost.missing.length > 0 && <Alert>{u("costMissing", { list: cost.missing.join("、") })}</Alert>}
        {openItems.length > 0 && <Alert>{u("costOpenItems", { list: openItems.join("、") })}</Alert>}
        {snap?.note && costOk && <p className="mt-1 text-xs text-navy/70">{u("costNoteWas")}：{snap.note}</p>}
        <form action={okCost} data-nodraft className="mt-3">
          <h3 className="mb-1 text-sm font-semibold">{u("costByLine")}</h3>
          <Table head={["#", u("costWhat"), u("costQuotedCol"), "", u("costRealCol"), u("costSrcCol")]}>
            {costLines.map((l) => <tr key={l.lineNo} className={l.est && l.real == null ? "bg-[#FFF5F4]" : ""}>
              <td>{l.lineNo}</td><td>{l.description}{l.est ? <span className="ml-1 whitespace-nowrap rounded bg-[#E5E9EF] px-1.5 py-0.5 text-[11px] text-navy/70">{u("estTag")}</span> : null}</td>
              <td className="whitespace-nowrap text-right tabular-nums">{l.quoted != null ? l.quoted.toFixed(2) : "—"}</td><td>→</td>
              <td className={`whitespace-nowrap text-right tabular-nums ${l.real == null ? "font-semibold text-[#C0392B]" : ""}`}>{l.real != null ? l.real.toFixed(2) : u("costNotReplaced")}</td>
              <td>{(l.ask ?? l.est) && !costOk ? <select name={`m${l.lineNo}`} defaultValue={l.choice ?? ""} className={`${inputCls} min-w-40`}>{l.est ? <option value="">{u("costPick")}</option> : <option value="keep">{u("costChoiceKeep", { amount: (l.quoted ?? 0).toFixed(2) })}</option>}{choices.map((x) => <option key={x.id} value={x.id}>{x.id === "none" ? u("costChoiceNone") : x.id === "labour" ? `${u("costLabour")} · ${x.label} = ${x.amount.toFixed(2)}` : `${x.label} = ${x.amount.toFixed(2)}`}</option>)}</select> : l.source === "SYSTEM" ? u("costSrcSystem") : l.source === "NO_ISSUE" ? u("costSrcNoIssue") : l.source === "QUOTE" ? u("costSrcKeep") : l.choice === "none" ? u("costChoiceNone") : l.source}</td></tr>)}
          </Table>
          {!costOk && costLines.some((l) => l.ask && !l.est) && <p className="mt-1 text-xs text-navy/70">{u("costKeepHint")}</p>}
          {!costOk && cost.missing.length > 0 && <div className="mt-2"><Field label={u("costGapNote")} required><input name="note" required className={inputCls} /></Field></div>}
          {!costOk && <button className="mt-2 min-h-11 rounded-lg bg-navy px-4 text-sm font-semibold text-white">{u("costOkBtn")}</button>}
        </form>
        {/* 成本决算的入口 (朱总 2026-11-28): a cost that is not in the system yet is put in from here, then chosen above */}
        {!costOk && !frozen && <div className="mt-3 rounded-lg border border-hair bg-[#F6F8FB] p-3 text-sm">
          <p className="font-semibold">{u("costAddTitle")}</p>
          <p className="mt-1 text-navy/75">{u("costAddHint")}</p>
          <p className="mt-2 flex flex-wrap gap-2"><Link href={`/finance/expenses/new?order=${order.no}`} className="inline-flex min-h-10 items-center whitespace-nowrap rounded-lg border border-navy/45 bg-white px-3 font-semibold">{u("costAddExpense")} →</Link><Link href="/finance/expenses" className="inline-flex min-h-10 items-center whitespace-nowrap rounded-lg border border-navy/45 bg-white px-3 font-semibold">{u("costApproveExpense")} →</Link></p>
        </div>}
      </Card></div>}
      {canIssue && taxInvoices.length > 0 && <Alert>{u("tiReissueNotice")}</Alert>}
      {canIssue && bill && !bare && <form id="f" action={billFirst} className="space-y-4">
        <label className="flex items-start gap-2 rounded-lg border border-[#E6A23C] bg-[#FFF4E5] p-3 text-sm text-[#7A4A00]"><input type="checkbox" name="checked" required className="mt-1" /><span>{u("invoiceDraftCheck", { total: sum.total.toFixed(2), customer: order.customer.name })}</span></label>
        <Card title={u("invoiceIv")}>
          <Grid>
            <Field label={u("buyer")}><Value>{order.customer.nameLocal ?? order.customer.name}</Value></Field>
            <Field label={u("issueDate")}><input name="issuedAt" type="date" defaultValue={today} className={inputCls} /></Field>
            <Field label={u("dueDate")}><Value>{due} ({t("termDays")} {order.customer.paymentTermDays})</Value></Field>
            <Field label={u("receivable")}><Value>{order.currency} {sum.total.toFixed(2)}</Value></Field>
          </Grid>
          <Table head={["#", u("descEn"), t("qty"), t("price"), t("amount")]}>
            {shown.map((l) => <tr key={l.id}><td>{l.lineNo}</td><td>{l.description}</td><td>{l.qty}</td><td className="text-right">{l.unitPrice.toFixed(2)}</td><td className="text-right">{l.amount.toFixed(2)}</td></tr>)}
          </Table>
          <p className="text-right text-[13px]">{t("subtotal")} {sum.subtotal.toFixed(2)} · {t("vat")} {sum.vatAmount.toFixed(2)} · <b>{t("total")} {sum.total.toFixed(2)}</b></p>
          <p className="text-xs text-navy/70">{u("billFirstNote")}</p>
        </Card>
      </form>}
      {canIssue && !(bill && !bare) && <form id="f" action={save} className="space-y-4">
        <label className="flex items-start gap-2 rounded-lg border border-[#E6A23C] bg-[#FFF4E5] p-3 text-sm text-[#7A4A00]"><input type="checkbox" name="checked" required className="mt-1" /><span>{u("invoiceDraftCheck", { total: sum.total.toFixed(2), customer: order.customer.name })}</span></label>
        <Card title={u("taxInvoiceTi")}>
          <Grid>
            <Field label={u("buyer")}><Value>{order.customer.nameLocal ?? order.customer.name} · {t("taxId")} {order.customer.taxId ?? "—"} · {t("branch")} {order.customer.branchCode ?? "—"}</Value></Field>
            <Field label={u("issueDate")}><input name="issuedAt" type="date" defaultValue={today} className={inputCls} /></Field>
            <Field label={t("currency")}><Value>{order.currency}</Value></Field>
            <Field label={u("buyerBranch")} required><div className="flex gap-2" data-buyer-branch><div className="min-w-0 flex-1"><select name="branchKind" required defaultValue={!order.customer.branchCode ? "" : /^0+$/.test(order.customer.branchCode) ? "HEAD" : "BRANCH"} className={inputCls}><option value="" disabled>{u("chooseOne")}</option><option value="HEAD">{u("branchHead")}</option><option value="BRANCH">{u("branchOther")}</option><option value="NONE">{u("branchNone")}</option></select></div><div className="w-28 shrink-0"><input name="branchNo" inputMode="numeric" maxLength={5} placeholder="00001" defaultValue={order.customer.branchCode && !/^0+$/.test(order.customer.branchCode) ? order.customer.branchCode : ""} className={`${inputCls} font-mono`} /></div></div><span className="mt-1 block text-xs text-navy/60">{u("buyerBranchHint")}</span></Field>
          </Grid>
          <Table head={["#", u("descThRequired"), u("descEn"), t("qty"), t("price"), t("amount")]}>
            {shown.map((l, i) => <tr key={l.id}><td>{l.lineNo}</td><td><input name={`th${i}`} required defaultValue={l.descriptionLocal ?? ""} className={inputCls} /></td><td>{l.description}</td><td>{l.qty}</td><td className="text-right">{l.unitPrice.toFixed(2)}</td><td className="text-right">{l.amount.toFixed(2)}</td></tr>)}
          </Table>
          <p className="text-right text-[13px]">{t("subtotal")} {sum.subtotal.toFixed(2)} · {t("vat")} {sum.vatAmount.toFixed(2)} · <b>{t("total")} {sum.total.toFixed(2)}</b>{fx ? ` · CNY ${(sum.total * Number(fx.rateToCny)).toFixed(2)} @${Number(fx.rateToCny).toFixed(4)} （${fxMark(u, fx.source, fx.rateDate, fxFields(fx).fxBy)}）` : ""}</p>
        </Card>
        {!bare && <Card title={u("invoiceIv")}>
          <Grid>
            <Field label={u("dueDate")}><Value>{due} ({t("termDays")} {order.customer.paymentTermDays})</Value></Field>
            <Field label={u("receivable")}><Value>{order.currency} {sum.total.toFixed(2)}</Value></Field>
            <Field label={u("monthlyCustomer")}><Value>{order.customer.monthlyStatement ? u("yesIntoBl") : u("no")}</Value></Field>
          </Grid>
        </Card>}
      </form>}
    </StepPage>
  );
}
