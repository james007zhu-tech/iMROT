"use client";
/**
 * 客户地图 (开发说明 §13.4, §13.7): the map with the sites on the left, the panel on the right — what needs a hand when no
 * site is chosen, the chosen site's five numbers and machines when one is. On a phone the list comes first; the map is
 * one tap away and a tapped point brings its numbers up from the bottom. Every number is a link to its list.
 */
import Link from "next/link";
import { useMemo, useState } from "react";
import { OsmMap, type MapPoint } from "@/components/OsmMap";

type N = { drives: number; waiting: number; inhouse: number; partner: number; done: number };
export type BoardSite = { key: string; customerCode: string; customerName: string; plantName: string; sales: string | null; lat: number | null; lng: number | null; hollow: boolean; n: N; unrepaired: number; late: number; color: "grey" | "blue" | "orange" };
export type BoardRow = { state: string; assetCode: string; serial: string; customerName: string; site: string; days: number; late: boolean; holder: string; orderNo: string | null; step: string | null };
const STATES = ["drives", "waiting", "inhouse", "partner", "done"] as const;
const COLOR = { grey: "#8793A6", blue: "#1F6FEB", orange: "#E8862A" } as const;
const radius = (n: number) => Math.round(Math.min(26, 7 + Math.sqrt(n) * 1.6));

