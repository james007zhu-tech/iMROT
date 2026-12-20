"use client";
/**
 * 客户地图 (开发说明 §13.4, §13.7; 朱总 2026-12-20: "地图的显示到客户一层即可，点击进去再下钻到分厂；客户的基本信息随着鼠标
 * 放到上面有显示；前十大客户用不同的 icon 标记出来"). One point per customer — a star with its place for the ten largest.
 * Under the pointer: who the customer is and its five numbers. Chosen: the panel with its numbers and, below, each plant
 * with its own (and the plants' points on the map, where they have one). A customer nobody has located is not put on
 * the map at a guessed spot: it waits in the row under the map, with the same card and the same panel.
 */
import Link from "next/link";
import { useMemo, useState } from "react";
import { OsmMap, type MapPoint } from "@/components/OsmMap";

type N = { drives: number; waiting: number; inhouse: number; partner: number; done: number };
export type BoardPlant = { key: string; name: string; lat: number | null; lng: number | null; hollow: boolean; n: N; late: number };
export type BoardCustomer = { key: string; code: string; name: string; nameLocal: string | null; address: string | null; sales: string | null; lat: number | null; lng: number | null; hollow: boolean; historical: boolean; machines: number; plantCount: number; rank: number | null; n: N; unrepaired: number; late: number; color: "grey" | "blue" | "orange"; plants: BoardPlant[] };
export type BoardRow = { state: string; assetCode: string; serial: string; customerName: string; cust: string; site: string; days: number; late: boolean; holder: string; orderNo: string | null; step: string | null };
const STATES = ["drives", "waiting", "inhouse", "partner", "done"] as const;
const COLOR = { grey: "#8793A6", blue: "#1F6FEB", orange: "#E8862A" } as const;
const radius = (n: number) => Math.round(Math.min(24, 7 + Math.sqrt(n) * 0.9));

