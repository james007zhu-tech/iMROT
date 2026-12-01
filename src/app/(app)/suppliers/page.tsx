import Link from "next/link";
import { getTranslations } from "next-intl/server";
import { prisma } from "@/lib/db";
import { Flash } from "@/components/Flash";
import { PageHeader, Table, Tag, btnGhost, filterCls } from "@/components/ui";
import { currentEmployee } from "@/server/auth";
import { can } from "@/lib/caps";

export const dynamic = "force-dynamic";

/** Suppliers — master data behind PRTH / POTH. */
import { sortOf } from "@/lib/sort";
import type { Prisma } from "@prisma/client";
import { NavTitle } from "@/components/NavTitle";
export default async function Suppliers({ searchParams }: { searchParams: Promise<{ ok?: string; error?: string; sort?: string; q?: string }> }) {
  const { ok, error, sort, q } = await searchParams;
  const so = sortOf<Prisma.SupplierOrderByWithRelationInput>(sort, { code: (d) => ({ code: d }), name: (d) => ({ name: d }), po: (d) => ({ orders: { _count: d } }) }, "code");
  const [t, u] = await Promise.all([getTranslations("common"), getTranslations("ui")]);
  const [all, me] = await Promise.all([prisma.supplier.findMany({ orderBy: so.orderBy, include: { _count: { select: { orders: true, quotes: true } } } }), currentEmployee()]);
  // one box finds a supplier by anything on its file: the name, a brand, a product, a person, a word of the note
  const words = (q ?? "").toLowerCase().split(/\s+/).filter(Boolean);
  const suppliers = words.length ? all.filter((s) => { const hay = [s.code, s.name, s.nameLocal, s.taxId, s.brands, s.products, s.platform, s.contactName, s.phone, s.email, s.lineId, s.note, s.city, s.province, JSON.stringify(s.contacts ?? "")].join(" ").toLowerCase(); return words.every((w) => hay.includes(w)); }) : all;
  return (
    <div className="space-y-4">
      <PageHeader back={{ href: "/parts", label: t("nav_scm") }} title={<NavTitle k="suppliers" />} badge={<Tag>{suppliers.length}</Tag>} newHref={can.purchase(me) ? "/suppliers/new" : undefined} newLabel={u("newSupplier")}
        actions={<><a href="/api/suppliers/export" className={btnGhost}>{u("supExport")}</a>{can.purchase(me) && <Link href="/suppliers/import" className={btnGhost}>{u("supImport")}</Link>}</>} />
      <Flash ok={ok} error={error} />
      <form className="flex flex-wrap items-center gap-2">
        {sort && <input type="hidden" name="sort" value={sort} />}
        <input name="q" defaultValue={q ?? ""} placeholder={u("supSearch")} className={`${filterCls} w-full max-w-md`} />
        <button className={btnGhost}>{t("search")}</button>
        {q && <Link href="/suppliers" className="text-sm text-blue hover:underline">{u("supSearchClear")}</Link>}
      </form>
      <div className="rounded-xl border bg-white p-2">
        <Table head={[so.th("code", "STH"), so.th("name", t("name")), t("country"), t("taxId"), t("currency"), u("paymentTerms"), u("leadTime"), so.th("po", "POTH"), u("contactName")]}>
          {suppliers.map((s) => <tr key={s.id}><td className="font-mono">{s.code ? <Link href={`/suppliers/${s.code}`} className="text-blue hover:underline">{s.code}</Link> : ""}</td><td><Link href={s.code ? `/suppliers/${s.code}` : `/suppliers/new?id=${s.id}`} className="font-semibold text-blue hover:underline">{s.name}</Link>{s.isPartner ? <span className="ml-1"><Tag>{u("partnerRepair")}</Tag></span> : null}{s.nameLocal ? <span className="block text-xs text-navy/70">{s.nameLocal}</span> : null}{s.capabilities.length ? <span className="block text-xs text-navy/60">{s.capabilities.join(" · ")}</span> : null}{s.brands || s.products ? <span className="block text-xs text-navy/60">{[s.brands, s.products].filter(Boolean).join(" · ")}</span> : null}{s.note ? <span className="block max-w-md truncate text-xs text-navy/55" title={s.note}>{s.note.split("\n")[0]}</span> : null}</td><td className="whitespace-nowrap">{s.countryCode}</td><td className="font-mono">{s.taxId ?? ""}</td><td>{s.currency}</td><td>{s.paymentTerms ?? ""}</td><td>{s.leadTimeDays != null ? `${s.leadTimeDays} d` : ""}</td><td>{s._count.orders}</td><td className="whitespace-nowrap">{s.contactName ?? ""}{s.phone ? ` · ${s.phone}` : ""}</td></tr>)}
          {suppliers.length === 0 && <tr><td colSpan={9} className="py-6 text-center text-navy/60">{u("noSuppliers")}</td></tr>}
        </Table>
      </div>
    </div>
  );
}
