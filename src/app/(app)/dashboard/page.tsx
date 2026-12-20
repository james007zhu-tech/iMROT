import Link from "next/link";
import { redirect } from "next/navigation";
import { getLocale, getTranslations } from "next-intl/server";
import { currentEmployee } from "@/server/auth";
import { prisma } from "@/lib/db";
import { hasRole } from "@/lib/caps";
import { guarded } from "@/lib/action-result";
import { listDashboards, renderDashboard } from "@/server/dashboards";
import { MAP_STATES, importCoords, mapData, mayMap, mayPartnerLayer, periodOf, devices } from "@/server/customer-map";
import { deviceBoard, mayOps, opsBoard } from "@/server/boards";
import { lockOps, opsUnlocked, unlockOps } from "@/server/auth";
import { BarChart, Donut } from "@/components/charts";
import { DashboardBuilder } from "@/components/DashboardBuilder";
import { DashboardGrid as Grid } from "@/components/DashboardGrid";
import { CustomerMapBoard } from "@/components/CustomerMapBoard";
import { Flash } from "@/components/Flash";

export const dynamic = "force-dynamic";
const TYPES = ["VFD", "MOTOR", "PLC", "PANEL", "DRIVE_TRAIN", "SENSOR", "OTHER"] as const;
const STEPS = ["RECEIVED", "ASSIGNED", "DIAGNOSING", "QUOTE_PENDING", "DECLINED", "IN_PROGRESS", "ACCEPTANCE_PENDING", "ACCEPTED", "INVOICED"] as const;

/**
 * 看板 = 客户地图 (开发说明 §13, 朱总 2026-12-19). The map is the board; the business charts moved to the 经营概览 tab.
 * Filters live in the address, so a view can be kept and passed on.
 */
