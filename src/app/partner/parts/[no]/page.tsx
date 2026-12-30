import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { getLocale, getTranslations } from "next-intl/server";
import { currentPartner } from "@/server/auth";
import { partsInquiry, saveShipment, submitPartsQuote } from "@/server/parts-desk";
import { PendingButton } from "@/components/PendingButton";
import { errorCode } from "@/lib/errors";
import { TableAlign } from "@/components/TableAlign";

export const dynamic = "force-dynamic";

/** One parts inquiry from the supplier's chair: the goods, its prices, and — once ordered — when the goods ship (rules 129, 131, 133). No customer anywhere. */
export default async function PartnerPartsInquiry({ params, searchParams }: { params: Promise<{ no: string }>; searchParams: Promise<{ e?: string; d?: string; ok?: string }> }) {
  const [{ no }, { e, d, ok }] = await Promise.all([params, searchParams]);
  const me = await currentPartner();
  const q = await partsInquiry(me, no);
  if (!q) notFound();
  const [u, locale] = await Promise.all([getTranslations("ui"), getLocale()]);
  const fmt = (x: Date | string) => new Intl.DateTimeFormat(locale, { dateStyle: "medium" }).format(new Date(x));
  const money = (n: number) => n.toLocaleString("en-US", { minimumFractionDigits: 2 });
  const cur = q.quote?.currency ?? me.supplier.currency ?? "THB";
  const open = q.state === "TO_QUOTE" || q.state === "QUOTED";
  async function send(form: FormData) {
    "use server";
    const me = await currentPartner();
    const n = Number(form.get("n") ?? 0), num = (k: string) => { const v = String(form.get(k) ?? "").replace(/,/g, "").trim(); return v === "" ? undefined : Number(v); };
    try {
      await submitPartsQuote(me, no, { lines: Array.from({ length: n }, (_, i) => ({ lineNo: Number(form.get(`line${i}`)), unitPrice: num(`price${i}`), cannot: form.get(`cannot${i}`) === "on" })), leadTimeDays: num("days"), validDays: num("valid"), quoteNo: String(form.get("quoteNo") ?? ""), note: String(form.get("note") ?? "") });
    } catch (err) { const c = errorCode(err); redirect(`/partner/parts/${no}?e=${encodeURIComponent(c.split(":")[0])}&d=${encodeURIComponent(c.split(":").slice(1).join(":").slice(0, 40))}`); }
    redirect(`/partner/parts/${no}?ok=1`);
  }
  async function ship(form: FormData) {
    "use server";
    const me = await currentPartner(), txt = (k: string) => String(form.get(k) ?? "").trim();
    try { await saveShipment(me, txt("po"), { etaAt: txt("etaAt"), shippedAt: txt("shippedAt"), carrier: txt("carrier"), trackingNo: txt("trackingNo"), note: txt("note") }); } catch (err) { const c = errorCode(err); redirect(`/partner/parts/${no}?e=${encodeURIComponent(c.split(":")[0])}#order`); }
    redirect(`/partner/parts/${no}?ok=2#order`);
  }
  const box = "mt-1 w-full rounded border px-3 py-2.5 text-base font-normal", lab = "block text-sm font-semibold";
  const priceOf = (lineNo: number) => q.quote?.lines.find((l) => l.lineNo === lineNo)?.unitPrice;
  return (
    <div className="mx-auto max-w-4xl space-y-4" data-parts-page={q.no}>
      <div className="flex items-end justify-between gap-3"><div><Link href="/partner/parts" className="text-sm text-blue">← {u("pq_back")}</Link><h1 className="font-mono text-xl font-bold text-navy">{q.no}</h1>
        <div className="text-sm text-navy/70">{fmt(q.createdAt)}{q.neededBy ? ` · ${u("ptNeededBy", { date: fmt(q.neededBy) })}` : ""}</div></div>
        <span className="whitespace-nowrap rounded-full bg-[#EEF1F5] px-3 py-1 text-sm font-semibold text-navy">{u(`pq_state_${q.state}`)}</span></div>
      {ok === "1" && <p className="rounded-lg border border-[#9AD3AE] bg-[#F0FAF3] p-3 text-sm font-semibold text-[#1F6B3B]" data-ok>{u("pq_sent")}</p>}
      {ok === "2" && <p className="rounded-lg border border-[#9AD3AE] bg-[#F0FAF3] p-3 text-sm font-semibold text-[#1F6B3B]" data-ok>{u("pq_shipSaved")}</p>}
      {e && <p className="rounded-lg border border-[#E8A34A] bg-[#FFFAF2] p-3 text-sm font-semibold text-[#7A4300]" data-err={e}>{u.has(`pq_err_${e}`) ? u(`pq_err_${e}`, { d: d ?? "" }) : u("pq_err")}</p>}

      <form action={send} className="space-y-3 rounded-xl border bg-white p-4" data-parts-form>
        <input type="hidden" name="n" value={q.lines.length} />
        <div className="overflow-x-auto"><table className="w-full text-sm">
          <TableAlign />
          <thead><tr className="border-b text-left text-navy/75"><th className="w-8 py-2">#</th><th className="py-2">{u("pq_partNo")}</th><th className="py-2">{u("pq_desc")}</th><th className="py-2 text-right">{u("pq_qty")}</th><th className="w-40 py-2 text-right">{u("pq_unitPrice", { cur })}</th>{open && <th className="w-24 py-2 text-center">{u("pq_cannot")}</th>}</tr></thead>
          <tbody>{q.lines.map((l, i) => { const p = priceOf(l.lineNo); return (
            <tr key={l.lineNo} className="border-b last:border-0 align-top"><td className="py-2 tabular-nums text-navy/60">{l.lineNo}<input type="hidden" name={`line${i}`} value={l.lineNo} /></td>
              <td className="whitespace-nowrap py-2 pr-2 font-mono">{l.vendorPartNo ?? ""}</td><td className="py-2 pr-2">{l.description}</td><td className="whitespace-nowrap py-2 text-right tabular-nums font-semibold">{l.qty} {l.unit ?? "pcs"}</td>
              <td className="py-1.5 text-right">{open ? <input name={`price${i}`} inputMode="decimal" defaultValue={p ?? ""} className="w-36 rounded border px-2 py-2 text-right text-base tabular-nums" data-price={l.lineNo} /> : <span className="tabular-nums">{p != null ? money(p) : "—"}</span>}</td>
              {open && <td className="py-2 text-center"><input type="checkbox" name={`cannot${i}`} defaultChecked={!!q.quote && p == null} className="h-5 w-5" /></td>}</tr>); })}</tbody>
        </table></div>
        {open ? <>
          <div className="grid gap-3 sm:grid-cols-3">
            <label className={lab}>{u("pq_days")}<input name="days" inputMode="numeric" defaultValue={q.quote?.leadTimeDays ?? ""} className={box} required data-days /></label>
            <label className={lab}>{u("pq_valid")}<input name="valid" inputMode="numeric" defaultValue="" placeholder="30" className={box} /></label>
            <label className={lab}>{u("pq_quoteNo")}<input name="quoteNo" defaultValue={q.quote?.quoteNo ?? ""} className={box} /></label>
          </div>
          <label className={lab}>{u("pq_note")}<textarea name="note" rows={2} defaultValue={q.quote?.note ?? ""} className={box} /></label>
          <div className="flex items-center justify-between gap-3"><span className="text-sm text-navy/70">{q.quote ? u("pq_lastSent", { date: fmt(q.quote.at), amount: `${q.quote.currency} ${money(q.quote.subtotal)}` }) : u("pq_hint")}</span>
            <PendingButton pending={u("pq_sending")} className="rounded bg-blue px-6 py-3 text-base font-semibold text-white">{u(q.quote ? "pq_resend" : "pq_send")}</PendingButton></div>
        </> : q.quote ? <div className="text-right text-sm font-semibold">{u("pq_total")}: <span className="tabular-nums">{q.quote.currency} {money(q.quote.subtotal)}</span> · {u("pq_daysShort", { n: q.quote.leadTimeDays ?? 0 })}</div> : null}
      </form>

      {q.orders.map((o) => (
        <section key={o.no} id="order" className="space-y-3 rounded-xl border bg-white p-4" data-parts-order={o.no}>
          <div className="flex items-center justify-between gap-3"><h2 className="font-mono text-lg font-bold text-navy">{o.no}</h2><b className="tabular-nums">{o.currency} {money(o.subtotal)}</b></div>
          <div className="text-sm text-navy/75">{u("pq_orderedOn", { date: fmt(o.orderedAt) })} · {u(o.status === "RECEIVED" ? "pq_ordReceived" : o.status === "PARTIAL" ? "pq_ordPartial" : o.shipment?.trackingNo ? "pq_ordShipped" : "pq_ordToShip")}</div>
          <ul className="divide-y divide-hair text-sm">{o.lines.map((l) => <li key={l.lineNo} className="flex items-center justify-between gap-3 py-1.5"><span className="min-w-0 truncate">{l.lineNo}. {l.description}</span><span className="whitespace-nowrap tabular-nums">{l.qty} {l.unit ?? "pcs"} × {money(l.unitPrice)}{l.receivedQty ? ` · ${u("pq_received", { n: l.receivedQty })}` : ""}</span></li>)}</ul>
          {o.status !== "RECEIVED" ? (
            <form action={ship} className="space-y-3 border-t pt-3" data-ship-form>
              <input type="hidden" name="po" value={o.no} />
              <div className="grid gap-3 sm:grid-cols-4">
                <label className={lab}>{u("pq_shippedAt")}<input type="date" name="shippedAt" defaultValue={o.shipment?.shippedAt ?? ""} className={box} /></label>
                <label className={lab}>{u("pq_etaAt")}<input type="date" name="etaAt" defaultValue={o.shipment?.etaAt ?? ""} className={box} /></label>
                <label className={lab}>{u("pq_carrier")}<input name="carrier" defaultValue={o.shipment?.carrier ?? ""} className={box} /></label>
                <label className={lab}>{u("pq_tracking")}<input name="trackingNo" defaultValue={o.shipment?.trackingNo ?? ""} className={`${box} font-mono`} data-tracking /></label>
              </div>
              <label className={lab}>{u("pq_note")}<input name="note" defaultValue={o.shipment?.note ?? ""} className={box} /></label>
              <div className="flex items-center justify-between gap-3"><span className="text-sm text-navy/70">{o.shipment ? u("pq_shipLast", { date: fmt(o.shipment.at), by: o.shipment.by }) : u("pq_shipHint")}</span><PendingButton pending={u("pq_sending")} className="rounded bg-navy px-6 py-3 text-base font-semibold text-white">{u("pq_shipSave")}</PendingButton></div>
            </form>
          ) : o.shipment ? <div className="border-t pt-3 text-sm text-navy/75">{[o.shipment.carrier, o.shipment.trackingNo].filter(Boolean).join(" · ")}</div> : null}
        </section>))}
    </div>
  );
}