export function CustomerMapBoard({ customers, rows, todo, partners, t, base, showPartners }: { customers: BoardCustomer[]; rows: BoardRow[]; todo: BoardRow[]; partners: { code: string; name: string; lat: number | null; lng: number | null; held: number }[]; t: Record<string, string>; /** the query string of the filters in force, to hang on every drill link */ base: string; showPartners: boolean }) {
  const [sel, setSel] = useState<string | null>(null);
  const [mode, setMode] = useState<"list" | "map">("list"); // phones only: wide screens show both
  const [layer, setLayer] = useState(false);
  const [hist, setHist] = useState(false);
  const [tip, setTip] = useState<string | null>(null);
  const href = (state: string, site?: string) => `/dashboard/devices?state=${state}${site ? `&site=${encodeURIComponent(site)}` : ""}${base ? `&${base}` : ""}`;
  const onMap = (c: BoardCustomer) => c.lat != null && c.lng != null && (hist || !c.historical);
  const card = (c: BoardCustomer) => [c.nameLocal && c.nameLocal !== c.name ? c.nameLocal : "", `${c.code}${c.rank ? ` · ${t.top} ${c.rank}` : ""}${c.sales ? ` · ${t.sales} ${c.sales}` : ""}`, c.address ?? "", `${t.plants} ${c.plantCount} · ${t.machines} ${c.machines}`, STATES.map((k) => `${t[k]} ${c.n[k]}`).join(" · "), c.historical ? t.histPoint : c.hollow ? t.hollow : ""].filter(Boolean);
  const site = customers.find((c) => c.key === sel) ?? null;
  const points = useMemo<MapPoint[]>(() => [
    ...customers.filter(onMap).map((c) => ({ key: c.key, lat: c.lat!, lng: c.lng!, r: c.rank ? 13 : radius(c.n.drives), color: COLOR[c.color], hollow: c.hollow, star: c.rank ?? undefined, title: c.name, lines: card(c) })),
    // the chosen customer's plants, where they have a point of their own
    ...(site ? site.plants.filter((p) => p.lat != null && p.lng != null && !p.key.startsWith("c:")).map((p) => ({ key: `p:${p.key}`, lat: p.lat!, lng: p.lng!, r: 8, color: "#0B1F3A", hollow: p.hollow, square: true, title: `${site.name} · ${p.name}`, sub: STATES.map((k) => `${t[k]} ${p.n[k]}`).join(" · ") })) : []),
    ...(layer ? partners.filter((p) => p.lat != null && p.lng != null).map((p) => ({ key: `s:${p.code}`, lat: p.lat!, lng: p.lng!, r: 11, color: "#6B3FA0", square: true, title: p.name, sub: `${t.partnerHolds} ${p.held}`, badge: p.held ? String(p.held) : undefined })) : []),
    // eslint-disable-next-line react-hooks/exhaustive-deps
  ], [customers, partners, layer, hist, site, t]);
  const tray = customers.filter((c) => !onMap(c));
  const five = (n: N, key: string) => (
    <div className="grid grid-cols-5 gap-1.5" data-five>{STATES.map((k) => <a key={k} href={href(k, key)} data-n={k} className="rounded-lg border bg-white px-1 py-1.5 text-center hover:border-blue"><div className="text-lg font-bold leading-6 tabular-nums text-navy">{n[k]}</div><div className="text-[11px] leading-4 text-navy/70">{t[k]}</div></a>)}</div>);
  const star = (c: BoardCustomer, size = 22) => c.rank ? <svg viewBox="0 0 48 48" width={size} height={size} className="shrink-0" aria-label={`${t.top} ${c.rank}`}><polygon points="24,2 30.5,16.5 46,18.2 34.3,28.8 37.8,44.5 24,36.4 10.2,44.5 13.7,28.8 2,18.2 17.5,16.5" fill={COLOR[c.color]} stroke="#fff" strokeWidth="2" /><text x="24" y="30" textAnchor="middle" fontSize="16" fontWeight="700" fill="#fff">{c.rank}</text></svg> : <span className="inline-block h-3 w-3 shrink-0 rounded-full" style={{ background: COLOR[c.color] }} />;
  const row = (r: BoardRow, i: number) => (
    <li key={`${r.assetCode}${i}`} className="flex flex-wrap items-baseline gap-x-2 gap-y-0.5 py-2 text-sm"><Link href={r.assetCode.startsWith("—") ? "/portal-desk" : `/assets/${r.assetCode}`} className="font-mono text-blue hover:underline">{r.assetCode}</Link><span className="text-navy/70">{r.customerName}</span>
      <span className="ml-auto whitespace-nowrap"><b className={r.late ? "text-[#C2570C]" : ""}>{t[`s_${r.state}`]} · {r.days} {t.days}</b></span>
      <span className="w-full text-xs text-navy/60">{r.holder && r.state === "partner" ? `${r.holder} · ` : ""}{r.orderNo ? <Link href={`/service-orders/${r.orderNo}`} className="font-mono hover:underline">{r.orderNo}</Link> : t.portal}{r.step && t[`st_${r.step}`] ? ` · ${t[`st_${r.step}`]}` : ""}</span></li>);
  const panel = site ? (
    <div className="space-y-3" data-site-panel>
      <div className="flex items-start gap-2">{star(site, 26)}<div className="min-w-0 flex-1"><div className="font-bold text-navy">{site.name}</div>{site.nameLocal && site.nameLocal !== site.name ? <div className="text-sm text-navy/80">{site.nameLocal}</div> : null}
        <div className="text-xs leading-5 text-navy/70">{[site.code, site.rank ? `${t.top} ${site.rank}` : "", site.sales ? `${t.sales} ${site.sales}` : ""].filter(Boolean).join(" · ")}</div>{site.address ? <div className="text-xs leading-5 text-navy/70">{site.address}</div> : null}
        <div className="text-xs leading-5 text-navy/70">{t.plants} {site.plantCount} · {t.machines} {site.machines}{site.lat == null ? ` · ${t.noPoint}` : site.historical ? ` · ${t.histPoint}` : ""}</div></div><button type="button" onClick={() => setSel(null)} className="rounded-lg border px-2.5 py-1 text-sm">✕</button></div>
      {five(site.n, site.key)}
      {site.unrepaired > 0 && <p className="text-xs text-navy/70">{t.unrepaired} {site.unrepaired}</p>}
      <Link href={`/customers/${site.code}`} className="inline-block text-sm text-blue hover:underline">{t.openCustomer} →</Link>
      {site.plants.length > 0 && (site.plants.length > 1 || !site.plants[0].key.startsWith("c:")) && <div data-plants><div className="text-sm font-semibold">{t.byPlant}</div>
        <ul className="mt-1 space-y-2">{site.plants.map((p) => <li key={p.key} className="rounded-lg border border-hair p-2" data-plant><div className="mb-1 flex items-baseline gap-2 text-sm"><b>{p.key.startsWith("c:") ? t.noPlant : p.name}</b>{p.late ? <span className="text-xs text-[#C2570C]">{t.c_orange}</span> : null}{!p.key.startsWith("c:") && p.lat == null ? <span className="ml-auto text-[11px] text-navy/50">{t.noPoint}</span> : null}</div>{five(p.n, p.key)}</li>)}</ul></div>}
      <div><div className="text-sm font-semibold">{t.running}</div><ul className="divide-y divide-hair">{rows.filter((r) => r.cust === site.key).map(row)}{rows.every((r) => r.cust !== site.key) && <li className="py-2 text-sm text-navy/60">{t.nothing}</li>}</ul></div>
    </div>
  ) : (
    <div data-todo><div className="text-sm font-semibold">{t.todo} <span className="font-normal text-navy/60">({todo.length})</span></div><p className="text-xs text-navy/60">{t.todoRule}</p>
      <ul className="divide-y divide-hair">{todo.slice(0, 40).map(row)}{todo.length === 0 && <li className="py-2 text-sm text-navy/60">{t.nothingLate}</li>}</ul></div>
  );
  const tipOf = customers.find((c) => c.key === tip);
  return (
    <div>
      <div className="mb-2 flex gap-2 lg:hidden"><button type="button" onClick={() => setMode("list")} className={`flex-1 rounded-lg border py-2 text-sm font-semibold ${mode === "list" ? "bg-navy text-white" : "bg-white"}`} data-mode="list">{t.listView}</button><button type="button" onClick={() => setMode("map")} className={`flex-1 rounded-lg border py-2 text-sm font-semibold ${mode === "map" ? "bg-navy text-white" : "bg-white"}`} data-mode="map">{t.mapView}</button></div>
      <div className="grid gap-3 lg:grid-cols-3">
        <div className={`lg:col-span-2 ${mode === "map" ? "" : "hidden lg:block"}`}>
          <OsmMap points={points} selected={sel} onSelect={(k) => setSel(k && k.startsWith("cust:") ? k : k ? sel : null)} />
          <div className="mt-2 flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-navy/75">
            <span className="flex items-center gap-1.5"><svg viewBox="0 0 48 48" width="16" height="16"><polygon points="24,2 30.5,16.5 46,18.2 34.3,28.8 37.8,44.5 24,36.4 10.2,44.5 13.7,28.8 2,18.2 17.5,16.5" fill="#8793A6" /></svg>{t.topLegend}</span>
            {(["grey", "blue", "orange"] as const).map((k) => <span key={k} className="flex items-center gap-1.5"><span className="inline-block h-3 w-3 rounded-full" style={{ background: COLOR[k] }} />{t[`c_${k}`]}</span>)}
            <label className="ml-auto flex items-center gap-1.5 text-sm"><input type="checkbox" checked={hist} onChange={(e) => setHist(e.target.checked)} className="h-4 w-4" data-hist-layer />{t.histLayer}</label>
            {showPartners && <label className="flex items-center gap-1.5 text-sm"><input type="checkbox" checked={layer} onChange={(e) => setLayer(e.target.checked)} className="h-4 w-4" data-partner-layer />{t.partnerLayer}</label>}
          </div>
          {/* not located: never drawn at a guessed spot — the same card and the same panel, from here */}
          {tray.length > 0 && <div className="relative mt-2 rounded-xl border bg-white p-2.5" data-tray>
            <div className="mb-1.5 text-xs font-semibold text-navy/80">{t.tray} <span className="font-normal">({tray.length})</span> <span className="font-normal text-navy/55">{t.traySay}</span></div>
            <div className="flex flex-wrap gap-1.5">{tray.map((c) => <button key={c.key} type="button" data-chip={c.key} onClick={() => setSel(c.key)} onMouseEnter={() => setTip(c.key)} onMouseLeave={() => setTip((x) => (x === c.key ? null : x))} className={`flex max-w-full items-center gap-1.5 rounded-full border px-2 py-1 text-left text-xs ${sel === c.key ? "border-navy bg-[#EEF3FA]" : "bg-white hover:border-blue"}`}>{star(c, 18)}<span className="truncate">{c.name}</span>{c.n.waiting + c.n.inhouse + c.n.partner > 0 ? <b className="tabular-nums text-navy">{c.n.waiting + c.n.inhouse + c.n.partner}</b> : null}</button>)}</div>
            {tipOf && <div className="pointer-events-none absolute bottom-full left-2 z-20 mb-1 w-72 rounded-lg bg-navy px-3 py-2 text-xs leading-5 text-white shadow-lg" data-chip-tip><b>{tipOf.name}</b>{card(tipOf).map((l, i) => <div key={i} className="text-white/90">{l}</div>)}</div>}
          </div>}
        </div>
        <div className="hidden rounded-xl border bg-white p-3 lg:block">{panel}</div>
        {/* phone, list view: one card per customer, what needs a hand first */}
        <div className={`space-y-2 lg:hidden ${mode === "list" ? "" : "hidden"}`} data-site-cards>
          {customers.map((c) => <div key={c.key} className="rounded-xl border bg-white p-3" data-card={c.color}><button type="button" onClick={() => { setSel(c.key); setMode("map"); }} className="mb-2 flex w-full items-center gap-2 text-left">{star(c)}<span className="min-w-0 font-semibold text-navy">{c.name}</span></button>{five(c.n, c.key)}</div>)}
          {customers.length === 0 && <p className="rounded-xl border bg-white p-4 text-sm text-navy/60">{t.nothing}</p>}
        </div>
      </div>
      {/* phone, map view: the tapped customer's numbers and plants come up from the bottom */}
      {mode === "map" && site && <div className="fixed inset-x-0 bottom-0 z-30 max-h-[70vh] overflow-y-auto rounded-t-2xl border-t bg-white p-3 pb-[max(.75rem,env(safe-area-inset-bottom))] shadow-[0_-6px_20px_rgba(0,0,0,.18)] lg:hidden" data-sheet>{panel}</div>}
    </div>
  );
}
