import Link from "next/link";
import { getLocale, getTranslations } from "next-intl/server";
import { currentPartner } from "@/server/auth";
import { partsInquiries } from "@/server/parts-desk";

export const dynamic = "force-dynamic";
const TONE: Record<string, string> = { TO_QUOTE: "bg-[#FFF1DD] text-[#8A4B00]", QUOTED: "bg-[#E6EFFB] text-[#0F4C9C]", ORDERED: "bg-navy text-white", CLOSED: "bg-[#EEF1F5] text-navy/70" };

/**
 * 备件供应商的一页 (朱总 2026-12-29, rules 129/133): what DCiT asks a price for, and the orders in hand with where the
 * goods are. Two columns, one tap to a paper — the same shape as the repair partners' home.
 */
export default async function PartnerParts() {
  const me = await currentPartner();
  const [u, locale] = await Promise.all([getTranslations("ui"), getLocale()]);
  const rows = await partsInquiries(me);
  const fmt = (d: Date) => new Intl.DateTimeFormat(locale, { dateStyle: "medium" }).format(d);
  const money = (n: number) => n.toLocaleString("en-US", { minimumFractionDigits: 2 });
  const asking = rows.filter((r) => r.state === "TO_QUOTE" || r.state === "QUOTED"), orders = rows.filter((r) => r.state === "ORDERED");
  const cur = rows.find((r) => r.quote)?.quote?.currency ?? me.supplier.currency ?? "THB";
  return (
    <div className="space-y-3">
      <div className="flex items-start justify-between gap-3"><div className="min-w-0"><div className="font-bold">{me.supplier.name}</div><div className="text-sm text-navy/70">{me.name} <span className="ml-1 font-mono">{me.login}</span></div></div><Link href="/partner" className="whitespace-nowrap text-sm text-blue">{u("pq_home")}</Link></div>
      <div className="grid gap-4 lg:grid-cols-2 lg:items-start">
        <section data-col="parts-asking" className="min-w-0">
          <div className="mb-2 flex items-end justify-between gap-2 border-b-2 border-navy/20 pb-1.5"><h2 className="font-bold text-navy">{u("pq_asking")}</h2><div className="flex items-baseline gap-3 whitespace-nowrap"><span data-col-count className="text-lg font-bold tabular-nums text-navy">{asking.length}</span><span className="text-sm font-semibold tabular-nums text-navy/75">{cur} {money(asking.reduce((n, r) => n + (r.quote?.subtotal ?? 0), 0))}</span></div></div>
          <ul className="space-y-2">{asking.map((r) => <li key={r.no}><Link href={`/partner/parts/${r.no}`} className="block rounded-xl border bg-white p-3" data-parts-inquiry={r.no}>
            <div className="flex items-center justify-between gap-2"><span className="font-mono font-semibold">{r.no}</span><span className={`whitespace-nowrap rounded-full px-2 py-0.5 text-xs font-semibold ${TONE[r.state]}`}>{u(`pq_state_${r.state}`)}</span></div>
            <div className="text-sm text-navy/70">{fmt(r.createdAt)} · {u("pq_lines", { n: r.lines.length })}{r.neededBy ? ` · ${u("ptNeededBy", { date: fmt(r.neededBy) })}` : ""}</div>
            <div className="truncate text-sm text-navy/85">{[r.lines[0]?.vendorPartNo, r.lines[0]?.description].filter(Boolean).join(" — ")}</div></Link></li>)}
            {asking.length === 0 && <li className="rounded-xl border bg-white p-4 text-sm text-navy/70">{u("ptNothingWaiting")}</li>}</ul>
        </section>
        <section data-col="parts-orders" className="min-w-0">
          <div className="mb-2 flex items-end justify-between gap-2 border-b-2 border-navy/20 pb-1.5"><h2 className="font-bold text-navy">{u("pq_orders")}</h2><div className="flex items-baseline gap-3 whitespace-nowrap"><span data-col-count className="text-lg font-bold tabular-nums text-navy">{orders.length}</span><span className="text-sm font-semibold tabular-nums text-navy/75">{cur} {money(orders.reduce((n, r) => n + r.orders.reduce((m, o) => m + o.subtotal, 0), 0))}</span></div></div>
          <ul className="space-y-2">{orders.map((r) => r.orders.map((o) => <li key={o.no}><Link href={`/partner/parts/${r.no}#order`} className="block rounded-xl border bg-white p-3" data-parts-order={o.no}>
            <div className="flex items-center justify-between gap-2"><span className="font-mono font-semibold">{o.no}</span><span className={`whitespace-nowrap rounded-full px-2 py-0.5 text-xs font-semibold ${o.status === "RECEIVED" ? "bg-[#E6F5EC] text-[#1F8A4C]" : o.shipment?.trackingNo ? "bg-[#E6EFFB] text-[#0F4C9C]" : "bg-[#FFF1DD] text-[#8A4B00]"}`}>{u(o.status === "RECEIVED" ? "pq_ordReceived" : o.status === "PARTIAL" ? "pq_ordPartial" : o.shipment?.trackingNo ? "pq_ordShipped" : "pq_ordToShip")}</span></div>
            <div className="flex items-center justify-between gap-2 text-sm text-navy/70"><span className="min-w-0 truncate">{fmt(o.orderedAt)} · {o.lines[0]?.description}</span><b className="whitespace-nowrap tabular-nums text-navy">{o.currency} {money(o.subtotal)}</b></div>
            {o.shipment?.trackingNo && <div className="truncate text-sm text-navy/75">{[o.shipment.carrier, o.shipment.trackingNo].filter(Boolean).join(" · ")}</div>}</Link></li>))}
            {orders.length === 0 && <li className="rounded-xl border bg-white p-4 text-sm text-navy/70">{u("ptNoOrders")}</li>}</ul>
        </section>
      </div>
    </div>
  );
}
