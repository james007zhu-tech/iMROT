import Link from "next/link";
import { redirect } from "next/navigation";
import { getLocale, getTranslations } from "next-intl/server";
import { currentEmployee } from "@/server/auth";
import { prisma } from "@/lib/db";
import { hasRole } from "@/lib/caps";
import { guarded } from "@/lib/action-result";
import { listDashboards, renderDashboard } from "@/server/dashboards";
import { MAP_STATES, importCoords, mapData, mayMap, mayPartnerLayer, periodOf, devices } from "@/server/customer-map";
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
export default async function DashboardHome({ searchParams }: { searchParams: Promise<{ id?: string; tab?: string; sales?: string; type?: string; period?: string; from?: string; to?: string; active?: string; ok?: string; error?: string }> }) {
  const q = await searchParams;
  if (q.id) redirect(`/dashboard/${q.id}`);
  const me = await currentEmployee();
  if (!mayMap(me)) redirect("/no-access?roles=MD");
  const locale = (await getLocale()) as "th" | "zh" | "en";
  const [t, u, os] = await Promise.all([getTranslations("common"), getTranslations("ui"), getTranslations("orderStatus")]);
  const tabs = <nav className="flex gap-1 text-sm">{(["map", "ops"] as const).map((k) => <a key={k} href={k === "map" ? "/dashboard" : "/dashboard?tab=ops"} data-tab={k} className={`rounded-full border px-3 py-1 ${(q.tab === "ops" ? "ops" : "map") === k ? "border-navy bg-navy text-white" : "bg-white"}`}>{u(k === "map" ? "cmTabMap" : "cmTabOps")}</a>)}</nav>;
  if (q.tab === "ops") {
    const [list, { widgets }] = await Promise.all([listDashboards(), renderDashboard("default", me)]);
    // 经营概览: status codes read in the person's language
    const shown = widgets.map((w) => (w.metric === "orders_by_status" ? { ...w, data: { ...w.data, labels: w.data.labels.map((l) => (os.has(l) ? os(l) : l)) } } : w));
    return (
      <div className="space-y-4">
        <div className="flex flex-wrap items-center gap-2"><h1 className="text-2xl font-bold text-navy">{t("dashboard")}</h1>{tabs}
          <nav className="ml-2 flex flex-wrap gap-1 text-sm">{list.map((d) => <Link key={d.id} href={`/dashboard/${d.id}`} className="rounded-full border px-3 py-1 hover:bg-white">{d.name}</Link>)}</nav>
          <div className="ml-auto w-full md:w-auto"><DashboardBuilder /></div></div>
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
      <div className="flex flex-wrap items-center gap-2"><h1 className="text-2xl font-bold text-navy">{u("cmTitle")}</h1>{tabs}</div>
      <Flash ok={q.ok?.startsWith("COORDS:") ? u("cmImported2", { n: q.ok.split(":")[1], p: q.ok.split(":")[2], unknown: q.ok.split(":")[3], kept: q.ok.split(":")[4], noPlant: q.ok.split(":")[5] }) : q.ok} error={q.error} />
      <div className="grid grid-cols-5 gap-2" data-totals>{MAP_STATES.map((k) => <a key={k} href={`/dashboard/devices?state=${k}${base ? `&${base}` : ""}`} data-total={k} className="rounded-xl border bg-white px-2 py-2.5 text-center hover:border-blue"><div className="text-2xl font-bold tabular-nums text-navy">{data.totals[k]}</div><div className="text-xs text-navy/70">{lab[k]}</div></a>)}</div>
      <form className="flex flex-wrap items-center gap-2 text-sm" data-filters>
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
        {hasRole(me, "MD") && <form action={imp} className="mt-3 flex flex-wrap items-center gap-2 border-t border-hair pt-3"><span className="font-semibold">{u("cmImport")}</span><input type="file" name="csv" accept=".csv,text/csv" required className="text-sm" /><button className="rounded-md border px-3 py-1.5">{u("cmImportGo")}</button><span className="w-full text-xs text-navy/60">{u("cmImportSay")}</span></form>}
      </details>
    </div>
  );
}
