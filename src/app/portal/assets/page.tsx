import Link from "next/link";
import { getTranslations } from "next-intl/server";
import { currentContact } from "@/server/auth";
import { prisma } from "@/lib/db";
import { AssetStatusBadge } from "@/components/StatusBadge";
import { assetFacts } from "@/server/asset-dashboard";
import { FILTER_KEYS, bandLabel, readFilter, summarize, withFilter } from "@/lib/asset-dashboard";

export const dynamic = "force-dynamic";
const SHOWN = 50;

/** 我的设备: the machines of the companies this account acts for — found by our number, the maker's serial, the model, the place or the customer's own tag. */
export default async function PortalAssets({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const sp = await searchParams, q = typeof sp.q === "string" ? sp.q : "", page = Math.max(1, Number(sp.p) || 1);
  // 仪表盘下钻 (朱总 2026-12-25): the filters of the dashboard arrive in the address — the list is exactly the machines behind the figure
  const f = readFilter(sp), filtered = FILTER_KEYS.some((k) => f[k]);
  const me = await currentContact();
  const [t, u] = await Promise.all([getTranslations("common"), getTranslations("ui")]);
  const words = q.trim().split(/\s+/).filter(Boolean).slice(0, 5);
  const ids = filtered ? summarize((await assetFacts(me.customerIds)).facts, f).ids : null;
  const where = { customerId: { in: me.customerIds }, status: { not: "RETIRED" as const }, ...(ids ? { id: { in: ids } } : {}), AND: words.map((w) => ({ OR: [{ code: { contains: w, mode: "insensitive" as const } }, { serialNumber: { contains: w, mode: "insensitive" as const } }, { customerAssetNo: { contains: w, mode: "insensitive" as const } }, { location: { contains: w, mode: "insensitive" as const } }, { model: { code: { contains: w, mode: "insensitive" as const } } }] })) };
  const [assets, total] = await Promise.all([prisma.asset.findMany({ where, orderBy: { code: "asc" }, take: SHOWN, skip: (page - 1) * SHOWN, include: { model: { include: { series: { include: { brand: true } } } } } }), prisma.asset.count({ where })]);
  return (
    <div className="space-y-3">
      <div className="flex items-center gap-2"><Link href="/portal" className="inline-flex min-h-11 items-center rounded-lg border border-navy/45 bg-white px-3">←</Link><h1 className="text-lg font-bold">{u("portalMyAssets")}</h1><span className="text-sm text-navy/70">{u("portalAssetCount", { n: total })}</span></div>
      {filtered && <div className="flex flex-wrap items-center gap-1.5 text-sm" data-filters><Link href={withFilter("/portal/dashboard", f, {})} className="rounded-full border border-blue bg-[#EAF0FB] px-2.5 py-0.5 text-blue">← {u("db_title")}</Link>{FILTER_KEYS.filter((k) => f[k]).map((k) => <Link key={k} href={withFilter("/portal/assets", f, { [k]: undefined })} className="rounded-full border bg-white px-2.5 py-0.5">{f[k] === "-" ? u("db_unknown") : k === "cat" && u.has(`db_cat_${f[k]}`) ? u(`db_cat_${f[k]}`) : k === "stage" ? u(`db_stage_${f[k]}`) : k === "prio" ? u(`db_prio_${f[k]}`) : k === "open" ? u("db_tileOpen") : k === "check" ? u("db_kwToCheck", { n: total }) : k === "kw" ? `${bandLabel(Number(f[k]))} kW` : f[k]} ×</Link>)}</div>}
      <form className="flex gap-2">{FILTER_KEYS.filter((k) => f[k]).map((k) => <input key={k} type="hidden" name={k} value={f[k]} />)}<input name="q" defaultValue={q} placeholder={u("portalAssetSearch")} className="min-w-0 flex-1 rounded-md border px-3 py-3 text-base" /><button className="rounded-lg border border-navy/45 bg-white px-4 font-semibold">{t("search")}</button></form>
      <ul className="space-y-2">
        {assets.map((a) => (
          <li key={a.id} className="rounded-xl border bg-white p-4">
            <div className="flex items-center justify-between gap-2"><span className="font-mono">{a.code}</span><AssetStatusBadge status={a.status} /></div>
            <div className="text-sm text-navy/80">{a.model ? `${a.model.series.brand.name} ${a.model.code}` : t(a.type)}</div>
            <div className="text-sm text-navy/70"><span className="font-mono">{a.serialNumber}</span>{a.customerAssetNo ? ` · ${a.customerAssetNo}` : ""}{a.location ? ` · ${a.location}` : ""}</div>
            <Link href={`/portal/repair?asset=${a.code}`} className="text-sm text-blue">{t("reportIssue")} →</Link>
          </li>
        ))}
        {assets.length === 0 && <li className="text-sm text-navy/70">{t("none")}</li>}
      </ul>
      {total > SHOWN && <div className="flex items-center justify-between gap-2 text-sm" data-pages>
        {page > 1 ? <Link href={`${withFilter("/portal/assets", f, {})}${filtered ? "&" : "?"}${new URLSearchParams({ ...(q ? { q } : {}), p: String(page - 1) })}`} className="rounded-lg border bg-white px-3 py-2">← {u("db_prev")}</Link> : <span />}
        <span className="text-navy/65">{u("db_page", { p: page, n: Math.ceil(total / SHOWN) })}</span>
        {page * SHOWN < total ? <Link href={`${withFilter("/portal/assets", f, {})}${filtered ? "&" : "?"}${new URLSearchParams({ ...(q ? { q } : {}), p: String(page + 1) })}`} className="rounded-lg border bg-white px-3 py-2">{u("db_next")} →</Link> : <span />}
      </div>}
    </div>
  );
}
