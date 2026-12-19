import Link from "next/link";
import { ReportFiles } from "@/components/ReportFiles";
import { notFound, redirect } from "next/navigation";
import { getLocale, getTranslations } from "next-intl/server";
import { currentPartner } from "@/server/auth";
import { ackHandover, partnerInquiry, submitPartnerQuote } from "@/server/partner-portal";
import { partnerProgress } from "@/server/partner-flow";
import { saveUpload } from "@/lib/uploads";
import { PendingButton } from "@/components/PendingButton";
import { errorCode } from "@/lib/errors";

export const dynamic = "force-dynamic";

/** One inquiry, from the partner's chair: the machines, the hand-over to confirm, the partner's own quote. No customer anywhere. */
export default async function PartnerInquiryPage({ params, searchParams }: { params: Promise<{ no: string }>; searchParams: Promise<{ e?: string; d?: string; ok?: string }> }) {
  const [{ no }, { e, d, ok }] = await Promise.all([params, searchParams]);
  const me = await currentPartner();
  const q = await partnerInquiry(me, no);
  if (!q) notFound();
  const [u, locale] = await Promise.all([getTranslations("ui"), getLocale()]);
  const fmt = (x: Date | string) => new Intl.DateTimeFormat(locale, { dateStyle: "medium", timeStyle: "short" }).format(new Date(x));
  const money = (n: number) => n.toLocaleString("en-US", { minimumFractionDigits: 2 });
  const open = q.state !== "ACCEPTED" && q.state !== "ORDERED";
  async function ack() { "use server"; const me = await currentPartner(); await ackHandover(me, no).catch(() => null); redirect(`/partner/inquiries/${no}`); }
  async function send(form: FormData) {
    "use server";
    const me = await currentPartner();
    const n = Number(form.get("n") ?? 0), num = (k: string) => { const v = String(form.get(k) ?? "").replace(/,/g, "").trim(); return v === "" ? undefined : Number(v); };
    try {
      await submitPartnerQuote(me, no, { lines: Array.from({ length: n }, (_, i) => ({ lineNo: Number(form.get(`line${i}`)), price: num(`price${i}`), cannot: form.get(`cannot${i}`) === "on" })), leadTimeDays: num("days"), warrantyDays: num("warranty"), findings: String(form.get("findings") ?? ""), quoteNo: String(form.get("quoteNo") ?? "") });
    } catch (err) { const c = errorCode(err); redirect(`/partner/inquiries/${no}?e=${encodeURIComponent(c.split(":")[0])}&d=${encodeURIComponent(c.split(":").slice(1).join(":").slice(0, 40))}`); }
    redirect(`/partner/inquiries/${no}?ok=1`);
  }
  async function progress(form: FormData) {
    "use server";
    const me = await currentPartner();
    try {
      const files: { name: string; url: string }[] = [];
      for (const x of form.getAll("files")) if (x instanceof File && x.size > 0) files.push({ ...(await saveUpload(x, "pt")), name: x.name });
      await partnerProgress(me, no, { assetCode: String(form.get("assetCode") ?? ""), stage: String(form.get("stage") ?? ""), note: String(form.get("note") ?? ""), link: String(form.get("link") ?? ""), files });
    } catch (err) { const c = errorCode(err); redirect(`/partner/inquiries/${no}?e=${encodeURIComponent(c.split(":")[0])}#work`); }
    redirect(`/partner/inquiries/${no}?ok=2#work`);
  }
  const STAGES = ["ARRIVED", "DISASSEMBLED", "REPAIRING", "TESTING", "COMPLETED"] as const;
  const box = "mt-1 w-full rounded border px-3 py-2.5 text-base font-normal", lab = "block text-sm font-semibold";
  const priceOf = (lineNo: number) => q.quote?.lines.find((l) => l.lineNo === lineNo)?.unitPrice;
  return (
    <div className="space-y-3">
      <div className="flex items-center gap-2"><Link href="/partner" className="inline-flex min-h-11 items-center rounded-lg border border-navy/45 bg-white px-3">←</Link><h1 className="text-lg font-bold">{u("ptInquiry")} <span className="font-mono">{q.no}</span></h1></div>
      <div className="text-sm text-navy/70">{fmt(q.createdAt)}{q.neededBy ? ` · ${u("ptNeededBy", { date: fmt(q.neededBy).split(",")[0] })}` : ""}</div>
      {ok && <p className="rounded-lg border border-[#BFE3CB] bg-[#F1FAF4] p-3 text-sm font-semibold text-[#1F8A4C]">{u("ptQuoteSent")}</p>}
      {q.note && <p className="whitespace-pre-line rounded-lg border bg-white p-3 text-sm">{q.note}</p>}

      <section className="rounded-lg border bg-white p-3">
        <h2 className="font-semibold">{u("ptMachinesTitle", { n: q.lines.length })}</h2>
        <ul className="mt-2 divide-y divide-hair">{q.lines.map((l) => { const it = q.handover?.items.find((i) => i.assetCode === l.assetCode); return (
          <li key={l.lineNo} className="py-2 text-sm"><div className="flex gap-2"><span className="font-semibold">{l.lineNo}.</span><span className="min-w-0 break-words">{l.description}</span></div>
            {l.assetCode && <div className="ml-5 text-xs text-navy/65">{u("ptOurLabel")} <span className="font-mono">{l.assetCode}</span>{it?.accessories?.length ? ` · ${it.accessories.map((a) => `${a.item} × ${a.qty}`).join(", ")}` : ""}{it?.condition ? ` · ${it.condition}` : ""}</div>}
            {l.assetCode && q.photos[l.assetCode]?.length ? <div className="ml-5 mt-2"><ReportFiles bare files={q.photos[l.assetCode]} title={u("ptMachinePhotos")} via="/api/partner/files" /></div> : null}
          </li>); })}</ul>
      </section>

      <section className={`rounded-lg border p-3 ${q.handover && !q.handover.ack ? "border-[#E8A34A] bg-[#FFFAF2]" : "bg-white"}`}>
        <h2 className="font-semibold">{u("ptHandover")}</h2>
        {q.handover ? (
          <>
            <p className="mt-1 text-sm">{u("handoverLine", { by: q.handover.deliveredBy, to: q.handover.receivedBy, at: fmt(q.handover.at), place: q.handover.place })}</p>
            {q.handover.ack ? <p className="mt-1 text-sm font-semibold text-[#1F8A4C]">✓ {u("ptAcked", { name: q.handover.ack.name, at: fmt(q.handover.ack.at) })}</p>
              : <form action={ack} className="mt-2"><p className="mb-2 text-sm">{u("ptAckAsk", { n: q.handover.items.length })}</p><PendingButton className="rounded-lg bg-navy px-4 py-2.5 font-semibold text-white" pending="…">{u("ptAckGo")}</PendingButton></form>}
          </>
        ) : open ? <form action={ack} className="mt-2"><p className="mb-2 text-sm">{u("ptAckAsk", { n: q.lines.length })}</p><PendingButton className="rounded-lg bg-navy px-4 py-2.5 font-semibold text-white" pending="…">{u("ptAckGo")}</PendingButton></form>
          : <p className="mt-1 text-sm text-navy/70">{u("ptNoHandover")}</p>}
      </section>

      <section className="rounded-lg border bg-white p-3">
        <h2 className="font-semibold">{u("ptQuote")}</h2>
        {q.quote && <p className="mt-1 text-sm text-navy/80">{u(q.quote.selected ? "ptQuoteAccepted" : q.quote.byPortal ? "ptQuoteYours" : "ptQuoteByDcit", { at: fmt(q.quote.at) })} · <b>{q.quote.currency} {money(q.quote.subtotal)}</b>{q.quote.leadTimeDays ? ` · ${u("ptDaysN", { n: q.quote.leadTimeDays })}` : ""}</p>}
        {q.orders.length > 0 && <p className="mt-1 text-sm">{u("ptOrdered")} <span className="font-mono font-semibold">{q.orders.map((o) => o.no).join(", ")}</span></p>}
        {open ? (
          <form action={send} autoComplete="off" className="mt-3 space-y-3">
            <input type="hidden" name="n" value={q.lines.length} />
            {q.lines.map((l, i) => (
              <div key={l.lineNo} className="rounded-lg bg-[#F4F7FB] p-2.5">
                <input type="hidden" name={`line${i}`} value={l.lineNo} />
                <div className="text-sm font-semibold">{l.lineNo}. <span className="font-normal">{l.description.slice(0, 90)}</span></div>
                <div className="mt-1.5 flex flex-wrap items-center gap-3"><label className="flex min-w-0 flex-1 items-center gap-2 text-sm">{u("ptPrice", { cur: q.quote?.currency ?? me.supplier.currency ?? "THB" })}<input name={`price${i}`} inputMode="decimal" defaultValue={priceOf(l.lineNo) ?? ""} className="w-full min-w-24 rounded border px-3 py-2 text-right text-base" /></label><label className="flex items-center gap-1.5 whitespace-nowrap text-sm"><input type="checkbox" name={`cannot${i}`} defaultChecked={!!q.quote && priceOf(l.lineNo) == null} /> {u("ptCannot")}</label></div>
              </div>
            ))}
            <div className="grid grid-cols-2 gap-3"><label className={lab}>{u("ptDays")} *<input name="days" inputMode="numeric" required defaultValue={q.quote?.leadTimeDays ?? ""} className={box} /></label><label className={lab}>{u("ptWarranty")}<input name="warranty" inputMode="numeric" defaultValue={q.quote?.warrantyDays ?? ""} className={box} /></label></div>
            <label className={lab}>{u("ptFindings")}<textarea name="findings" rows={3} defaultValue={q.quote?.byPortal ? q.quote.solution?.split("\nCannot repair:")[0] ?? "" : ""} placeholder={u("ptFindingsHint")} className={box} /></label>
            <label className={lab}>{u("ptQuoteNo")}<input name="quoteNo" className={box} /></label>
            {e && <p className="text-sm text-alert-ink">{u.has(`err_${e}`) ? u(`err_${e}`, { detail: d ?? "" }) : e}</p>}
            <PendingButton className="w-full rounded-lg bg-blue py-3.5 text-lg font-bold text-white" pending={u("reqSending")}>{u(q.quote?.byPortal ? "ptQuoteAgain" : "ptQuoteGo")}</PendingButton>
            <p className="text-xs text-navy/65">{u("ptQuoteNote")}</p>
          </form>
        ) : <p className="mt-2 text-sm text-navy/70">{u("ptQuoteClosed")}</p>}
      </section>
      {q.orders.filter((o) => o.sent).map((o) => (
        <section key={o.no} id="work" className="rounded-lg border border-blue/50 bg-white p-3">
          <h2 className="font-semibold">{u("ptWorkTitle")} <span className="font-mono">{o.no}</span></h2>
          <p className="mt-1 text-sm">{u("ptWorkSay")}{o.expectedAt ? ` · ${u("ptNeededBy", { date: fmt(o.expectedAt).split(",")[0] })}` : ""}</p>
          {ok === "2" && <p className="mt-2 rounded-lg border border-[#BFE3CB] bg-[#F1FAF4] p-2 text-sm font-semibold text-[#1F8A4C]">{u("ptProgressSaved")}</p>}
          {e && e.startsWith("PARTNER_") && <p className="mt-2 text-sm text-alert-ink">{u.has(`err_${e}`) ? u(`err_${e}`, { detail: d ?? "" }) : e}</p>}
          <ul className="mt-2 space-y-3">{o.machines.map((m) => (
            <li key={m.assetCode} className="rounded-lg bg-[#F4F7FB] p-2.5 text-sm">
              <div className="font-semibold"><span className="font-mono">{m.assetCode}</span> · S/N {m.serial} {m.back ? <span className="ml-1 text-[#1F8A4C]">✓ {u("ptCollected")}</span> : m.done ? <span className="ml-1 text-[#1F8A4C]">✓ {u("ptDone")}</span> : null}</div>
              {m.steps.length > 0 && <ol className="mt-1 space-y-1 text-[13px] text-navy/80">{m.steps.map((x, i) => <li key={i}>{fmt(x.at)} · <b>{u(`stage_${x.stage}`)}</b>{x.note ? ` · ${x.note}` : ""}{x.files.length ? <span className="ml-1"><ReportFiles bare files={x.files.filter((f) => f.url.startsWith("/api/uploads/"))} title="" via="/api/partner/files" />{x.files.filter((f) => !f.url.startsWith("/api/uploads/")).map((f) => <a key={f.url} href={f.url} className="ml-1 text-blue underline">{f.name}</a>)}</span> : null}</li>)}</ol>}
              {m.here && !m.done && <form action={progress} className="mt-2 space-y-2">
                <input type="hidden" name="assetCode" value={m.assetCode} />
                <div className="grid grid-cols-2 gap-2"><label className={lab}>{u("ptStage")}<select name="stage" defaultValue={STAGES[Math.min(m.steps.length, STAGES.length - 1)]} className={box}>{STAGES.map((k) => <option key={k} value={k}>{u(`stage_${k}`)}</option>)}</select></label>
                  <label className={lab}>{u("ptPhotos")}<input name="files" type="file" multiple accept="image/*,video/*,application/pdf" className={box} /></label></div>
                <label className={lab}>{u("ptProgressNote")}<input name="note" className={box} /></label>
                <label className={lab}>{u("ptVideoLink")}<input name="link" inputMode="url" placeholder="https://" className={box} /></label>
                <PendingButton className="w-full rounded-lg bg-navy py-3 font-bold text-white" pending={u("reqSending")}>{u("ptProgressGo")}</PendingButton>
                <p className="text-xs text-navy/65">{u("ptDoneNeeds")}</p>
              </form>}
            </li>))}</ul>
        </section>))}
    </div>
  );
}