export function CustomerMapBoard({ sites, rows, todo, partners, t, base, showPartners }: { sites: BoardSite[]; rows: BoardRow[]; todo: BoardRow[]; partners: { code: string; name: string; lat: number | null; lng: number | null; held: number }[]; t: Record<string, string>; /** the query string of the filters in force, to hang on every drill link */ base: string; showPartners: boolean }) {
  const [sel, setSel] = useState<string | null>(null);
  const [mode, setMode] = useState<"list" | "map">("list"); // phones only: wide screens show both
  const [layer, setLayer] = useState(false);
  const href = (state: string, site?: BoardSite) => `/dashboard/devices?state=${state}${site ? `&site=${encodeURIComponent(site.key)}` : ""}${base ? `&${base}` : ""}`;
  const points = useMemo<MapPoint[]>(() => [
    ...sites.filter((s) => s.lat != null && s.lng != null).map((s) => ({ key: s.key, lat: s.lat!, lng: s.lng!, r: radius(s.n.drives), color: COLOR[s.color], hollow: s.hollow, title: s.plantName ? `${s.customerName} · ${s.plantName}` : s.customerName, sub: STATES.map((k) => `${t[k]} ${s.n[k]}`).join(" · ") })),
    ...(layer ? partners.filter((p) => p.lat != null && p.lng != null).map((p) => ({ key: `s:${p.code}`, lat: p.lat!, lng: p.lng!, r: 11, color: "#6B3FA0", square: true, title: p.name, sub: `${t.partnerHolds} ${p.held}`, badge: p.held ? String(p.held) : undefined })) : []),
  ], [sites, partners, layer, t]);
  const site = sites.find((s) => s.key === sel) ?? null;
  const five = (n: N, s?: BoardSite) => (
    <div className="grid grid-cols-5 gap-1.5" data-five>{STATES.map((k) => <a key={k} href={href(k, s)} data-n={k} className="rounded-lg border bg-white px-1 py-1.5 text-center hover:border-blue"><div className="text-lg font-bold leading-6 tabular-nums text-navy">{n[k]}</div><div className="text-[11px] leading-4 text-navy/70">{t[k]}</div></a>)}</div>);
  const row = (r: BoardRow, i: number) => (
    <li key={`${r.assetCode}${i}`} className="flex flex-wrap items-baseline gap-x-2 gap-y-0.5 py-2 text-sm"><Link href={r.assetCode.startsWith("—") ? "/portal-desk" : `/assets/${r.assetCode}`} className="font-mono text-blue hover:underline">{r.assetCode}</Link><span className="text-navy/70">{r.customerName}</span>
      <span className="ml-auto whitespace-nowrap"><b className={r.late ? "text-[#C2570C]" : ""}>{t[`s_${r.state}`]} · {r.days} {t.days}</b></span>
      <span className="w-full text-xs text-navy/60">{r.holder && r.state === "partner" ? `${r.holder} · ` : ""}{r.orderNo ? <Link href={`/service-orders/${r.orderNo}`} className="font-mono hover:underline">{r.orderNo}</Link> : t.portal}{r.step && t[`st_${r.step}`] ? ` · ${t[`st_${r.step}`]}` : ""}</span></li>);
  const panel = site ? (
    <div className="space-y-3" data-site-panel>
      <div className="flex items-start gap-2"><div className="min-w-0 flex-1"><div className="font-bold text-navy">{site.customerName}</div><div className="text-sm text-navy/70">{[site.plantName, site.sales ? `${t.sales} ${site.sales}` : ""].filter(Boolean).join(" · ")}</div></div><button type="button" onClick={() => setSel(null)} className="rounded-lg border px-2.5 py-1 text-sm">✕</button></div>
      {five(site.n, site)}
      {site.unrepaired > 0 && <p className="text-xs text-navy/70">{t.unrepaired} {site.unrepaired}</p>}
      <Link href={`/customers/${site.customerCode}`} className="inline-block text-sm text-blue hover:underline">{t.openCustomer} →</Link>
      <div><div className="text-sm font-semibold">{t.running}</div><ul className="divide-y divide-hair">{rows.filter((r) => r.site === site.key).map(row)}{rows.every((r) => r.site !== site.key) && <li className="py-2 text-sm text-navy/60">{t.nothing}</li>}</ul></div>
    </div>
  ) : (
    <div data-todo><div className="text-sm font-semibold">{t.todo} <span className="font-normal text-navy/60">({todo.length})</span></div><p className="text-xs text-navy/60">{t.todoRule}</p>
      <ul className="divide-y divide-hair">{todo.slice(0, 40).map(row)}{todo.length === 0 && <li className="py-2 text-sm text-navy/60">{t.nothingLate}</li>}</ul></div>
  );
  return (
    <div>
      <div className="mb-2 flex gap-2 lg:hidden"><button type="button" onClick={() => setMode("list")} className={`flex-1 rounded-lg border py-2 text-sm font-semibold ${mode === "list" ? "bg-navy text-white" : "bg-white"}`} data-mode="list">{t.listView}</button><button type="button" onClick={() => setMode("map")} className={`flex-1 rounded-lg border py-2 text-sm font-semibold ${mode === "map" ? "bg-navy text-white" : "bg-white"}`} data-mode="map">{t.mapView}</button></div>
      <div className="grid gap-3 lg:grid-cols-3">
        <div className={`lg:col-span-2 ${mode === "map" ? "" : "hidden lg:block"}`}>
          <OsmMap points={points} selected={sel} onSelect={(k) => setSel(k && !k.startsWith("s:") ? k : null)} />
          <div className="mt-2 flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-navy/75">
            {(["grey", "blue", "orange"] as const).map((k) => <span key={k} className="flex items-center gap-1.5"><span className="inline-block h-3 w-3 rounded-full" style={{ background: COLOR[k] }} />{t[`c_${k}`]}</span>)}
            <span className="flex items-center gap-1.5"><span className="inline-block h-3 w-3 rounded-full border-[3px] bg-white" style={{ borderColor: COLOR.grey }} />{t.hollow}</span>
            {showPartners && <label className="ml-auto flex items-center gap-1.5 text-sm"><input type="checkbox" checked={layer} onChange={(e) => setLayer(e.target.checked)} className="h-4 w-4" data-partner-layer />{t.partnerLayer}</label>}
          </div>
        </div>
        <div className={`rounded-xl border bg-white p-3 ${mode === "map" ? "hidden lg:block" : "hidden lg:block"}`}>{panel}</div>
        {/* phone, list view: one card per site, what needs a hand first */}
        <div className={`space-y-2 lg:hidden ${mode === "list" ? "" : "hidden"}`} data-site-cards>
          {sites.map((s) => <div key={s.key} className="rounded-xl border bg-white p-3" data-card={s.color}><div className="mb-2 flex items-baseline gap-2"><span className="inline-block h-3 w-3 shrink-0 rounded-full" style={{ background: COLOR[s.color] }} /><span className="min-w-0 font-semibold text-navy">{s.customerName}{s.plantName ? <span className="font-normal text-navy/70"> · {s.plantName}</span> : null}</span></div>{five(s.n, s)}</div>)}
          {sites.length === 0 && <p className="rounded-xl border bg-white p-4 text-sm text-navy/60">{t.nothing}</p>}
        </div>
      </div>
      {/* phone, map view: the tapped point's numbers come up from the bottom */}
      {mode === "map" && site && <div className="fixed inset-x-0 bottom-0 z-30 rounded-t-2xl border-t bg-white p-3 pb-[max(.75rem,env(safe-area-inset-bottom))] shadow-[0_-6px_20px_rgba(0,0,0,.18)] lg:hidden" data-sheet>{panel}</div>}
    </div>
  );
}
