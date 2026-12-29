/**
 * 供货品类 on the supplier file (朱总 2026-12-20): who sells what, and who is 主力 for it. Written by the MD and
 * purchasing only; found by everyone who may open the supplier list. Candidates read from a file's words are shown to a
 * person and written only when the person confirms them.
 */
import { prisma } from "@/lib/db";
import { can } from "@/lib/caps";
import { audit } from "@/server/audit";
import { categoriesInText, cleanCategories, cleanRelations, canonRelation, mainFirst, wordHitsCategory, canonCategory, CATEGORY_POOL, TAG_NAMES, tagName } from "@/lib/supplier-tags";

export async function setSupplierCategories(input: { actorCode: string; supplierId?: string; code?: string; categories: string[]; main?: string[]; relations?: string[] }) {
  const me = await prisma.employee.findUniqueOrThrow({ where: { code: input.actorCode } });
  if (!can.purchase(me)) throw new Error("PURCHASING_ONLY");
  const s = await prisma.supplier.findFirst({ where: input.supplierId ? { id: input.supplierId } : { code: input.code ?? "" }, select: { id: true, code: true, categories: true, mainCategories: true, relations: true } });
  if (!s) throw new Error("SUPPLIER_NOT_FOUND");
  // relations left out = left as they are (a bot that tags 品类 does not wipe 关系类型)
  const next = { ...cleanCategories(input.categories, input.main ?? []), relations: input.relations ? cleanRelations(input.relations) : s.relations };
  if (JSON.stringify([s.categories, s.mainCategories, s.relations]) === JSON.stringify([next.categories, next.mainCategories, next.relations])) return { ...s, changed: false };
  await prisma.supplier.update({ where: { id: s.id }, data: next });
  await audit(me.id, "SUPPLIER_CATEGORIES", s.code ?? s.id, { before: { categories: s.categories, main: s.mainCategories, relations: s.relations }, after: { categories: next.categories, main: next.mainCategories, relations: next.relations } });
  // a tag nobody has named in English and Thai yet is translated once and kept (never stops the save)
  await nameNewTags(next.categories).catch((e) => console.warn(`[tags] not translated: ${(e as Error).message.slice(0, 120)}`));
  return { id: s.id, code: s.code, ...next, changed: true };
}

/** What a file's own words suggest (品牌, 产品, 备注, name) — minus what it already carries. */
export const suggestedFor = (s: { name: string; nameLocal?: string | null; brands?: string | null; products?: string | null; note?: string | null; categories: string[] }) =>
  categoriesInText([s.products, s.brands, s.note, s.name, s.nameLocal].filter(Boolean).join(" ; ")).filter((t) => !s.categories.includes(t));

/** Tags in use with how many suppliers carry each and how many are 主力 — pool order first, then the new ones. */
export async function categoryCounts() {
  const rows = await prisma.supplier.findMany({ where: { active: true }, select: { categories: true, mainCategories: true } });
  const m = new Map<string, { n: number; main: number }>();
  for (const r of rows) for (const t of r.categories) { const x = m.get(t) ?? { n: 0, main: 0 }; x.n++; if (r.mainCategories.includes(t)) x.main++; m.set(t, x); }
  const order = (t: string) => { const i = CATEGORY_POOL.findIndex((c) => c.tag === t); return i < 0 ? 999 : i; };
  return { tags: [...m.entries()].map(([tag, x]) => ({ tag, ...x })).sort((a, b) => order(a.tag) - order(b.tag) || a.tag.localeCompare(b.tag)), none: rows.filter((r) => !r.categories.length).length, all: rows.length };
}

/** Suppliers for what a purchase asks for: read the 品类 from the lines' words and maker's numbers; 主力 first. */
export async function suppliersFor(text: string) {
  const want = categoriesInText(text);
  if (!want.length) return { want, hits: [] as Awaited<ReturnType<typeof find>> };
  return { want, hits: await find(want) };
}
async function find(want: string[]) {
  const rows = await prisma.supplier.findMany({ where: { active: true, categories: { hasSome: want } }, orderBy: { name: "asc" }, select: { id: true, code: true, name: true, categories: true, mainCategories: true, paymentTerms: true, leadTimeDays: true, countryCode: true, _count: { select: { orders: true, quotes: true } } } });
  return mainFirst(rows, want).map((r) => ({ ...r, match: r.categories.filter((t) => want.includes(t)), main: r.mainCategories.some((t) => want.includes(t)) }));
}

