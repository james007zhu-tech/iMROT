import Link from "next/link";
import { getTranslations } from "next-intl/server";
import { currentContact } from "@/server/auth";
import { prisma } from "@/lib/db";
import { AssetStatusBadge } from "@/components/StatusBadge";

export const dynamic = "force-dynamic";
const SHOWN = 50;

/** 我的设备: the machines of the companies this account acts for — found by our number, the maker's serial, the model, the place or the customer's own tag. */
export default async function PortalAssets({ searchParams }: { searchParams: Promise<{ q?: string }> }) {
  const { q = "" } = await searchParams;
  const me = await currentContact();
  const [t, u] = await Promise.all([getTranslations("common"), getTranslations("ui")]);
  const words = q.trim().split(/\s+/).filter(Boolean).slice(0, 5);
  const where = { customerId: { in: me.customerIds }, status: { not: "RETIRED" as const }, AND: words.map((w) => ({ OR: [{ code: { contains: w, mode: "insensitive" as const } }, { serialNumber: { contains: w, mode: "insensitive" as const } }, { customerAssetNo: { contains: w, mode: "insensitive" as const } }, { location: { contains: w, mode: "insensitive" as const } }, { model: { code: { contains: w, mode: "insensitive" as const } } }] })) };
  const [assets, total] = await Promise.all([prisma.asset.findMany({ where, orderBy: { code: "asc" }, take: SHOWN, include: { model: { include: { series: { include: { brand: true } } } } } }), prisma.asset.count({ where })]);
  return (
    <div className="space-y-3">
      <div className="flex items-center gap-2"><Link href="/portal" className="inline-flex min-h-11 items-center rounded-lg border border-navy/45 bg-white px-3">←</Link><h1 className="text-lg font-bold">{u("portalMyAssets")}</h1><span className="text-sm text-navy/70">{u("portalAssetCount", { n: total })}</span></div>
      <form className="flex gap-2"><input name="q" defaultValue={q} placeholder={u("portalAssetSearch")} className="min-w-0 flex-1 rounded-md border px-3 py-3 text-base" /><button className="rounded-lg border border-navy/45 bg-white px-4 font-semibold">{t("search")}</button></form>
      <ul className="space-y-2">
        {assets.map((a) => (
          <li key={a.id} className="rounded-xl border bg-white p-4">
            <div className="flex items-center justify-between gap-2"><span className="font-mono">{a.code}</span><AssetStatusBadge status={a.status} /></div>
            <div className="text-sm text-navy/80">{a.model ? `${a.model.series.brand.name} ${a.model.code}` : t(a.type)}</div>
            <div className="text-sm text-navy/70"><span className="font-mono">{a.serialNumber}</span>{a.customerAssetNo ? ` · ${a.customerAssetNo}` : ""}{a.location ? ` · ${a.location}` : ""}</div>
            <Link href={`/portal/report?asset=${a.code}`} className="text-sm text-blue">{t("reportIssue")} →</Link>
          </li>
        ))}
        {assets.length === 0 && <li className="text-sm text-navy/70">{t("none")}</li>}
      </ul>
      {total > SHOWN && <p className="text-sm text-navy/65">{u("portalShowing", { n: SHOWN })}</p>}
    </div>
  );
}
