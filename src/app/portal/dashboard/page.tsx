import Link from "next/link";
import { getLocale, getTranslations } from "next-intl/server";
import { currentContact } from "@/server/auth";
import { assetFacts, serviceActivity } from "@/server/asset-dashboard";
import { OTHER, bandLabel, facet, readFilter, shares, slotsOf, summarize, withFilter, FILTER_KEYS, type DashFilter, type FacetKey, type Row } from "@/lib/asset-dashboard";
import { Columns, Gauge, Ranked, Share, GREY_NONE, GREY_OTHER, SLOTS } from "@/components/DashCharts";
import { OrderStatusBadge } from "@/components/StatusBadge";

export const dynamic = "force-dynamic";
const BASE = "/portal/dashboard", LIST = "/portal/assets";
const STAGES = ["ACTIVE", "GROWTH", "DECLINE", "EOL", "NONE"];
// lifecycle is a state, so it wears the state colours (good / warning / critical), always beside its name in the legend
const STAGE_TONE: Record<string, string> = { ACTIVE: "#0aac23", GROWTH: "#257de0", DECLINE: "#fbb315", EOL: "#dc3c3d", NONE: GREY_NONE };

/**
 * 电气设备仪表盘 (朱总 2026-12-25: "做一个详细的中策的电气设备仪表盘，放入门户中"): the customer's own electrical equipment on
 * one page — how much there is and of what power, where it stands (plant, line), what it is (category, maker, series,
 * power band, voltage), how old its models are (the maker's lifecycle stage), what is with us for service, and how far
 * the ledger is confirmed. The chart follows the question (same day: "看比例的要用饼图，看对比的可以看柱状图，不要一种图形
 * 走到底"): what splits the whole — plant, category, maker, lifecycle, voltage — is a pie; what is compared — power
 * bands, power per plant, series, machines, months — is bars; one share of the whole is a ring. Every slice and bar is a
 * link: it narrows the whole board to those machines; the list behind the board is one tap away. The filters are in the
 * address, so a kept or shared link shows the same board.
 */
