import Link from "next/link";
import { getLocale, getTranslations } from "next-intl/server";
import { currentContact } from "@/server/auth";
import { assetFacts, serviceActivity } from "@/server/asset-dashboard";
import { bandLabel, readFilter, summarize, withFilter, FILTER_KEYS, type DashFilter, type Row } from "@/lib/asset-dashboard";
import { OrderStatusBadge } from "@/components/StatusBadge";

export const dynamic = "force-dynamic";
const BASE = "/portal/dashboard", LIST = "/portal/assets";
const STAGE_TONE: Record<string, string> = { ACTIVE: "#2E9E62", GROWTH: "#3B6FD4", DECLINE: "#E0A23A", EOL: "#C8503C", NONE: "#C5CEDB" };

/**
 * 电气设备仪表盘 (朱总 2026-12-25: "做一个详细的中策的电气设备仪表盘，放入门户中"): the customer's own electrical equipment on
 * one page — how much there is and of what power, where it stands (plant, line), what it is (category, maker, series,
 * power band, voltage), how old its models are (the maker's lifecycle stage), what is with us for service, and how far
 * the ledger is confirmed. Every bar is a link: it narrows the whole board to those machines; the list behind the
 * board is one tap away. The filters are in the address, so a kept or shared link shows the same board.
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
  const say: Record<string, (k: string) => string> = { plant: plantName, cat: (k) => (u.has(`db_cat_${k}`) ? u(`db_cat_${k}`) : k), stage: (k) => u(`db_stage_${k}`), kw: (k) => `${bandLabel(Number(k))} kW`, volt: (k) => `${none(k)} V`, prio: (k) => u(`db_prio_${k}`), open: () => u("db_tileOpen"), check: () => u("db_kwToCheck", { n: s.kwToCheck }), brand: none, series: none, loc: none };
  const to = (patch: DashFilter) => withFilter(BASE, q, patch);
  const Card = ({ title, note, children, wide }: { title: string; note?: string; children: React.ReactNode; wide?: boolean }) => (
    <section className={`min-w-0 rounded-xl border bg-white p-3 ${wide ? "lg:col-span-2" : ""}`}><div className="mb-2 flex items-baseline justify-between gap-2"><h2 className="font-bold text-navy">{title}</h2>{note ? <span className="text-xs text-navy/60">{note}</span> : null}</div>{children}</section>);
  const Bars = ({ rows, field, label, power = true }: { rows: Row[]; field: keyof DashFilter; label: (k: string) => string; power?: boolean }) => { const max = Math.max(1, ...rows.map((r) => r.n)); return (
    <ul data-bars={field}>{rows.map((r) => (
      <li key={r.key}><Link href={to({ [field]: q[field] === r.key ? undefined : r.key })} className={`grid grid-cols-[minmax(0,10rem)_1fr_auto] items-center gap-2 rounded px-1 py-1 text-sm hover:bg-[#F4F7FB] ${q[field] === r.key ? "bg-[#EAF0FB] font-semibold" : ""}`} data-bar={r.key}>
        <span className="truncate" title={label(r.key)}>{label(r.key)}</span>
        <span className="h-2.5 rounded-full bg-[#E8EEF7]"><span className="block h-2.5 rounded-full bg-blue" style={{ width: `${Math.max(2, (r.n / max) * 100)}%` }} /></span>
        <span className="whitespace-nowrap text-right tabular-nums">{num(r.n)}{power && r.kw > 0 ? <span className="ml-1.5 text-xs text-navy/55">{kwText(r.kw)}</span> : null}</span>
      </Link></li>))}
      {rows.length === 0 && <li className="py-2 text-sm text-navy/60">{u("db_nothing")}</li>}</ul>); };
  const Cols = ({ rows, label, href, tone = "bg-blue" }: { rows: { key: string; n: number }[]; label: (k: string) => string; href?: (k: string) => string; tone?: string }) => { const max = Math.max(1, ...rows.map((r) => r.n)); return (
    <div className="flex h-36 items-end gap-1 sm:gap-1.5" data-cols>{rows.map((r) => { const body = <><span className="text-[11px] tabular-nums text-navy/75">{r.n ? num(r.n) : ""}</span><span className={`w-full rounded-t ${tone}`} style={{ height: `${r.n ? Math.max(3, (r.n / max) * 100) : 0}%` }} /><span className="mt-1 w-full overflow-hidden whitespace-nowrap text-center text-[10px] text-navy/65 sm:text-[11px]">{label(r.key)}</span></>; const cls = "flex h-full min-w-0 flex-1 flex-col items-center justify-end";
      return href ? <Link key={r.key} href={href(r.key)} className={`${cls} hover:opacity-80`} data-col={r.key}>{body}</Link> : <div key={r.key} className={cls} data-col={r.key}>{body}</div>; })}</div>); };
  const Meter = ({ label, n }: { label: string; n: number }) => (<div className="py-1 text-sm"><div className="flex justify-between"><span>{label}</span><span className="tabular-nums">{pct(n, s.total)}% <span className="text-xs text-navy/55">{num(n)} / {num(s.total)}</span></span></div><div className="mt-1 h-2 rounded-full bg-[#E8EEF7]"><div className="h-2 rounded-full bg-[#2E9E62]" style={{ width: `${pct(n, s.total)}%` }} /></div></div>);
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
        <Card title={u("db_byPlant")} note={u("db_unitsAndPower")}><Bars rows={s.byPlant} field="plant" label={plantName} /></Card>
        <Card title={u("db_byCat")} note={u("db_unitsAndPower")}><Bars rows={s.byCat} field="cat" label={say.cat} /></Card>
        <Card title={u("db_byKw")} note={s.kwToCheck ? undefined : u("db_kwNote", { n: num(s.kwKnown) })}>
          <Cols rows={s.bands} label={(k) => bandLabel(Number(k))} href={(k) => to({ kw: q.kw === k ? undefined : k })} />
          <div className="mt-2 flex flex-wrap items-center justify-between gap-2 text-xs text-navy/60"><span>{u("db_kwAxis")}</span>{s.kwToCheck > 0 && <Link href={to({ check: q.check ? undefined : "1" })} className="text-[#B8452F] underline" data-kw-check>{u("db_kwToCheck", { n: s.kwToCheck })}</Link>}</div>
        </Card>
        <Card title={u("db_byBrand")} note={u("db_top", { n: 12 })}><Bars rows={s.byBrand} field="brand" label={none} /></Card>
        <Card title={u("db_bySeries")} note={u("db_top", { n: 12 })}><Bars rows={s.bySeries} field="series" label={none} /></Card>
        <Card title={u("db_byStage")} note={u("db_stageNote")}>
          <div className="flex h-4 overflow-hidden rounded-full" data-stage-bar>{s.stages.filter((r) => r.n).map((r) => <span key={r.key} title={`${say.stage(r.key)} ${num(r.n)}`} style={{ width: `${(r.n / Math.max(1, s.total)) * 100}%`, background: STAGE_TONE[r.key] }} />)}</div>
          <ul className="mt-2 grid grid-cols-1 gap-x-3 text-sm sm:grid-cols-2">{s.stages.map((r) => <li key={r.key}><Link href={to({ stage: q.stage === r.key ? undefined : r.key })} className={`flex items-center gap-2 rounded px-1 py-1 hover:bg-[#F4F7FB] ${q.stage === r.key ? "bg-[#EAF0FB] font-semibold" : ""}`} data-stage={r.key}><span className="h-2.5 w-2.5 shrink-0 rounded-full" style={{ background: STAGE_TONE[r.key] }} /><span className="min-w-0 flex-1 truncate">{say.stage(r.key)}</span><span className="tabular-nums">{num(r.n)}</span><span className="w-9 text-right text-xs tabular-nums text-navy/55">{pct(r.n, s.total)}%</span></Link></li>)}</ul>
          {s.agingSeries.length > 0 && <><div className="mt-3 text-xs font-semibold text-[#B8452F]">{u("db_agingSeries")}</div><Bars rows={s.agingSeries} field="series" label={none} power={false} /></>}
        </Card>
        <Card title={u("db_byLine")} note={u("db_top", { n: 15 })}><Bars rows={s.byLine} field="loc" label={none} /></Card>
        <Card title={u("db_byVolt")}><Bars rows={s.byVolt} field="volt" label={(k) => `${none(k)} V`} power={false} /></Card>
        {s.byLoad.length > 0 && <Card title={u("db_byLoad")} note={u("db_top", { n: 10 })}><ul className="text-sm" data-load>{s.byLoad.map((r) => <li key={r.key} className="flex justify-between gap-2 border-b border-hair py-1"><span className="truncate">{r.key}</span><span className="tabular-nums">{num(r.n)}{r.kw > 0 ? <span className="ml-1.5 text-xs text-navy/55">{kwText(r.kw)}</span> : null}</span></li>)}</ul></Card>}
        {s.critical > 0 && <Card title={u("db_criticalByPlant")} note={u("db_criticalSub")}><Bars rows={s.criticalByPlant} field="plant" label={plantName} /></Card>}
        <Card title={u("db_service")} note={u("db_serviceNote")} wide>
          <div className="grid gap-4 md:grid-cols-2">
            <div className="min-w-0"><div className="mb-1 text-xs text-navy/65">{u("db_requests12")}</div><Cols rows={act.months} label={(k) => k.slice(5)} tone="bg-[#3B6FD4]" /></div>
            <div className="min-w-0"><div className="mb-1 text-xs text-navy/65">{u("db_openOrders", { n: act.open.length })}</div>
              <ul className="max-h-44 divide-y divide-hair overflow-y-auto text-sm" data-open-orders>{act.open.slice(0, 30).map((o) => <li key={o.no}><Link href={`/portal/orders/${o.no}`} className="flex items-center gap-2 py-1.5 hover:bg-[#F4F7FB]"><span className="font-mono text-blue">{o.no}</span><span className="min-w-0 flex-1 truncate text-navy/70">{day(o.reportedAt)} · {o.assets.length} · {o.assets[0]?.asset.location ?? o.reportedSymptom ?? ""}</span><OrderStatusBadge status={o.status} /></Link></li>)}
                {act.open.length === 0 && <li className="py-2 text-navy/60">{u("db_noOpen")}</li>}</ul></div>
          </div>
        </Card>
        <Card title={u("db_quality")} note={u("db_qualityNote")}>
          <Meter label={u("db_qPlate")} n={s.plate} /><Meter label={u("db_qPhoto")} n={s.photo} /><Meter label={u("db_qPower")} n={s.kwKnown} /><Meter label={u("db_qPlace")} n={s.placed} /><Meter label={u("db_qStage")} n={s.staged} />
        </Card>
      </div>
      <p className="text-xs text-navy/55">{u("db_foot", { date: day(new Date()) })}</p>
    </div>
  );
}
