import Link from "next/link";
import { getLocale, getTranslations } from "next-intl/server";
import { prisma } from "@/lib/db";
import { redirect } from "next/navigation";
import { currentEmployee } from "@/server/auth";
import { can } from "@/lib/caps";
import { Flash } from "@/components/Flash";
import { PageHeader, Tag, btnPrimary } from "@/components/ui";
import { CategoryPicker } from "@/components/CategoryPicker";
import { categoryCounts, categoryNames, suggestedFor } from "@/server/supplier-tags";
import { saveCategoriesAction } from "../[code]/actions";

export const dynamic = "force-dynamic";

/**
 * 逐家确认供货品类 (朱总 2026-12-20): every supplier that carries no 品类 yet, with what its own words (品牌, 产品, 备注)
 * suggest already chosen. The person looks, corrects, presses 确认 — nothing is written before that.
 */
export default async function ConfirmCategories({ searchParams }: { searchParams: Promise<{ ok?: string; error?: string }> }) {
  const { ok, error } = await searchParams;
  const me = await currentEmployee();
  if (!can.purchase(me)) redirect("/no-access?roles=MD,PURCHASING");
  const u = await getTranslations("ui");
  const tagNames = await categoryNames(await getLocale());
  const [rows, counts] = await Promise.all([prisma.supplier.findMany({ where: { active: true, categories: { isEmpty: true }, code: { not: null } }, orderBy: { code: "asc" } }), categoryCounts()]);
  const inUse = counts.tags.map((c) => c.tag);
  const pk = { main: u("scMain"), mainHint: u("scMainHint"), suggested: u("scSuggested"), add: u("scAdd"), addHint: u("scAddHint"), similar: u("scSimilar"), useNew: u("scUseNew"), more: u("scMore"), less: u("scLess") };
  return (
    <div className="space-y-3">
      <PageHeader back={{ href: "/suppliers", label: u("suppliers") }} title={u("scConfirmTitle")} badge={<Tag>{rows.length}</Tag>} />
      <Flash ok={ok} error={error} />
      <p className="text-sm text-navy/75">{u("scConfirmSay")}</p>
      {rows.length === 0 && <p className="rounded-xl border bg-white p-4 text-sm">{u("scConfirmDone")}</p>}
      {rows.map((s) => { const sug = suggestedFor(s); return (
        <form key={s.id} action={saveCategoriesAction.bind(null, s.code!)} data-nodraft data-confirm-row={s.code} className="space-y-2 rounded-xl border bg-white p-3">
          <input type="hidden" name="to" value="/suppliers/categories" />
          <div className="flex flex-wrap items-baseline gap-x-2"><Link href={`/suppliers/${s.code}`} className="font-semibold text-blue hover:underline">{s.name}</Link><span className="font-mono text-xs text-navy/60">{s.code}</span>{s.nameLocal ? <span className="text-xs text-navy/60">{s.nameLocal}</span> : null}</div>
          {(s.brands || s.products || s.note) && <p className="text-xs text-navy/70">{[s.brands, s.products, s.note?.split("\n")[0]].filter(Boolean).join(" · ")}</p>}
          <CategoryPicker chosen={[]} main={[]} suggested={sug} inUse={inUse} preselect compact labels={pk} names={tagNames} />
          <div className="flex items-center justify-end gap-2">{!sug.length && <span className="text-xs text-navy/50">{u("scConfirmSkip")}</span>}<button className={`${btnPrimary} !min-h-9 !px-4`}>{u("scConfirmBtn")}</button></div>
        </form>); })}
      {rows.length > 0 && <p className="text-xs text-navy/60">{u("scConfirmLeft", { n: rows.length })}</p>}
    </div>
  );
}