export default async function DashboardHome({ searchParams }: { searchParams: Promise<{ id?: string; tab?: string; customer?: string; sales?: string; type?: string; period?: string; from?: string; to?: string; active?: string; ok?: string; error?: string }> }) {
  const q = await searchParams;
  if (q.id) redirect(`/dashboard/${q.id}`);
  const me = await currentEmployee();
  if (!mayMap(me)) redirect("/no-access?roles=MD");
  const locale = (await getLocale()) as "th" | "zh" | "en";
  const [t, u, os] = await Promise.all([getTranslations("common"), getTranslations("ui"), getTranslations("orderStatus")]);
  const tab = q.tab === "ops" ? "ops" : q.tab === "devices" ? "devices" : "customers";
  const head = (
    <div className="flex flex-wrap items-center gap-x-3 gap-y-2"><h1 className="text-2xl font-bold text-navy">{u("bdTitle")}</h1>
      <nav className="flex gap-1 text-sm" data-board-tabs>{(["customers", "devices", "ops"] as const).map((k) => <a key={k} href={k === "customers" ? "/dashboard" : `/dashboard?tab=${k}`} data-tab={k} className={`rounded-full border px-3 py-1 ${tab === k ? "border-navy bg-navy text-white" : "bg-white"}`}>{u(`bdTab_${k}`)}</a>)}</nav></div>);
  const tile = (label: string, value: number | string, unit?: string, sub?: string) => <div className="rounded-xl border bg-white px-3 py-3 text-center"><div className="text-2xl font-bold tabular-nums text-navy">{typeof value === "number" ? value.toLocaleString("en-US") : value}{unit ? <span className="ml-1 text-sm font-normal text-navy/60">{unit}</span> : null}</div><div className="text-xs text-navy/70">{label}</div>{sub ? <div className="text-[11px] text-navy/50">{sub}</div> : null}</div>;
  const box = (title: string, body: React.ReactNode, wide = false) => <section className={`rounded-xl border bg-white p-3 ${wide ? "lg:col-span-2" : ""}`}><h2 className="mb-2 text-sm font-semibold text-navy">{title}</h2>{body}</section>;
  const series = (m: Map<string, number>, name: (k: string) => string) => { const e = [...m.entries()].sort((x, y) => y[1] - x[1]); return { labels: e.map((x) => name(x[0])), values: e.map((x) => Math.round(x[1])) }; };

  // ── 设备看板: machines only — no money, no people, nothing of our suppliers (it may be shown outside) ──
  if (tab === "devices") {
    const d = await deviceBoard(me, q.customer || undefined);
    if (!d) redirect("/no-access?roles=MD");
    const st = await getTranslations("assetStatus");
    const R = d.repair;
    return (
      <div className="space-y-3" data-board="devices">
        {head}
        <form method="get" data-nodraft className="flex flex-wrap items-center gap-2 text-sm"><input type="hidden" name="tab" value="devices" />
          <select name="customer" defaultValue={d.one?.code ?? ""} className="max-w-full rounded-md border bg-white px-2 py-1.5 text-sm"><option value="">{u("bdAllCustomers")}</option>{d.customers.map((c) => <option key={c.code} value={c.code}>{c.name}</option>)}</select>
          <button className="rounded-md border border-navy bg-navy px-3 py-1.5 font-semibold text-white">{u("cmApply")}</button>{d.one ? <span className="font-semibold text-navy">{d.one.name}</span> : null}</form>
        <h2 className="rounded-lg bg-navy px-3 py-2 text-center text-base font-bold text-white">{u("bdDevAll")}</h2>
        <div className="grid grid-cols-2 gap-2 lg:grid-cols-4">{tile(u("bdDevTotal"), d.total)}{tile(u("bdDevInService"), d.inService)}{d.one ? tile(u("cm_plants"), d.byOwner.labels.filter((l) => l !== "—").length) : tile(u("bdDevCustomers"), d.customerCount)}{tile(u("bdDevAdded"), d.addedThisMonth)}</div>
        <div className="grid gap-3 lg:grid-cols-2">
          {box(u(d.one ? "bdDevByPlant" : "bdDevByCustomer"), <BarChart data={d.byOwner} height={240} />)}
          {box(u("bdDevByBrand"), <Donut data={d.byBrand} />)}
          {box(u("bdDevByType"), <Donut data={series(d.byType, (k) => (t.has(k) ? t(k) : k))} />)}
          {box(u("bdDevByStatus"), <Donut data={series(d.byStatus, (k) => (st.has(k) ? st(k) : k))} />)}
          {box(u("bdDevAddedPerMonth"), <BarChart data={d.addedPerMonth} height={240} />)}
        </div>
        <h2 className="rounded-lg bg-navy px-3 py-2 text-center text-base font-bold text-white">{u("bdRepair", { year: d.year })}</h2>
        <div className="grid grid-cols-2 gap-2 sm:grid-cols-4 lg:grid-cols-7">{tile(u("bdR_reported"), R.reported)}{tile(u("bdR_er"), R.er)}{tile(u("bdR_inth"), R.inth, undefined, d.old.inspections ? u("bdOldOf", { n: d.old.inspections }) : undefined)}{tile(u("bdR_quoted"), R.quoted)}{tile(u("bdR_rp"), R.rp, undefined, d.old.repairs ? u("bdOldOf", { n: d.old.repairs }) : undefined)}{tile(u("bdR_dn"), R.dn)}{tile(u("bdR_open"), R.open)}</div>
        <div className="grid gap-3 lg:grid-cols-2">
          {box(u("bdInspPerMonth", { year: d.year }), <BarChart data={d.inspectionsPerMonth} height={220} />)}
          {box(u("bdRepPerMonth", { year: d.year }), <BarChart data={d.repairsPerMonth} height={220} />)}
          {box(u("bdRepairByType"), <Donut data={series(d.repairsByType, (k) => (t.has(k) ? t(k) : k))} />)}
          {d.repairsByBrand.labels.length ? box(u("bdRepairByBrand"), <Donut data={d.repairsByBrand} />) : null}
          {d.repairsByCustomer?.labels.length ? box(u("bdRepairByCustomer"), <BarChart data={d.repairsByCustomer} height={240} />, true) : null}
        </div>
      </div>
    );
  }

  // ── 经营看板: inside only, and only after the password is typed again ──
  if (tab === "ops") {
    if (!mayOps(me)) return <div className="space-y-3" data-board="ops">{head}<p className="rounded-xl border bg-white p-4 text-sm text-navy/80" data-ops-denied>{u("bdOpsRoles")}</p></div>;
    async function unlock(f: FormData) { "use server"; const r = await unlockOps(String(f.get("password") ?? "")); redirect(r === "ok" ? "/dashboard?tab=ops" : `/dashboard?tab=ops&error=${r === "wait" ? "OPS_WAIT" : "OPS_WRONG"}`); }
    async function lock() { "use server"; await lockOps(); redirect("/dashboard?tab=ops"); }
    if (!(await opsUnlocked())) return (
      <div className="space-y-3" data-board="ops">{head}
        <form action={unlock} data-nodraft className="mx-auto mt-6 max-w-sm space-y-3 rounded-xl border bg-white p-5" data-ops-gate>
          <h2 className="text-base font-bold text-navy">{u("bdOpsGate")}</h2><p className="text-sm text-navy/70">{u("bdOpsGateSay")}</p>
          {q.error ? <p className="rounded-md bg-[#FDECEC] px-3 py-2 text-sm text-[#B42318]" data-ops-error>{u(q.error === "OPS_WAIT" ? "bdOpsWait" : "bdOpsWrong")}</p> : null}
          <input type="password" name="password" required autoComplete="current-password" className="w-full rounded-md border px-3 py-2.5 text-base" />
          <button className="w-full rounded-md border border-navy bg-navy px-3 py-2.5 font-semibold text-white">{u("bdOpsOpen")}</button>
        </form></div>);
    const [list, { widgets }, o] = await Promise.all([listDashboards(), renderDashboard("default", me), opsBoard(me)]);
    const shown = widgets.map((w) => (w.metric === "orders_by_status" ? { ...w, data: { ...w.data, labels: w.data.labels.map((l) => (os.has(l) ? os(l) : l)) } } : w));
    return (
      <div className="space-y-4" data-board="ops">
        <div className="flex flex-wrap items-center gap-2">{head}<form action={lock} data-nodraft className="ml-auto"><button className="rounded-md border bg-white px-3 py-1.5 text-sm" data-ops-lock>{u("bdOpsLock")}</button></form></div>
        {o && <>
          <h2 className="rounded-lg bg-navy px-3 py-2 text-center text-base font-bold text-white">{u("bdOpsCustomers")}</h2>
          <div className="grid grid-cols-2 gap-2 lg:grid-cols-4">{tile(u("bdOpsCustAll"), o.customers)}{tile(u("bdOpsCustSurveyed"), o.withAssets)}{tile(u("bdOpsCustMonth"), o.thisMonth)}{tile(u("bdOpsCustWeek"), o.thisWeek)}</div>
          <h2 className="rounded-lg bg-navy px-3 py-2 text-center text-base font-bold text-white">{u("bdOpsInvoicing", { year: o.year })}</h2>
          <div className="grid grid-cols-2 gap-2 lg:grid-cols-5">{tile(u("bdOpsInvoiced"), o.invoiced, "THB")}{o.quarters.map((v, i) => <div key={i}>{tile(`Q${i + 1}`, v, "THB")}</div>)}</div>
          {o.old.count ? <p className="text-xs text-navy/60" data-old-note>{u("bdOpsOld", { n: o.old.count, sum: o.old.sum.toLocaleString("en-US") })}</p> : null}
          <div className="grid gap-3 lg:grid-cols-2">{box(u("bdOpsPerMonth"), <BarChart data={o.perMonth} height={220} />)}{box(u("bdOpsByCustomer"), <Donut data={o.byCustomer} />)}{box(u("bdOpsBySales"), <Donut data={o.bySales} />)}{box(u("bdOpsByMode"), <Donut data={series(o.byMode, (k) => (u.has(`mode_${k}`) ? u(`mode_${k}`) : k))} />)}</div>
        </>}
        <h2 className="rounded-lg bg-navy px-3 py-2 text-center text-base font-bold text-white">{u("bdOpsCharts")}</h2>
        <div className="flex flex-wrap items-center gap-2"><nav className="flex flex-wrap gap-1 text-sm">{list.map((d) => <Link key={d.id} href={`/dashboard/${d.id}`} className="rounded-full border px-3 py-1 hover:bg-white">{d.name}</Link>)}</nav><div className="ml-auto w-full md:w-auto"><DashboardBuilder /></div></div>
        <Grid widgets={shown} locale={locale} />
      </div>
    );
  }
  const period = periodOf(q.period, q.from, q.to);
  const f = { salesId: q.sales || undefined, type: q.type || undefined, from: period.from, to: period.to };
  const [data, list, sales] = await Promise.all([mapData(me, f), devices(me, f), prisma.employee.findMany({ where: { active: true, OR: [{ role: "SALES" }, { extraRoles: { has: "SALES" } }] }, orderBy: { code: "asc" }, select: { id: true, name: true } })]);
  if (!data) redirect("/no-access?roles=MD");
  const shown = q.active === "1" ? data.customers.filter((c) => c.n.waiting + c.n.inhouse + c.n.partner > 0) : data.customers;
  const base = new URLSearchParams(Object.entries({ sales: q.sales, type: q.type, period: q.period, from: q.period === "custom" ? q.from : undefined, to: q.period === "custom" ? q.to : undefined }).filter(([, v]) => v) as [string, string][]).toString();
  const lab: Record<string, string> = Object.fromEntries([...MAP_STATES.map((k) => [k, u(`cm_${k}`)]), ...["waiting", "inhouse", "partner"].map((k) => [`s_${k}`, u(`cmS_${k}`)]), ...STEPS.map((k) => [`st_${k}`, os(k)]), ["st_PORTAL", u("cmPortal")],
    ...["days", "portal", "sales", "unrepaired", "openCustomer", "running", "nothing", "todo", "todoRule", "nothingLate", "listView", "mapView", "c_grey", "c_blue", "c_orange", "hollow", "partnerLayer", "partnerHolds", "top", "topLegend", "plants", "machines", "histPoint", "histLayer", "noPoint", "byPlant", "noPlant", "tray", "traySay"].map((k) => [k, u(`cm_${k}`)])]);
  if (data.type !== "VFD") lab.drives = u("cm_drivesOf", { type: t(data.type) });
  const row = (d: (typeof list)[number]) => ({ state: d.state, assetCode: d.assetCode, serial: d.serial, customerName: d.customerName, cust: `cust:${d.customerId}`, site: d.site, days: d.days, late: d.late, holder: d.holder, orderNo: d.orderNo, step: d.step });
  const now_ = list.filter((d) => d.state !== "done");
  async function imp(fd: FormData) {
    "use server";
    await guarded(async () => { const me = await currentEmployee(); const file = fd.get("csv"); if (!(file instanceof File) || !file.size || file.size > 2_000_000) throw new Error("COORDS_CSV_EMPTY"); const r = await importCoords({ actorCode: me.code, csv: await file.text() }); return { ok: `COORDS:${r.written}:${r.plantsWritten}:${r.unknown.length}:${r.kept.length}:${r.noPlant.length}`, to: "/dashboard" }; }, "/dashboard");
  }
  const sel = "rounded-md border bg-white px-2 py-1.5 text-sm";
  return (
    <div className="space-y-3">
      {head}
      <Flash ok={q.ok?.startsWith("COORDS:") ? u("cmImported2", { n: q.ok.split(":")[1], p: q.ok.split(":")[2], unknown: q.ok.split(":")[3], kept: q.ok.split(":")[4], noPlant: q.ok.split(":")[5] }) : q.ok} error={q.error} />
      <div className="grid grid-cols-5 gap-2" data-totals>{MAP_STATES.map((k) => <a key={k} href={`/dashboard/devices?state=${k}${base ? `&${base}` : ""}`} data-total={k} className="rounded-xl border bg-white px-2 py-2.5 text-center hover:border-blue"><div className="text-2xl font-bold tabular-nums text-navy">{data.totals[k]}</div><div className="text-xs text-navy/70">{lab[k]}</div></a>)}</div>
      <form method="get" data-nodraft className="flex flex-wrap items-center gap-2 text-sm" data-filters>
        <select name="sales" defaultValue={q.sales ?? ""} className={sel}><option value="">{u("cmAllSales")}</option>{sales.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}</select>
        <select name="type" defaultValue={q.type ?? ""} className={sel}><option value="">{u("cmAllTypes")}</option>{TYPES.map((k) => <option key={k} value={k}>{t(k)}</option>)}</select>
        <select name="period" defaultValue={period.key} className={sel}>{(["year", "quarter", "month"] as const).map((k) => <option key={k} value={k}>{u(`cmP_${k}`)}</option>)}</select>
        <label className="flex items-center gap-1.5"><input type="checkbox" name="active" value="1" defaultChecked={q.active === "1"} className="h-4 w-4" />{u("cmActiveOnly")}</label>
        <button className="rounded-md border border-navy bg-navy px-3 py-1.5 font-semibold text-white">{u("cmApply")}</button>
        <span className="text-xs text-navy/60">{u("cmPeriodSay")}</span>
      </form>
      <CustomerMapBoard customers={shown.map((c) => ({ key: c.key, code: c.code, name: c.name, nameLocal: c.nameLocal, address: c.address, sales: c.sales, lat: c.lat, lng: c.lng, hollow: c.hollow, historical: c.historical, machines: c.machines, plantCount: c.plantCount, rank: c.rank, n: c.n, unrepaired: c.unrepaired, late: c.late, color: c.color,
          plants: c.plants.map((p) => ({ key: p.key, name: p.plantName, lat: p.lat, lng: p.lng, hollow: p.hollow, n: p.n, late: p.late })) }))}
        rows={now_.map(row)} todo={data.todo.map(row)} partners={data.partners} t={lab} base={base} showPartners={mayPartnerLayer(me)} />
      <details className="rounded-xl border bg-white p-3 text-sm" data-unlocated>
        <summary className="cursor-pointer font-semibold">{u("cmUnlocated2", { n: data.unlocated.length, h: data.historical.length, m: data.rough.length })}</summary>
        <p className="mt-1 text-xs text-navy/65">{u("cmUnlocatedSay")}</p>
        <ul className="mt-2 divide-y divide-hair">{[...data.unlocated, ...data.historical, ...data.rough].map((c) => <li key={c.key} className="flex flex-wrap items-baseline gap-2 py-1.5"><Link href={`/customers/${c.code}#location`} className="text-blue hover:underline">{c.name}</Link><span className="text-xs text-navy/60">{u(c.located === "NONE" ? "cmNoPoint" : c.historical ? "cm_histPoint" : "cmLowPoint")}</span><span className="ml-auto text-xs tabular-nums text-navy/70">{u("cm_machines")} {c.machines} · {u("cmBusy")} {c.n.waiting + c.n.inhouse + c.n.partner}</span></li>)}</ul>
        {hasRole(me, "MD") && <form action={imp} data-nodraft className="mt-3 flex flex-wrap items-center gap-2 border-t border-hair pt-3"><span className="font-semibold">{u("cmImport")}</span><input type="file" name="csv" accept=".csv,text/csv" required className="text-sm" /><button className="rounded-md border px-3 py-1.5">{u("cmImportGo")}</button><span className="w-full text-xs text-navy/60">{u("cmImportSay")}</span></form>}
      </details>
    </div>
  );
}
