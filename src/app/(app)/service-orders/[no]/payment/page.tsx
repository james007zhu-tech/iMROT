import { can, hasRole } from "@/lib/caps";
import { payAccounts } from "@/server/pay";
import { assertOrderAccess } from "@/server/scope";
import { localIso } from "@/lib/dates";
import { getTranslations } from "next-intl/server";
import { decideReceiptVoid, requestReceiptVoid, withdrawVoidRequest } from "@/server/to";
import { confirmReceipt, decideReceipt, decideReceiptRate, receivableOpen, requestReceipt, withdrawReceipt, type RcFx } from "@/server/collect";
import { bocFor, FX_MD_THRESHOLD } from "@/server/fx";
import { FxInput } from "@/components/FxInput";
import { liveNumbers } from "@/lib/numbering";
import { currentEmployee } from "@/server/auth";
import { guarded } from "@/lib/action-result";
import { businessClosureOn } from "@/lib/closure";
import { prisma } from "@/lib/db";
import { Alert, Card, Field, Grid, Table, Tag, btnGhost, inputCls } from "@/components/ui";
import { advanceOpen } from "@/server/export";
import { StepPage, atts, dayNow, loadOrder, num, str } from "../_shell";
import { billsBeforeTax } from "@/lib/modes";

export const dynamic = "force-dynamic";

