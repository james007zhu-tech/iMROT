import Link from "next/link";
import { redirect } from "next/navigation";
import { getLocale, getTranslations } from "next-intl/server";
import { currentContact, signOutContact } from "@/server/auth";
import { prisma } from "@/lib/db";
import { OrderStatusBadge } from "@/components/StatusBadge";
import { ScanButton } from "@/components/ScanButton";
import { myRequests } from "@/server/portal-desk";

export const dynamic = "force-dynamic";

/**
 * Portal home. A purchaser may act for more than one company (鼎亨 + 泰鼎立, 朱总 2026-12-02): the orders of all of them
 * are here, each saying whose it is. The machines are a page of their own with a search — a customer may have hundreds.
 */
export default async function PortalHome() {
  const me = await currentContact();
  const [t, u, locale] = await Promise.all([getTranslations("common"), getTranslations("ui"), getLocale()]);
  const [orders, assetCount, requests] = await Promise.all([
    prisma.serviceOrder.findMany({ where: { customerId: { in: me.customerIds } }, orderBy: { reportedAt: "desc" }, take: 20, include: { assets: { include: { asset: { select: { code: true, location: true } } } } } }),
    prisma.asset.count({ where: { customerId: { in: me.customerIds }, status: { not: "RETIRED" } } }),
    myRequests(me),
  ]);
  const open = requests.filter((r) => ["NEW", "PICKUP_SET", "RECEIVED", "IN_HAND"].includes(r.status));
  const fmt = (d: Date) => new Intl.DateTimeFormat(locale, { dateStyle: "medium" }).format(d);
  const many = me.companies.length > 1, short = (id: string | null) => { const c = me.companies.find((x) => x.id === id); return c ? c.shortName || c.name.split(/\s+/).slice(0, 2).join(" ") : ""; };
  async function out() { "use server"; await signOutContact(); redirect("/portal/door"); }
  return (
    <div className="space-y-4">
      {me.admin && <p className="rounded-lg border border-[#E8B15A] bg-[#FFF7E8] p-3 text-sm text-[#7A4300]" data-admin-banner>{u("doorAdminBanner", { company: me.customer.name })}</p>}
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">{me.companies.map((c) => <div key={c.id} className="font-bold">{c.name}</div>)}<div className="text-sm text-navy/70">{me.name}{me.portalLogin ? <span className="ml-2 font-mono">{me.portalLogin}</span> : null}</div></div>
        <form action={out}><button className="whitespace-nowrap text-sm text-blue">{t("signOut")}</button></form>
      </div>
      <Link href="/portal/repair" className="block rounded-lg bg-blue py-4 text-center text-lg font-bold text-white">{t("reportIssue")}<span className="block text-sm font-normal opacity-90">{u("homeRepairSub")}</span></Link>
      <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">{(["RFQ", "LIST", "PO"] as const).map((k) => <Link key={k} href={`/portal/send?k=${k}`} className="block rounded-lg border border-navy/45 bg-white px-3 py-3 text-center font-semibold text-navy">{u(`topic_${k === "LIST" ? "REPAIR_LIST" : k}`)}<span className="block text-xs font-normal text-navy/70">{u(`homeSub_${k}`)}</span></Link>)}</div>
      <ScanButton label={t("scanQr")} />
      {assetCount > 0 && <Link href="/portal/dashboard" className="flex items-center justify-between gap-3 rounded-xl border border-blue bg-[#F2F6FE] p-4" data-dashboard-link><span className="min-w-0"><span className="block font-bold text-navy">{u("portalDashboard")}</span><span className="block truncate text-sm text-navy/70">{u("portalDashboardSub")}</span></span><span className="text-blue">→</span></Link>}
      <Link href="/portal/assets" className="flex items-center justify-between rounded-xl border bg-white p-4"><span className="font-bold text-navy">{u("portalMyAssets")}</span><span className="text-sm text-navy/70">{u("portalAssetCount", { n: assetCount })} →</span></Link>
      {open.length > 0 && (
        <section>
          <h2 className="mb-2 font-bold text-navy">{u("homeOpen")}</h2>
          <ul className="space-y-2">{open.map((r) => <li key={r.id}><Link href={`/portal/requests/${r.id}`} className="block rounded-xl border bg-white p-4"><div className="flex items-center justify-between gap-2"><span className="font-semibold">{r.kind === "REPAIR" ? u("reqRepair") : u(`topic_${r.topic ?? "OTHER"}`)} <span className="font-mono text-sm text-navy/65">{r.refNo || `#${r.id.slice(-6).toUpperCase()}`}</span></span><span className="whitespace-nowrap rounded-full bg-[#E6EFFB] px-2 py-0.5 text-xs font-semibold text-[#0F4C9C]">{u(`reqStatus_${r.status}`)}</span></div><div className="text-sm text-navy/70">{many ? `${short(r.customerId)} · ` : ""}{fmt(r.at)}{Array.isArray(r.machines) ? ` · ${u("portalAssetCount", { n: (r.machines as object[]).length })}` : ""}</div>{r.orderNo ? <div className="font-mono text-sm text-blue">{r.orderNo}</div> : null}{r.reply ? <div className="truncate text-sm font-semibold">{r.reply}</div> : r.note ? <div className="truncate text-sm text-navy/80">{r.note}</div> : null}</Link></li>)}</ul>
        </section>
      )}
      <section>
        <h2 className="mb-2 font-bold text-navy">{t("serviceOrders")}</h2>
        <ul className="space-y-2">{orders.map((o) => <li key={o.id}><Link href={`/portal/orders/${o.no}`} className="block rounded-xl border bg-white p-4"><div className="flex items-center justify-between gap-2"><span className="font-mono">{o.no}</span>{many && <span className="truncate text-xs text-navy/65">{short(o.customerId)}</span>}<OrderStatusBadge status={o.status} /></div><div className="text-sm text-navy/70">{o.assets.map((a) => a.asset.code).join(", ")} · {fmt(o.reportedAt)}</div>{o.reportedSymptom && <div className="truncate text-sm font-semibold text-fault">{o.reportedSymptom}</div>}</Link></li>)}{orders.length === 0 && <li className="text-sm text-navy/70">{t("none")}</li>}</ul>
      </section>
    </div>
  );
}