export default async function PortalDashboard({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const q = readFilter(await searchParams);
  const me = await currentContact();
  const [u, locale] = await Promise.all([getTranslations("ui"), getLocale()]);
  const { facts, plants } = await assetFacts(me.customerIds);
  const s = summarize(facts, q);
  const filtered = FILTER_KEYS.some((k) => q[k]);
  const act = await serviceActivity(me.customerIds, filtered ? new Set(s.ids) : undefined);
  const num = (n: number) => n.toLocaleString("en-US"), kwText = (kw: number) => (kw >= 1000 ? `${(kw / 1000).toLocaleString("en-US", { maximumFractionDigits: 1 })} MW` : `${num(Math.round(kw))} kW`);
  const pct = (n: number, of: number) => (of ? Math.round((n / of) * 100) : 0);
  const plantName = (k: string) => (k === "-" ? u("db_noPlant") : `${k} ${plants.get(k) ?? ""}`.trim());
  const none = (k: string) => (k === "-" ? u("db_unknown") : k);
  const say: Record<string, (k: string) => string> = { plant: plantName, cat: (k) => (u.has(`db_cat_${k}`) ? u(`db_cat_${k}`) : k), stage: (k) => u(`db_stage_${k}`), kw: (k) => `${bandLabel(Number(k))} kW`, volt: (k) => (k === "-" ? u("db_unknown") : `${k} V`), prio: (k) => u(`db_prio_${k}`), open: () => u("db_tileOpen"), check: () => u("db_kwToCheck", { n: s.kwToCheck }), brand: none, series: none, loc: none };
  const to = (patch: DashFilter) => withFilter(BASE, q, patch);
  const flip = (field: keyof DashFilter) => (key: string) => to({ [field]: q[field] === key ? undefined : key });
  const Card = ({ title, note, children, wide }: { title: string; note?: string; children: React.ReactNode; wide?: boolean }) => (
    <section className={`min-w-0 rounded-xl border bg-white p-3 ${wide ? "lg:col-span-2" : ""}`}><div className="mb-2 flex items-baseline justify-between gap-2"><h2 className="font-bold text-navy">{title}</h2>{note ? <span className="text-xs text-navy/60">{note}</span> : null}</div>{children}</section>);
  // 看比例 → 饼图: the chart keeps its own filter off, so a chosen slice is marked among the others; a colour stays with its part
  const Pie = ({ field, top = 7 }: { field: FacetKey; top?: number }) => {
    const here = facet(facts, q, field), rows = field === "stage" ? STAGES.map((k) => here.find((r) => r.key === k)).filter((r): r is Row => !!r) : here;
    const parts = shares(rows, top), slots = slotsOf(facet(facts, {}, field), parts.map((p) => p.key));
    const color = (key: string) => (field === "stage" ? STAGE_TONE[key] : key === "-" ? GREY_NONE : key === OTHER ? GREY_OTHER : SLOTS[slots.get(key) ?? 0]);
    return parts.length ? <Share parts={parts} field={field} color={color} label={(key) => (key === OTHER ? u("db_other", { n: here.filter((r) => r.key !== "-").length - top }) : say[field](key))} href={(key) => (key === OTHER ? null : flip(field)(key))} selected={q[field]} unit={u("db_units")} /> : <p className="py-2 text-sm text-navy/60">{u("db_nothing")}</p>;
  };
  const rowTip = (rows: Row[], k: string) => { const r = rows.find((x) => x.key === k); return r ? `${none(k)} · ${num(r.n)} ${u("db_units")}${r.kw > 0 ? ` · ${kwText(r.kw)}` : ""}` : k; };
  const byCode = (rows: Row[]) => [...rows].sort((a, b) => (a.key === "-" ? 1 : b.key === "-" ? -1 : a.key.localeCompare(b.key, "en", { numeric: true })));
  const plantShort = (k: string) => (k === "-" ? u("db_noPlantShort") : k);
  const tiles: { key: string; value: string; sub?: string; href?: string; warn?: boolean }[] = [
    { key: "Total", value: num(s.total), sub: filtered ? u("db_ofAll", { n: num(s.all) }) : undefined, href: withFilter(LIST, q, {}) },
    { key: "Power", value: kwText(s.kw), sub: u("db_powerSub", { n: num(s.kwKnown) }) },
    { key: "Sites", value: `${s.plants} / ${num(s.lines)}`, sub: u("db_sitesSub") },
    { key: "Open", value: num(s.open), sub: u("db_openSub", { n: act.open.length }), href: s.open ? to({ open: q.open ? undefined : "1" }) : undefined },
    { key: "Critical", value: num(s.critical), sub: u("db_criticalSub"), href: s.critical ? to({ prio: q.prio === "1" ? undefined : "1" }) : undefined },
    { key: "Aging", value: num(s.aging), sub: u("db_agingSub", { pct: pct(s.aging, s.total) }), href: s.aging ? to({ stage: q.stage === "EOL" ? undefined : "EOL" }) : undefined, warn: s.aging > 0 },
  ];
  const day = (d: Date) => new Intl.DateTimeFormat(locale, { dateStyle: "medium", timeZone: "Asia/Bangkok" }).format(d);
  return (
    <div className="space-y-3" data-wide data-dashboard>
      <div className="flex flex-wrap items-center gap-2">
        <Link href="/portal" className="inline-flex min-h-11 items-center rounded-lg border border-navy/45 bg-white px-3">←</Link>
        <div className="min-w-0 flex-1"><h1 className="text-lg font-bold text-navy">{u("db_title")}</h1><div className="truncate text-sm text-navy/70">{me.companies.map((c) => c.name).join(" · ")}</div></div>
        <Link href={withFilter(LIST, q, {})} className="rounded-lg border border-navy/45 bg-white px-3 py-2 text-sm font-semibold text-navy" data-to-list>{u("db_toList", { n: num(s.total) })} →</Link>
      </div>
      <nav className="flex flex-wrap gap-1.5 text-sm" data-plants>
        <Link href={to({ plant: undefined })} className={`rounded-full border px-3 py-1 ${!q.plant ? "border-navy bg-navy text-white" : "bg-white"}`}>{u("db_allPlants")}</Link>
        {summarize(facts, { ...q, plant: undefined }).byPlant.map((r) => <Link key={r.key} href={to({ plant: r.key })} className={`rounded-full border px-3 py-1 ${q.plant === r.key ? "border-navy bg-navy text-white" : "bg-white"}`}>{plantName(r.key)} <span className="tabular-nums opacity-70">{num(r.n)}</span></Link>)}
      </nav>
      {filtered && <div className="flex flex-wrap items-center gap-1.5 text-sm" data-filters><span className="text-navy/65">{u("db_filtered")}</span>
        {FILTER_KEYS.filter((k) => q[k]).map((k) => <Link key={k} href={to({ [k]: undefined })} className="rounded-full border border-blue bg-[#EAF0FB] px-2.5 py-0.5 text-blue">{say[k](q[k]!)} ×</Link>)}
        <Link href={BASE} className="ml-1 text-blue underline">{u("db_clear")}</Link></div>}
      <div className="grid grid-cols-2 gap-2 md:grid-cols-3 xl:grid-cols-6" data-tiles>
        {tiles.map((t) => { const body = <><div className="text-xs text-navy/65">{u(`db_tile${t.key}`)}</div><div className={`mt-0.5 text-2xl font-bold tabular-nums ${t.warn ? "text-[#B8452F]" : "text-navy"}`}>{t.value}</div>{t.sub ? <div className="mt-0.5 truncate text-xs text-navy/60">{t.sub}</div> : null}</>;
          return t.href ? <Link key={t.key} href={t.href} className="rounded-xl border bg-white p-3 hover:border-blue" data-tile={t.key}>{body}</Link> : <div key={t.key} className="rounded-xl border bg-white p-3" data-tile={t.key}>{body}</div>; })}
      </div>
      <div className="grid gap-3 lg:grid-cols-2 xl:grid-cols-3">
        {/* 占比 — 饼图 */}
        <Card title={u("db_byPlant")} note={u("db_shareNote")}><Pie field="plant" top={8} /></Card>
        <Card title={u("db_byCat")} note={u("db_shareNote")}><Pie field="cat" top={6} /></Card>
        <Card title={u("db_byBrand")} note={u("db_shareNote")}><Pie field="brand" /></Card>
        <Card title={u("db_byStage")} note={u("db_stageNote")}><Pie field="stage" /></Card>
        <Card title={u("db_byVolt")} note={u("db_shareNote")}><Pie field="volt" top={6} /></Card>
        {/* 对比 — 柱状图 */}
        <Card title={u("db_byKw")} note={u("db_kwAxis")}>
          <Columns field="kw" rows={s.bands} label={(k) => bandLabel(Number(k))} href={flip("kw")} selected={q.kw} tip={(k) => `${bandLabel(Number(k))} kW`} />
          {s.kwToCheck > 0 && <div className="text-right text-xs"><Link href={to({ check: q.check ? undefined : "1" })} className="text-[#B8452F] underline" data-kw-check>{u("db_kwToCheck", { n: s.kwToCheck })}</Link></div>}
        </Card>
        <Card title={u("db_powerByPlant")} note={u("db_powerByPlantNote")}><Columns field="plantKw" rows={byCode(s.byPlant)} size={(r) => r.kw ?? 0} value={(r) => kwText(r.kw ?? 0)} label={plantShort} href={flip("plant")} tip={plantName} /></Card>
        <Card title={u("db_bySeries")} note={u("db_top", { n: 12 })}><Ranked field="series" rows={s.bySeries} label={none} href={flip("series")} selected={q.series} tip={(k) => rowTip(s.bySeries, k)} empty={u("db_nothing")} /></Card>
        <Card title={u("db_byLine")} note={u("db_top", { n: 15 })}><Ranked field="loc" rows={s.byLine} label={none} href={flip("loc")} selected={q.loc} tip={(k) => rowTip(s.byLine, k)} empty={u("db_nothing")} /></Card>
        {s.agingSeries.length > 0 && <Card title={u("db_agingSeries")} note={u("db_top", { n: 10 })}><Ranked field="agingSeries" rows={s.agingSeries} label={none} href={(k) => to({ series: k, stage: undefined })} tone="#dc3c3d" tip={(k) => rowTip(s.agingSeries, k)} empty={u("db_nothing")} /></Card>}
        {s.critical > 0 && <Card title={u("db_criticalByPlant")} note={u("db_criticalSub")}><Columns field="critical" rows={byCode(s.criticalByPlant)} label={plantShort} href={(k) => to({ plant: k, prio: "1" })} tip={plantName} /></Card>}
        {s.byLoad.length > 0 && <Card title={u("db_byLoad")} note={u("db_top", { n: 10 })}><Ranked field="load" rows={s.byLoad} label={none} href={() => to({})} tip={(k) => rowTip(s.byLoad, k)} empty={u("db_nothing")} /></Card>}
        <Card title={u("db_service")} note={u("db_serviceNote")} wide>
          <div className="grid gap-4 md:grid-cols-2">
            <div className="min-w-0"><div className="mb-1 text-xs text-navy/65">{u("db_requests12")}</div><Columns field="months" rows={act.months} label={(k) => k.slice(5)} tip={(k) => k} /></div>
            <div className="min-w-0"><div className="mb-1 text-xs text-navy/65">{u("db_openOrders", { n: act.open.length })}</div>
              <ul className="max-h-44 divide-y divide-hair overflow-y-auto text-sm" data-open-orders>{act.open.slice(0, 30).map((o) => <li key={o.no}><Link href={`/portal/orders/${o.no}`} className="flex items-center gap-2 py-1.5 hover:bg-[#F4F7FB]"><span className="font-mono text-blue">{o.no}</span><span className="min-w-0 flex-1 truncate text-navy/70">{day(o.reportedAt)} · {o.assets.length} · {o.assets[0]?.asset.location ?? o.reportedSymptom ?? ""}</span><OrderStatusBadge status={o.status} /></Link></li>)}
                {act.open.length === 0 && <li className="py-2 text-navy/60">{u("db_noOpen")}</li>}</ul></div>
          </div>
        </Card>
        {/* 单个比例 — 环 */}
        <Card title={u("db_quality")} note={u("db_qualityNote")}>
          <div className="grid grid-cols-3 gap-x-2 gap-y-3 sm:grid-cols-5 lg:grid-cols-3 2xl:grid-cols-5" data-quality>
            {([["db_qPlate", s.plate], ["db_qPhoto", s.photo], ["db_qPower", s.kwKnown], ["db_qPlace", s.placed], ["db_qStage", s.staged]] as const).map(([key, n]) => <Gauge key={key} share={s.total ? n / s.total : 0} label={u(key)} note={`${num(n)} / ${num(s.total)}`} />)}
          </div>
        </Card>
      </div>
      <p className="text-xs text-navy/55">{u("db_foot", { date: day(new Date()) })}</p>
    </div>
  );
}