/** 回款登记 — wireframe 9 (bottom half). WHT reduces what is received, never the invoice. Partial payments allowed. */
export default async function Payment({ params, searchParams }: { params: Promise<{ no: string }>; searchParams: Promise<{ ok?: string; error?: string }> }) {
  const [{ no }, { ok, error }] = await Promise.all([params, searchParams]);
  const order = await loadOrder(no);
  const [t, u] = await Promise.all([getTranslations("common"), getTranslations("ui")]);
  const accounts = await payAccounts(order.entityId); // where the money arrived — the cash and bank journal reads it
  const today = localIso(new Date())!.slice(0, 10);
  const outstanding = (i: (typeof order.invoices)[number]) => Number(i.amountDue) - Number(i.paidAmount ?? 0) - Number(i.whtAmount ?? 0);
  const acct = new Map(accounts.map((a) => [a.id, a.label]));
  // 请款和税票分开 (朱总 2026-11-29: IVTH → TITH → 回款底单 → RCTH): an IVTH still without its tax invoice is not collected yet
  const waitsTax = billsBeforeTax(order.mode) ? order.invoices.filter((i) => !i.cancelledAt && !i.taxInvoiceId && outstanding(i) > 0.004) : [];
  const unpaid = order.invoices.filter((i) => !i.cancelledAt && outstanding(i) > 0.004 && !waitsTax.includes(i));
  const receipts = await prisma.receipt.findMany({ where: { invoiceId: { in: order.invoices.map((i) => i.id) } }, orderBy: { receivedAt: "asc" }, include: { invoice: { select: { no: true } } } });
  // 收款三步、两人 (朱总 2026-11-18): ask → the MD approves → confirm with the bank slip
  const requests = await prisma.receiptRequest.findMany({ where: { invoiceId: { in: order.invoices.map((i) => i.id) } }, orderBy: { requestedAt: "asc" }, include: { invoice: { select: { no: true, currency: true } } } });
  // 国际贸易 (朱总 2026-11-30): the advance is received on the PFTH first — the page says how much it is and what is still to come
  const adv = order.mode === "INTERNATIONAL_TRADE" ? await advanceOpen(order.id) : null;
  const back = `/service-orders/${no}/payment`;
  async function ask(f: FormData) {
    "use server";
    await guarded(async () => {
      const me = await currentEmployee(); await assertOrderAccess(me, no);
      await requestReceipt({ invoiceNo: String(f.get("invoiceNo")), actorCode: me.code, account: String(f.get("account") ?? ""), receivedOn: dayNow(String(f.get("paidAt")))!, cashAmount: num(f, "paidAmount") ?? 0, whtAmount: num(f, "whtAmount") ?? 0, whtCertRef: str(f, "whtCertRef"), fxRate: num(f, "fxRate"), fxReason: str(f, "fxReason") });
      return "rcAsked";
    }, back);
  }
  async function decide(f: FormData) {
    "use server";
    await guarded(async () => { const me = await currentEmployee(); await assertOrderAccess(me, no); const yes = f.get("decision") === "yes"; await decideReceipt({ id: String(f.get("id")), actorCode: me.code, approve: yes, note: str(f, "note") }); return yes ? "rcApproved" : "rcRefused"; }, back);
  }
  async function confirm(f: FormData) {
    "use server";
    await guarded(async () => {
      const me = await currentEmployee(); await assertOrderAccess(me, no);
      const done = await confirmReceipt({ id: String(f.get("id")), actorCode: me.code, bankRef: String(f.get("bankRef") ?? ""), slip: atts(f) ?? [] });
      return { ok: done.receiptNo, to: back };
    }, back);
  }
  async function decideRate(f: FormData) {
    "use server";
    await guarded(async () => { const me = await currentEmployee(); await assertOrderAccess(me, no); const yes = f.get("decision") === "yes"; await decideReceiptRate({ id: String(f.get("id")), actorCode: me.code, approve: yes, note: str(f, "note") }); return yes ? "fxDocApproved" : "fxDocRefused"; }, back);
  }
  async function withdraw(f: FormData) {
    "use server";
    await guarded(async () => { const me = await currentEmployee(); await assertOrderAccess(me, no); await withdrawReceipt({ id: String(f.get("id")), actorCode: me.code }); return "rcWithdrawn"; }, back);
  }
  const me = await currentEmployee(); await assertOrderAccess(me, no);
  const fin = hasRole(me, "FINANCE", "SALES"), md = hasRole(me, "MD"); // who asks for and confirms a receipt: finance, and Sales who own L2C (2026-12-15)
  const rcBoc = order.currency !== "CNY" ? await bocFor(order.currency) : null;
  const live = requests.filter((q) => q.status === "REQUESTED" || q.status === "APPROVED"), toConfirm = requests.filter((q) => q.status === "APPROVED");
  async function askVoid(f: FormData) {
    "use server";
    await guarded(async () => { const me = await currentEmployee(); await assertOrderAccess(me, no); await requestReceiptVoid({ receiptNo: String(f.get("rc")), actorCode: me.code, reason: String(f.get("reason") ?? "") }); return "voidRequested"; }, `/service-orders/${no}/payment`);
  }
  async function decideVoid(f: FormData) {
    "use server";
    await guarded(async () => { const me = await currentEmployee(); await assertOrderAccess(me, no); await decideReceiptVoid({ receiptNo: String(f.get("rc")), actorCode: me.code, decision: f.get("decision") as "APPROVED", note: str(f, "note") }); return f.get("decision") === "APPROVED" ? "voidApproved" : "voidRejected"; }, `/service-orders/${no}/payment`);
  }
  async function withdrawVoid(f: FormData) {
    "use server";
    await guarded(async () => { const me = await currentEmployee(); await assertOrderAccess(me, no); await withdrawVoidRequest({ no: String(f.get("docNo")), actorCode: me.code }); return "voidWithdrawn"; }, `/service-orders/${no}/payment`);
  }
  return (
    <StepPage order={order} title={u(adv ? (adv.open > 0.004 ? "step_advance" : "step_balance") : "step_payment")} ok={ok === "rcAsked" ? u("rcAsked") : ok === "rcApproved" ? u("rcApproved") : ok === "rcRefused" ? u("rcRefused") : ok === "rcWithdrawn" ? u("rcWithdrawn") : ok === "voidWithdrawn" ? u("voidWithdrawn") : ok === "voidRequested" ? u("tiVoidRequested") : ok === "voidApproved" ? u("tiVoided") : ok === "voidRejected" ? u("tiVoidRejected") : ok} error={error} kind={businessClosureOn() && fin && toConfirm.length ? "payment" : undefined} uploadTitle={u("upPaymentTitle")} uploadHint={u("upPaymentHint")} saveLabel={businessClosureOn() && fin && toConfirm.length ? u("rcConfirmBtn") : ""} notice={businessClosureOn() ? undefined : u("closureOffNotice")}>
      {adv && adv.due > 0 && <div className={`rounded-lg border px-4 py-2 text-sm ${adv.open > 0.004 ? "border-alert bg-alert/10 text-alert-ink" : "border-navy/20 bg-white text-navy"}`}>{u(adv.open > 0.004 ? "advanceDueNote" : "advanceInNote", { no: adv.pfNo ?? "PFTH", due: `${adv.currency} ${adv.due.toLocaleString("en-US", { minimumFractionDigits: 2 })}`, got: adv.received.toLocaleString("en-US", { minimumFractionDigits: 2 }), open: adv.open.toLocaleString("en-US", { minimumFractionDigits: 2 }) })}</div>}
      {businessClosureOn() && !liveNumbers() && <Alert>{u("testSeriesNotice")}</Alert>}
      <Card title={adv ? `${u("pfTitle")} PFTH` : u("invoiceIv")}>
        <Table head={[adv ? "PFTH" : "IVTH", u("dueDate"), u("receivable"), t("paid"), t("wht"), u("outstanding"), "PDF"]}>
          {order.invoices.map((i) => <tr key={i.id}><td className="font-mono">{i.no}</td><td>{localIso(i.dueAt)?.slice(0, 10) ?? ""}</td><td>{i.currency} {Number(i.amountDue).toFixed(2)}</td><td>{Number(i.paidAmount ?? 0).toFixed(2)}</td><td>{Number(i.whtAmount ?? 0).toFixed(2)}</td><td className={outstanding(i) > 0.004 ? "font-semibold text-alert-ink" : ""}>{outstanding(i).toFixed(2)}</td><td className="space-x-2 text-xs"><a className="text-blue hover:underline" href={`/api/documents/${i.no}/render?format=pdf`}>{adv ? "PFTH" : "IVTH"}</a>{i.taxInvoice && <a className="text-blue hover:underline" href={`/api/documents/${i.taxInvoice.no}/render?format=pdf`}>TITH</a>}</td></tr>)}
        </Table>
      </Card>
      {receipts.length > 0 && <Card title={u("receiptsRc")}>
        <Table head={["RCTH", "IVTH", u("paidOn"), t("cashReceived"), t("whtWithheld"), u("settled"), t("bankRef"), "PDF", t("status")]}>
          {receipts.map((r) => <tr key={r.id} className={r.voidedAt ? "text-navy/50 line-through" : ""}><td className="font-mono">{r.no}</td><td className="font-mono">{r.invoice.no}</td><td>{localIso(r.receivedAt)!.slice(0, 10)}</td><td>{r.currency} {Number(r.cashAmount).toFixed(2)}</td><td>{Number(r.whtAmount).toFixed(2)}</td><td>{Number(r.settledAmount).toFixed(2)}</td><td>{r.bankRef ?? ""}</td><td className="text-xs"><a className="text-blue hover:underline" href={`/api/documents/${r.no}/render?format=pdf`}>RCTH</a></td>
            <td className="space-y-1 text-xs no-underline">
              {r.voidedAt ? <Tag hot>{u("tiVoided")}</Tag> : r.voidStatus === "REQUESTED" ? <Tag hot>{u("tiVoidRequested")}</Tag> : null}
              {r.voidRequestReason ? <span className="block">{r.voidRequestReason}</span> : null}
              {!r.voidedAt && r.voidStatus !== "REQUESTED" && can.bill(me) && <details><summary className={`${btnGhost} inline-flex cursor-pointer items-center whitespace-nowrap`}>{u("voidBtn")}</summary>
                <form action={askVoid} className="mt-1 flex flex-wrap gap-1"><input type="hidden" name="rc" value={r.no} /><input name="reason" required placeholder={u("voidReason")} className={`${inputCls} w-44`} /><button className={`${btnGhost} whitespace-nowrap`}>{u("requestVoid")}</button></form></details>}
              {r.voidStatus === "REQUESTED" && !r.voidedAt && (hasRole(me, "MD")
                ? <form action={decideVoid} className="flex flex-wrap gap-1"><input type="hidden" name="rc" value={r.no} /><input name="note" placeholder={t("note")} className={`${inputCls} w-36`} /><button name="decision" value="APPROVED" className="min-h-10 whitespace-nowrap rounded-lg border border-alert px-3 text-sm font-semibold text-alert-ink">{u("approveVoid")}</button><button name="decision" value="REJECTED" className={`${btnGhost} whitespace-nowrap`}>{u("rejectVoid")}</button></form>
                : <span className="text-navy/60">{u("awaitingMd")}</span>)}
              {r.voidStatus === "REQUESTED" && !r.voidedAt && (r.voidRequestedById === me.id || can.bill(me)) && <form action={withdrawVoid}><input type="hidden" name="docNo" value={r.no} /><button className="text-xs text-blue underline">{u("voidWithdraw")}</button></form>}
            </td></tr>)}
        </Table>
      </Card>}
      <p className="rounded-lg bg-tint px-3 py-2 text-sm text-navy">{u("rcRule3")}</p>
      {requests.length > 0 && <Card title={u("rcRequests")} accent={live.length > 0}>
        <Table head={["IVTH", u("paidOn"), u("payAccount"), t("cashReceived"), t("whtWithheld"), t("status"), ""]}>
          {requests.map((q) => <tr key={q.id} className={q.status === "REJECTED" || q.status === "WITHDRAWN" ? "text-navy/50" : ""}>
            <td className="font-mono">{q.invoice.no}</td><td className="whitespace-nowrap">{localIso(q.receivedOn)!.slice(0, 10)}</td><td>{acct.get(q.account) ?? q.account}</td>
            <td className="whitespace-nowrap tabular-nums">{q.invoice.currency} {Number(q.cashAmount).toFixed(2)}</td><td className="tabular-nums">{Number(q.whtAmount) ? Number(q.whtAmount).toFixed(2) : ""}</td>
            <td><Tag hot={q.status === "REQUESTED" || q.status === "APPROVED" || q.status === "REJECTED"}>{u(`rcState_${q.status}`)}</Tag><span className="block text-xs text-navy/60">{q.requestedBy}{q.decidedBy ? ` → ${q.decidedBy}` : ""}{q.decisionNote ? ` · ${q.decisionNote}` : ""}{q.receiptNo ? ` · ${q.receiptNo}` : ""}</span></td>
            <td className="space-y-1 text-xs">
              {(() => { const x = q.fx as RcFx | null; if (!x?.manual) return null; return <span className={`block rounded-md border px-2 py-1 ${x.pending ? "border-[#C0392B] bg-[#FDECEC] text-[#7A1F14]" : "border-[#E6A23C] bg-[#FFF4E5] text-[#7A4A00]"}`}>{u(x.pending ? "fxRcPending" : "fxRcManual", { rate: x.rate, boc: x.boc ?? "—", diff: x.diffPct.toFixed(2), by: x.by ?? "", reason: x.reason ?? "" })}
                {x.pending && q.status === "REQUESTED" && md && <form action={decideRate} className="mt-1 flex flex-wrap gap-1"><input type="hidden" name="id" value={q.id} /><button name="decision" value="yes" className="min-h-9 whitespace-nowrap rounded-lg bg-navy px-3 text-sm font-semibold text-white">{u("fxApproveRate")}</button><input name="note" placeholder={u("poDecideNotePh")} className={`${inputCls} w-32`} /><button name="decision" value="no" className={`${btnGhost} whitespace-nowrap`}>{u("poRefuse")}</button></form>}</span>; })()}
              {q.status === "REQUESTED" && (q.fx as RcFx | null)?.pending ? null : q.status === "REQUESTED" && (md ? <form action={decide} className="flex flex-wrap gap-1"><input type="hidden" name="id" value={q.id} /><button name="decision" value="yes" className="min-h-9 whitespace-nowrap rounded-lg bg-blue px-3 text-sm font-semibold text-white">{u("poApprove")}</button><input name="note" placeholder={u("poDecideNotePh")} className={`${inputCls} w-32`} /><button name="decision" value="no" className={`${btnGhost} whitespace-nowrap`}>{u("poRefuse")}</button></form> : <span className="text-navy/60">{u("awaitingMd")}</span>)}
              {q.status === "APPROVED" && <span className="block font-semibold text-navy">{fin ? u("rcConfirmHint") : u("rcWaitsFinance")}</span>}
              {(q.status === "REQUESTED" || q.status === "APPROVED") && (fin || md) && <form action={withdraw}><input type="hidden" name="id" value={q.id} /><button className="text-blue underline">{u("otWithdraw")}</button></form>}
            </td></tr>)}
        </Table>
      </Card>}
      {fin && toConfirm.length > 0 && <form id="f" action={confirm}>
        <Card title={u("rcConfirmTitle")} accent>
          <p className="mb-2 text-sm">{u("rcConfirmSay")}</p>
          <Grid>
            <Field label={u("rcWhich")} required><select name="id" className={inputCls}>{toConfirm.map((q) => <option key={q.id} value={q.id}>{q.invoice.no} · {q.invoice.currency} {Number(q.cashAmount).toFixed(2)} · {acct.get(q.account) ?? q.account}</option>)}</select></Field>
            <Field label={t("bankRef")} required><input name="bankRef" required className={inputCls} /></Field>
          </Grid>
        </Card>
      </form>}
      {waitsTax.length > 0 && <Alert>{u("rcNeedsTi", { list: waitsTax.map((i) => i.no).join("、") })} <a href={`/service-orders/${no}/invoice`} className="font-semibold underline">{u("step_taxAfterBill")} →</a></Alert>}
      {unpaid.length === 0 && live.length === 0 && waitsTax.length === 0 && <p className="rounded-lg border border-navy/20 bg-white px-3 py-2 text-sm">{u("nothingToCollect")}</p>}
      {unpaid.length > 0 && fin && <form id="start" action={ask}>
        <Card title={u("rcStart")}>
          <Grid>
            <Field label={adv ? "PFTH" : "IVTH"} required><select name="invoiceNo" className={inputCls}>{unpaid.map((i) => <option key={i.id} value={i.no}>{i.no} · {u("outstanding")} {receivableOpen(i, requests.filter((q) => q.invoiceId === i.id)).toFixed(2)}</option>)}</select></Field>
            <Field label={u("paidOn")} required><input name="paidAt" type="date" required defaultValue={today} className={inputCls} /></Field>
            <Field label={u("rcAccount")} required><select name="account" required defaultValue="" className={inputCls}><option value="" disabled>—</option>{accounts.map((a) => <option key={a.id} value={a.id}>{a.label}</option>)}</select></Field>
            <Field label={t("cashReceived")} required><input name="paidAmount" type="number" step="0.01" required defaultValue={adv && adv.open > 0.004 ? adv.open.toFixed(2) : undefined} className={inputCls} /></Field>
            <Field label={t("whtWithheld")}><input name="whtAmount" type="number" step="0.01" className={inputCls} /></Field>
            <Field label={t("whtCert")}><input name="whtCertRef" className={inputCls} /></Field>
          </Grid>
          <p className="text-xs text-navy/70">{u("whtNote")}</p>
          {order.currency !== "CNY" && <div className="mt-2"><FxInput collapsed name="fxRate" reasonName="fxReason" boc={rcBoc} threshold={FX_MD_THRESHOLD} cls={inputCls} labels={{ rate: u("fxRateIn"), reason: u("fxWhy"), boc: u("fxBocName"), diff: u("fxDiff"), needsMd: u("fxNeedsMd"), edit: u("fxEditRate"), noBoc: u("fxNoBoc") }} reasons={(["bank", "contract", "other"] as const).map((k) => ({ value: u(`fxWhy_${k}`), label: u(`fxWhy_${k}`) }))} /></div>}
          <button className="mt-2 min-h-11 rounded-lg bg-navy px-4 text-sm font-semibold text-white">{u("rcStartBtn")}</button>
        </Card>
      </form>}
      {unpaid.length > 0 && !fin && <p className="rounded-lg border border-navy/20 bg-white px-3 py-2 text-sm">{u("rcFinanceStarts")}</p>}
    </StepPage>
  );
}
