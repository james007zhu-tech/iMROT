import Link from "next/link";
import { getLocale, getTranslations } from "next-intl/server";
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
import { RELATIONS, canonCategory, canonRelation, mainFirst, tagName, wordHitsCategory } from "@/lib/supplier-tags";
import { categoryCounts, categoryNames } from "@/server/supplier-tags";
export default async function Suppliers({ searchParams }: { searchParams: Promise<{ ok?: string; error?: string; sort?: string; q?: string; cat?: string; rel?: string }> }) {
  const { ok, error, sort, q, cat, rel } = await searchParams;
  const relation = rel ? canonRelation(rel) : null;
  const so = sortOf<Prisma.SupplierOrderByWithRelationInput>(sort, { code: (d) => ({ code: d }), name: (d) => ({ name: d }), po: (d) => ({ orders: { _count: d } }) }, "code");
  const [t, u, locale] = await Promise.all([getTranslations("common"), getTranslations("ui"), getLocale()]);
  const tagNames = await categoryNames(locale), nm = (c: string) => tagName(c, locale, tagNames); // 品类名跟着界面语言 (朱总 2026-12-29)
  const [all, me] = await Promise.all([prisma.supplier.findMany({ orderBy: so.orderBy, include: { _count: { select: { orders: true, quotes: true } } } }), currentEmployee()]);
  // one box finds a supplier by anything on its file: the name, a brand, a product, a person, a word of the note
  const words = (q ?? "").toLowerCase().split(/\s+/).filter(Boolean);
  // 供货品类 (朱总 2026-12-20): a tag narrows the list, a search word finds by tag too ("igbt" finds every supplier tagged IGBT/功率模块), 主力 come first
  const counts = await categoryCounts();
  const tag = cat && cat !== "_none" ? canonCategory(cat) : null;
  const hitTags = new Set<string>(tag ? [tag] : []);
  const byTag = (cat === "_none" ? all.filter((s) => !s.categories.length) : tag ? all.filter((s) => s.categories.includes(tag)) : all).filter((s) => !relation || s.relations.includes(relation));
  const relCount = (r: string) => all.filter((s) => s.relations.includes(r)).length;
  const found = words.length ? byTag.filter((s) => { const hay = [s.code, s.name, s.nameLocal, s.taxId, s.brands, s.products, s.platform, s.contactName, s.phone, s.email, s.lineId, s.note, s.city, s.province, JSON.stringify(s.contacts ?? "")].join(" ").toLowerCase(); return words.every((w) => { const t = wordHitsCategory(w, s); if (t) { hitTags.add(t); return true; } return hay.includes(w); }); }) : byTag;
  const suppliers = hitTags.size ? mainFirst(found, [...hitTags]) : found;
  const isMain = (s: (typeof all)[number]) => s.mainCategories.some((t) => hitTags.has(t));
  const href = (c?: string, r?: string | null) => { const p = new URLSearchParams(); if (c) p.set("cat", c); if (r) p.set("rel", r); const x = p.toString(); return `/suppliers${x ? `?${x}` : ""}`; };
  return (
    <div className="space-y-4">
      <PageHeader back={{ href: "/parts", label: t("nav_scm") }} title={<NavTitle k="suppliers" />} badge={<Tag>{suppliers.length}</Tag>} newHref={can.purchase(me) ? "/suppliers/new" : undefined} newLabel={u("newSupplier")}
        actions={<><a href="/api/suppliers/export" className={btnGhost}>{u("supExport")}</a>{can.purchase(me) && <Link href="/suppliers/import" className={btnGhost}>{u("supImport")}</Link>}</>} />
      <Flash ok={ok} error={error} />
      <form className="flex flex-wrap items-center gap-2">
        {sort && <input type="hidden" name="sort" value={sort} />}
        <input name="q" defaultValue={q ?? ""} placeholder={u("supSearch")} className={`${filterCls} w-full max-w-md`} />
        <button className={btnGhost}>{t("search")}</button>
        {cat && <input type="hidden" name="cat" value={cat} />}{relation && <input type="hidden" name="rel" value={relation} />}
        {(q || cat || relation) && <Link href="/suppliers" className="text-sm text-blue hover:underline">{u("supSearchClear")}</Link>}
      </form>
      <div className="flex flex-wrap items-center gap-1.5 text-sm" data-cat-chips>
        <span className="text-xs text-navy/60">{u("scCategories")}</span>
        {counts.tags.map((c) => <a key={c.tag} href={href(c.tag, relation)} data-cat={c.tag} className={`rounded-full border px-3 py-1 ${tag === c.tag ? "border-navy bg-navy text-white" : "bg-white hover:bg-navy/5"}`}>{nm(c.tag)} <span className="tabular-nums opacity-70">{c.n}</span>{c.main ? <span className="ml-1 text-[#D99A00]">★{c.main}</span> : null}</a>)}
        {counts.none > 0 && <a href={href("_none", relation)} data-cat="_none" className={`rounded-full border border-dashed px-3 py-1 ${cat === "_none" ? "border-navy bg-navy text-white" : "bg-white text-navy/70"}`}>{u("scNone")} <span className="tabular-nums">{counts.none}</span></a>}
        {can.purchase(me) && counts.none > 0 && <Link href="/suppliers/categories" className="ml-1 text-blue hover:underline" data-confirm-link>{u("scConfirmLink")} →</Link>}
      </div>
      {RELATIONS.some((r) => relCount(r) > 0) && <div className="flex flex-wrap items-center gap-1.5 text-sm" data-rel-chips>
        <span className="text-xs text-navy/60">{u("scRelations")}</span>
        {RELATIONS.filter((r) => relCount(r) > 0).map((r) => <a key={r} href={href(cat, relation === r ? null : r)} data-rel={r} className={`rounded-full border px-3 py-1 ${relation === r ? "border-navy bg-navy text-white" : "bg-white hover:bg-navy/5"}`}>{u(`rel_${r}`)} <span className="tabular-nums opacity-70">{relCount(r)}</span></a>)}
      </div>}
      {hitTags.size > 0 && <p className="text-sm text-navy/80" data-cat-result>{u("scResult", { tag: [...hitTags].map(nm).join("、"), n: suppliers.length, main: suppliers.filter(isMain).length })}</p>}
      <div className="rounded-xl border bg-white p-2">
        <Table head={[so.th("code", "STH"), so.th("name", t("name")), t("country"), t("taxId"), t("currency"), u("paymentTerms"), u("leadTime"), so.th("po", "POTH"), u("contactName")]}>
          {suppliers.map((s) => <tr key={s.id}><td className="font-mono">{s.code ? <Link href={`/suppliers/${s.code}`} className="text-blue hover:underline">{s.code}</Link> : ""}</td><td><Link href={s.code ? `/suppliers/${s.code}` : `/suppliers/new?id=${s.id}`} className="font-semibold text-blue hover:underline">{s.name}</Link>{isMain(s) ? <span className="ml-1 rounded bg-[#F5B700] px-1.5 py-0.5 text-[11px] font-bold text-navy" data-main>★ {u("scMain")}</span> : null}{s.relations.map((r) => <span key={r} className="ml-1 rounded bg-navy/10 px-1.5 py-0.5 text-[11px] text-navy" data-row-rel>{u(`rel_${r}`)}</span>)}{s.isPartner ? <span className="ml-1"><Tag>{u("partnerRepair")}</Tag></span> : null}{s.nameLocal ? <span className="block text-xs text-navy/70">{s.nameLocal}</span> : null}{s.capabilities.length ? <span className="block text-xs text-navy/60">{s.capabilities.join(" · ")}</span> : null}{s.categories.length ? <span className="mt-0.5 flex flex-wrap gap-1" data-row-cats>{s.categories.map((c) => <span key={c} className={`rounded-full border px-2 text-[11px] ${hitTags.has(c) ? "border-navy bg-navy text-white" : "border-navy/25 text-navy/80"}`}>{s.mainCategories.includes(c) ? "★ " : ""}{nm(c)}</span>)}</span> : null}{s.brands || s.products ? <span className="block text-xs text-navy/60">{[s.brands, s.products].filter(Boolean).join(" · ")}</span> : null}{s.note ? <span className="block max-w-md truncate text-xs text-navy/55" title={s.note}>{s.note.split("\n")[0]}</span> : null}</td><td className="whitespace-nowrap">{s.countryCode}</td><td className="font-mono">{s.taxId ?? ""}</td><td>{s.currency}</td><td>{s.paymentTerms ?? ""}</td><td>{s.leadTimeDays != null ? `${s.leadTimeDays} d` : ""}</td><td>{s._count.orders}</td><td className="whitespace-nowrap">{s.contactName ?? ""}{s.phone ? ` · ${s.phone}` : ""}</td></tr>)}
          {suppliers.length === 0 && <tr><td colSpan={9} className="py-6 text-center text-navy/60">{u("noSuppliers")}</td></tr>}
        </Table>
      </div>
    </div>
  );
}