/** 找供应商 for a bot or a search box: a 品类 (any way of writing it) and / or free words over the file. No people's contacts. */
export async function searchSuppliers(input: { q?: string; category?: string; relation?: string; limit?: number }) {
  const cat = input.category ? canonCategory(input.category) : null;
  const rel = input.relation ? canonRelation(input.relation) : null;
  if (input.relation && !rel) throw new Error(`RELATION_UNKNOWN:${input.relation}`);
  const words = (input.q ?? "").toLowerCase().split(/\s+/).filter(Boolean);
  const all = await prisma.supplier.findMany({ where: { active: true, ...(cat ? { categories: { has: cat } } : {}), ...(rel ? { relations: { has: rel } } : {}) }, orderBy: { name: "asc" }, select: { code: true, name: true, nameLocal: true, countryCode: true, categories: true, mainCategories: true, relations: true, brands: true, products: true, platform: true, note: true, paymentTerms: true, leadTimeDays: true, isPartner: true, _count: { select: { orders: true, quotes: true } } } });
  const hitTags = new Set<string>(cat ? [cat] : []);
  const rows = all.filter((s) => words.every((w) => { const t = wordHitsCategory(w, s); if (t) { hitTags.add(t); return true; } return [s.code, s.name, s.nameLocal, s.brands, s.products, s.platform, s.note].join(" ").toLowerCase().includes(w); }));
  return mainFirst(rows, [...hitTags]).slice(0, Math.min(60, Math.max(1, input.limit ?? 30))).map((s) => ({ code: s.code, name: s.name, nameLocal: s.nameLocal, country: s.countryCode, categories: s.categories, mainFor: s.mainCategories, relations: s.relations, brands: s.brands, products: s.products, platform: s.platform, note: s.note, paymentTerms: s.paymentTerms, leadTimeDays: s.leadTimeDays, partnerRepair: s.isPartner, purchaseOrders: s._count.orders, quotes: s._count.quotes }));
}

/**
 * 品类名跟着界面语言 (朱总 2026-12-29): the names of the tags for a page in English or Thai — the ones written in the code
 * plus the ones translated when a person added a tag of their own (dictionary group `supplierTag`, code = the tag).
 * In Chinese a tag is its own name: nothing to look up.
 */
export async function categoryNames(locale: string): Promise<Record<string, string>> {
  if (locale !== "en" && locale !== "th") return {};
  const kept = await prisma.dictItem.findMany({ where: { group: "supplierTag" }, select: { code: true, labelEn: true, labelTh: true } });
  return { ...Object.fromEntries(kept.map((k) => [k.code, locale === "en" ? k.labelEn : k.labelTh])), ...Object.fromEntries(Object.entries(TAG_NAMES).map(([t, n]) => [t, n[locale]])) };
}
export { tagName };
/** Tags without a name in English and Thai: translated by the model (when there is one) and kept. Returns how many were named. */
export async function nameNewTags(tags: string[]): Promise<number> {
  const fresh = [...new Set(tags)].filter((t) => !TAG_NAMES[t]);
  if (!fresh.length || !process.env.ANTHROPIC_API_KEY) return 0;
  const have = new Set((await prisma.dictItem.findMany({ where: { group: "supplierTag", code: { in: fresh } }, select: { code: true } })).map((x) => x.code));
  const todo = fresh.filter((t) => !have.has(t));
  if (!todo.length) return 0;
  const { complete, json } = await import("@/server/ai");
  const out = json<Record<string, { en?: string; th?: string }>>(await complete(
    "These are category tags of an industrial supplier list (electrical, automation, MRO). For each key return its short name in English and in Thai, as a buyer would write it on a tag (a few words, no sentence). Return only JSON: {\"<tag>\": {\"en\": string, \"th\": string}}.",
    [{ role: "user", content: JSON.stringify(todo) }], 800));
  let n = 0;
  for (const t of todo) { const x = out?.[t]; const en = String(x?.en ?? "").trim().slice(0, 60), th = String(x?.th ?? "").trim().slice(0, 60);
    if (!en || !th) continue;
    await prisma.dictItem.upsert({ where: { group_code: { group: "supplierTag", code: t } }, create: { group: "supplierTag", code: t, labelEn: en, labelTh: th, labelZh: t, sort: 900 }, update: {} }); n++; }
  return n;
}
