import Link from "next/link";
import { ReportFiles } from "@/components/ReportFiles";
import { notFound, redirect } from "next/navigation";
import { getLocale, getTranslations } from "next-intl/server";
import { currentPartner } from "@/server/auth";
import { ackHandover, partnerInquiry, submitPartnerQuote } from "@/server/partner-portal";
import { partnerProgress } from "@/server/partner-flow";
import { currentPriceList } from "@/server/price-list";
import { PartnerPriceForm } from "@/components/PartnerPriceForm";
import { REPAIR_CHOICES, hpOf, powerKw } from "@/lib/price-list";
import { saveUpload } from "@/lib/uploads";
import { captureTime } from "@/lib/capture-time";
import { needsWinding, readMeasures } from "@/lib/partner-accept";
import { BalanceFields, type BalanceLabels } from "@/components/BalanceFields";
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
    const txt = (k: string) => String(form.get(k) ?? "").trim();
    // 价目表报价: the machines by ticked items; the prices are worked out on the server from the list in force
    const items = form.get("byList") ? Array.from({ length: n }, (_, i) => ({ lineNo: Number(form.get(`line${i}`)), cannot: form.get(`cannot${i}`) === "on",
      spec: { powerKw: powerKw(txt(`kw${i}`)), hp: hpOf(txt(`kw${i}`)), rpm: num(`rpm${i}`) ?? null, frame: txt(`frame${i}`) || null, bearingDe: txt(`bde${i}`) || null, bearingNde: txt(`bnde${i}`) || null, special: form.get(`special${i}`) === "on" },
      ticks: REPAIR_CHOICES.filter((c) => form.get(`tick${i}_${c}`) === "on").map((c) => ({ choice: c, typed: num(`typed${i}_${c}`) })),
      others: Array.from({ length: Number(form.get(`no${i}`) ?? 0) }, (_, k) => ({ label: txt(`ol${i}_${k}`), price: num(`op${i}_${k}`) })) })) : undefined;
    try {
      await submitPartnerQuote(me, no, { items, freight: txt("freight") || undefined, lines: Array.from({ length: n }, (_, i) => ({ lineNo: Number(form.get(`line${i}`)), price: num(`price${i}`), cannot: form.get(`cannot${i}`) === "on" })), leadTimeDays: num("days"), warrantyDays: num("warranty"), findings: String(form.get("findings") ?? ""), quoteNo: String(form.get("quoteNo") ?? "") });
    } catch (err) { const c = errorCode(err); redirect(`/partner/inquiries/${no}?e=${encodeURIComponent(c.split(":")[0])}&d=${encodeURIComponent(c.split(":").slice(1).join(":").slice(0, 40))}`); }
    redirect(`/partner/inquiries/${no}?ok=1`);
  }
  async function progress(form: FormData) {
    "use server";
    const me = await currentPartner();
    try {
      // 拍摄时间以文件里读出来的为准 (朱总 2026-12-22): read from each photo / video itself before it is stored; where it was taken is not read
      const files: { name: string; url: string; takenAt: string | null }[] = [];
      for (const x of form.getAll("files")) if (x instanceof File && x.size > 0) { const takenAt = captureTime(Buffer.from(await x.arrayBuffer()), x.name)?.toISOString() ?? null; files.push({ ...(await saveUpload(x, "pt")), name: x.name, takenAt }); }
      await partnerProgress(me, no, { assetCode: String(form.get("assetCode") ?? ""), stage: "COMPLETED", note: String(form.get("note") ?? ""), link: String(form.get("link") ?? ""), files, measures: readMeasures((k) => { const v = form.get(k); return typeof v === "string" ? v : undefined; }) });
    } catch (err) { const c = errorCode(err); redirect(`/partner/inquiries/${no}?e=${encodeURIComponent(c.split(":")[0])}&d=${encodeURIComponent(c.split(":").slice(1).join(":").slice(0, 80))}#work`); }
    redirect(`/partner/inquiries/${no}?ok=2#work`);
  }
  async function start(form: FormData) {
    "use server";
    const me = await currentPartner();
    try { await partnerProgress(me, no, { assetCode: String(form.get("assetCode") ?? ""), stage: "REPAIRING" }); }
    catch (err) { const c = errorCode(err); redirect(`/partner/inquiries/${no}?e=${encodeURIComponent(c.split(":")[0])}&d=${encodeURIComponent(c.split(":").slice(1).join(":").slice(0, 80))}#work`); }
    redirect(`/partner/inquiries/${no}?ok=3#work`);
  }
  const box = "mt-1 w-full rounded border px-3 py-2.5 text-base font-normal", lab = "block text-sm font-semibold";
  const balLabels = Object.fromEntries((["done", "title", "grade", "mass", "rated", "speed", "planes", "one", "two", "plane1", "plane2", "initial", "residual", "angle", "permittedNeeds", "ok", "over"] as const).map((k) => [k, u(`bal_${k}`)]).concat([["permitted", u.raw("bal_permitted") as string]])) as BalanceLabels;
  const list = open ? await currentPriceList(me.supplierId) : null;
  const cur = q.quote?.currency ?? me.supplier.currency ?? "THB";
  const pt: Record<string, string> = Object.fromEntries(["cannot", "kw", "rpm", "frame", "bde", "bnde", "special", "noSpec", "notListed", "typeIt", "other", "freight", "freightNone", "freightShare", "total", "manualSay", "manualNote", "poles", "pick", "addItem", "otherItem", "done", "remove", "useOther", ...REPAIR_CHOICES.map((c) => `c_${c}`)].map((k) => [k, u(`pl_${k}`)]));
  const priceOf = (lineNo: number) => q.quote?.lines.find((l) => l.lineNo === lineNo)?.unitPrice;
  return (
    <div className="space-y-3">
      <div className="flex items-center gap-2"><Link href="/partner" className="inline-flex min-h-11 items-center rounded-lg border border-navy/45 bg-white px-3">←</Link><h1 className="text-lg font-bold">{u("ptInquiry")} <span className="font-mono">{q.no}</span></h1></div>
      <div className="text-sm text-navy/70">{fmt(q.createdAt)}{q.neededBy ? ` · ${u("ptNeededBy", { date: fmt(q.neededBy).split(",")[0] })}` : ""}</div>
      {ok && <p className="rounded-lg border border-[#BFE3CB] bg-[#F1FAF4] p-3 text-sm font-semibold text-[#1F8A4C]">{u("ptQuoteSent")}</p>}
      {q.note && <p className="whitespace-pre-line rounded-lg border bg-white p-3 text-sm">{q.note}</p>}

      {/* 网页版一页布局 (朱总 2026-12-24): the machines and the hand-over on the left, the quote on the right */}
      <div className="space-y-3 lg:grid lg:grid-cols-[2fr_3fr] lg:items-start lg:gap-4 lg:space-y-0"><div className="space-y-3">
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

      </div><div className="space-y-3">
      <section className="rounded-lg border bg-white p-3">
        <h2 className="font-semibold">{u("ptQuote")}</h2>
        {q.quote && <p className="mt-1 text-sm text-navy/80">{u(q.quote.selected ? "ptQuoteAccepted" : q.quote.confirmed ? "ptQuoteTaken" : q.quote.byPortal ? "ptQuoteYours" : "ptQuoteByDcit", { at: fmt(q.quote.at) })} · <b>{q.quote.currency} {money(q.quote.subtotal)}</b>{q.quote.leadTimeDays ? ` · ${u("ptDaysN", { n: q.quote.leadTimeDays })}` : ""}</p>}
        {q.quote?.manualPending && <p className="mt-1 text-sm text-[#B26A00]">{u("plWaitsConfirm")}</p>}
        {q.orders.length > 0 && <p className="mt-1 text-sm">{u("ptOrdered")} <span className="font-mono font-semibold">{q.orders.map((o) => o.no).join(", ")}</span></p>}
        {open ? (
          <form action={send} autoComplete="off" className="mt-3 space-y-3">
            {list ? <PartnerPriceForm lines={q.lines.map((l) => ({ lineNo: l.lineNo, description: l.description }))} list={list.items} saved={q.quote?.byPortal && q.quote.lines.some((l) => l.items) ? q.quote.lines : q.lines.filter((l) => l.assetCode && q.kw[l.assetCode]).map((l) => ({ lineNo: l.lineNo, spec: { powerKw: q.kw[l.assetCode!] } }))} freightSaved={q.quote?.freightName ?? undefined} cur={cur} t={pt} /> : <>
            <input type="hidden" name="n" value={q.lines.length} />
            {q.lines.map((l, i) => (
              <div key={l.lineNo} className="rounded-lg bg-[#F4F7FB] p-2.5">
                <input type="hidden" name={`line${i}`} value={l.lineNo} />
                <div className="text-sm font-semibold">{l.lineNo}. <span className="font-normal">{l.description.slice(0, 90)}</span></div>
                <div className="mt-1.5 flex flex-wrap items-center gap-3"><label className="flex min-w-0 flex-1 items-center gap-2 text-sm">{u("ptPrice", { cur: q.quote?.currency ?? me.supplier.currency ?? "THB" })}<input name={`price${i}`} inputMode="decimal" defaultValue={priceOf(l.lineNo) ?? ""} className="w-full min-w-24 rounded border px-3 py-2 text-right text-base" /></label><label className="flex items-center gap-1.5 whitespace-nowrap text-sm"><input type="checkbox" name={`cannot${i}`} defaultChecked={!!q.quote && priceOf(l.lineNo) == null} /> {u("ptCannot")}</label></div>
              </div>
            ))}
            </>}
            <div className="grid grid-cols-2 gap-3"><label className={lab}>{u("ptDays")} *<input name="days" inputMode="numeric" required defaultValue={q.quote?.leadTimeDays ?? ""} className={box} /></label><label className={lab}>{u("ptWarranty")}<input name="warranty" inputMode="numeric" defaultValue={q.quote?.warrantyDays ?? ""} className={box} /></label></div>
            <label className={lab}>{u("ptFindings")}<textarea name="findings" rows={3} defaultValue={q.quote?.byPortal ? q.quote.solution?.split("\nCannot repair:")[0] ?? "" : ""} placeholder={u("ptFindingsHint")} className={box} /></label>
            <label className={lab}>{u("ptQuoteNo")}<input name="quoteNo" className={box} /></label>
            {e && <p className="text-sm text-alert-ink">{u.has(`err_${e}`) ? u(`err_${e}`, { detail: d ?? "" }) : e}</p>}
            <PendingButton className="w-full rounded-lg bg-blue py-3.5 text-lg font-bold text-white" pending={u("reqSending")}>{u(q.quote?.byPortal ? "ptQuoteAgain" : "ptQuoteGo")}</PendingButton>
            <p className="text-xs text-navy/65">{u(list ? "plQuoteNote" : "ptQuoteNote")}</p>
            {list && <p className="text-xs text-navy/65" data-extra-note>{u("pl_extraNote")}</p>}
          </form>
        ) : <p className="mt-2 text-sm text-navy/70">{u("ptQuoteClosed")}</p>}
      </section>
      {list && <details className="rounded-lg border bg-white p-3" data-own-list>
        <summary className="cursor-pointer font-semibold">{u("plOwnList", { v: list.version, date: new Intl.DateTimeFormat(locale, { dateStyle: "medium", timeZone: "Asia/Bangkok" }).format(list.validFrom) })}</summary>
        <div className="mt-2 max-h-96 overflow-auto"><table className="w-full text-[13px]"><tbody>{list.items.map((i, k) => <tr key={k} className="border-t border-hair"><td className="py-1 pr-2">{i.name}</td><td className="py-1 pr-2 text-navy/70">{[i.keyValue, i.poles, i.frameSeries].filter(Boolean).join(" · ")}</td><td className="py-1 text-right tabular-nums">{money(i.price)}</td><td className="py-1 pl-2 text-navy/60">{i.unit}</td></tr>)}</tbody></table></div>
      </details>}
      </div></div>
      {q.orders.filter((o) => o.sent).map((o) => (
        <section key={o.no} id="work" className="rounded-lg border border-blue/50 bg-white p-3">
          <h2 className="font-semibold">{u("ptWorkTitle")} <span className="font-mono">{o.no}</span></h2>
          <p className="mt-1 text-sm">{u("ptDoneSay")}{o.expectedAt ? ` · ${u("ptNeededBy", { date: fmt(o.expectedAt).split(",")[0] })}` : ""}</p>
          {(ok === "2" || ok === "3") && <p className="mt-2 rounded-lg border border-[#BFE3CB] bg-[#F1FAF4] p-2 text-sm font-semibold text-[#1F8A4C]">{u(ok === "3" ? "ptStarted" : "ptProgressSaved")}</p>}
          {e && e.startsWith("PARTNER_") && <p className="mt-2 text-sm text-alert-ink">{u.has(`err_${e}`) ? u(`err_${e}`, { detail: e === "PARTNER_DONE_NEEDS_DATA" ? (d ?? "").split(",").map((k) => (u.has(`mg_${k}`) ? u(`mg_${k}`) : k)).join("、") : d ?? "" }) : e}</p>}
          <ul className="mt-2 space-y-3">{o.machines.map((m) => (
            <li key={m.assetCode} className="rounded-lg bg-[#F4F7FB] p-2.5 text-sm">
              <div className="font-semibold"><span className="font-mono">{m.assetCode}</span> · S/N {m.serial} {m.back ? <span className="ml-1 text-[#1F8A4C]">✓ {u("ptCollected")}</span> : m.done ? <span className="ml-1 text-[#1F8A4C]" data-check={m.check ?? ""}>✓ {u(m.check === "OK" ? "ptDone" : "ptDoneWaitsCheck")}</span> : null}</div>
              {m.check === "REDO" && <p className="mt-1 rounded border border-[#E6A23C] bg-[#FFF4E5] px-2 py-1.5 text-[13px] text-[#8A4B00]" data-redo>{u("ptRedo", { reason: m.redoNote ?? "" })}</p>}
              {m.steps.length > 0 && <ol className="mt-1 space-y-1 text-[13px] text-navy/80">{m.steps.map((x, i) => <li key={i}>{fmt(x.at)} · <b>{u(`stage_${x.stage}`)}</b>{x.note ? ` · ${x.note}` : ""}{x.files.length ? <span className="ml-1"><ReportFiles bare files={x.files.filter((f) => f.url.startsWith("/api/uploads/"))} title="" via="/api/partner/files" />{x.files.filter((f) => !f.url.startsWith("/api/uploads/")).map((f) => <a key={f.url} href={f.url} className="ml-1 text-blue underline">{f.name}</a>)}</span> : null}</li>)}</ol>}
              {/* 开始维修 → 完成维修 (朱总 2026-12-29 "portal 里的 partner 没有点击开始维修和完成维修的地方"): two presses — the start is one tap and
                  writes the time; the finish form (figures + video) stands once the repair has been started (or was sent back for new evidence) */}
              {m.here && !m.done && !m.started && m.check !== "REDO" && <form action={start} className="mt-2 space-y-1.5" data-start-repair>
                <input type="hidden" name="assetCode" value={m.assetCode} />
                <PendingButton className="w-full rounded-lg bg-blue py-3.5 text-lg font-bold text-white" pending={u("reqSending")}>{u("ptStartGo")}</PendingButton>
                <p className="text-xs text-navy/65">{u("ptStartSay")}</p>
              </form>}
              {m.here && !m.done && (m.started || m.check === "REDO") && <form action={progress} className="mt-2 space-y-2" data-finish-repair>
                <input type="hidden" name="assetCode" value={m.assetCode} />
                {/* 朱总 2026-12-28: the partner is not asked for progress — one thing only: the repair is finished, with the figures our acceptance needs and the video */}
                <p className="font-semibold text-navy">{u("ptDoneTitle")}</p>
                {needsWinding(q.types[m.assetCode]) && <p className="text-xs text-navy/70">{u("ptDataMotor")}</p>}
                <div className="grid grid-cols-2 gap-2" data-done-data>
                  <label className={lab}>{u("accInsulation")}<input name="insulation" inputMode="decimal" required={needsWinding(q.types[m.assetCode])} className={box} /></label>
                  <label className={lab}>{u("accRUV")}<input name="rUV" inputMode="decimal" required={needsWinding(q.types[m.assetCode])} className={box} /></label>
                  <label className={lab}>{u("accRVW")}<input name="rVW" inputMode="decimal" required={needsWinding(q.types[m.assetCode])} className={box} /></label>
                  <label className={lab}>{u("accRWU")}<input name="rWU" inputMode="decimal" required={needsWinding(q.types[m.assetCode])} className={box} /></label>
                  {/* 动平衡是一组数据 (朱总 2026-12-29): the record of the balancing machine, not one line of words */}
                  <BalanceFields labels={balLabels} inputClass={box} labelClass={lab} />
                </div>
                <label className={lab}>{u("ptPhotos")}<input name="files" type="file" multiple required accept="image/*,video/*,application/pdf" className={box} /></label>
                <label className={lab}>{u("ptProgressNote")}<input name="note" className={box} /></label>
                <PendingButton className="w-full rounded-lg bg-navy py-3 font-bold text-white" pending={u("reqSending")}>{u("ptDoneGo")}</PendingButton>
                <p className="text-xs text-navy/65">{u("ptDoneNeeds")}</p>
              </form>}
            </li>))}</ul>
        </section>))}
    </div>
  );
}
