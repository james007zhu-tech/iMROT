import Link from "next/link";
import { getLocale, getTranslations } from "next-intl/server";
import { prisma } from "@/lib/db";
import { createSupplier, updateSupplier } from "@/server/purchasing";
import { currentEmployee } from "@/server/auth";
import { guarded } from "@/lib/action-result";
import { COUNTRIES, type Contact } from "@/lib/supplier";
import { Flash } from "@/components/Flash";
import { UploadRecognize } from "@/components/UploadRecognize";
import { FormMemory } from "@/components/FormMemory";
import { SupplierCountry } from "@/components/SupplierCountry";
import { SupplierSameName } from "@/components/SupplierSameName";
import { Card, Field, Grid, PageHeader, btnGhost, btnPrimary, inputCls } from "@/components/ui";
import { CategoryPicker } from "@/components/CategoryPicker";
import { RELATIONS } from "@/lib/supplier-tags";
import { categoryCounts, categoryNames, setSupplierCategories, suggestedFor } from "@/server/supplier-tags";

export const dynamic = "force-dynamic";
const PLATFORMS = ["Taobao", "Tmall", "1688", "JD", "Alibaba", "Lazada", "Shopee", "Misumi", "RS", "Amazon"];

/**
 * New supplier (or edit: ?id=). The upload box reads the supplier's company certificate / billing details.
 * 采购建档实测 (朱总 2026-12-01): the file holds what a purchaser needs — notes, LINE, brands and products, the shop and
 * its link, more than one contact, the address in parts; the currency follows the country; the same company is not
 * filed twice; and the save opens the supplier's own page, not the list.
 */
export default async function NewSupplier({ searchParams }: { searchParams: Promise<{ error?: string; id?: string; back?: string; from?: string }> }) {
  const { error, id, back, from } = await searchParams;
  const [t, u, locale] = await Promise.all([getTranslations("common"), getTranslations("ui"), getLocale()]);
  const [s, known] = await Promise.all([id ? prisma.supplier.findUnique({ where: { id } }) : null, prisma.supplier.findMany({ where: id ? { id: { not: id } } : {}, select: { id: true, code: true, name: true, nameLocal: true } })]);
  // 朱总 2026-12-02: 一家公司可以既是客户也是供应商 — filed as a supplier from its customer file, the public details come along
  const twin = !id && from ? await prisma.customer.findUnique({ where: { code: from }, select: { name: true, nameLocal: true, taxId: true, branchCode: true, addressEn: true, addressLocal: true, phone: true } }) : null;
  const v0: Partial<NonNullable<typeof s>> = s ?? (twin ? { name: twin.name, nameLocal: twin.nameLocal, taxId: twin.taxId, branchCode: twin.branchCode, address: twin.addressEn ?? twin.addressLocal, phone: twin.phone } : {});
  const backTo = back && back.startsWith("/") ? back : s?.code ? `/suppliers/${s.code}` : "/suppliers";
  const people = [...((s?.contacts as Contact[] | null) ?? []), {}, {}] as Contact[];
  const region = new Intl.DisplayNames([locale], { type: "region" });
  const countries = COUNTRIES.map((code) => ({ code, name: region.of(code) ?? code }));
  async function save(f: FormData) {
    "use server";
    await guarded(async () => {
      const v = (k: string) => String(f.get(k) ?? "").trim() || undefined;
      const contacts = Array.from({ length: Number(f.get("contactRows") ?? 0) }, (_, i) => ({ name: v(`k_name${i}`), role: v(`k_role${i}`), phone: v(`k_phone${i}`), email: v(`k_email${i}`), line: v(`k_line${i}`) }));
      const data = {
        name: v("nameEn") ?? "", nameLocal: v("nameLocal"), countryCode: v("countryCode"), taxId: v("taxId"), branchCode: v("branchCode"), currency: v("currency"), paymentTerms: v("paymentTerms"), leadTimeDays: v("leadTimeDays") ? Number(v("leadTimeDays")) : undefined,
        contactName: v("contactName"), phone: v("phone"), email: v("email"), lineId: v("lineId"), contacts,
        address: v("addressEn"), city: v("city"), province: v("province"), postalCode: v("postalCode"),
        brands: v("brands"), products: v("products"), platform: v("platform"), website: v("website"), note: v("note"), allowSameName: f.get("allowSameName") === "on",
      };
      const me = await currentEmployee();
      const r = id ? await updateSupplier({ ...data, id, actorCode: me.code }) : await createSupplier({ ...data, actorCode: me.code });
      await setSupplierCategories({ actorCode: me.code, supplierId: r.id, categories: f.getAll("cat").map(String), main: f.getAll("mainCat").map(String), relations: f.get("hasRel") ? f.getAll("rel").map(String) : undefined });
      // straight to the file that was just saved — the list is one click away, the file is what the person wants to see
      return { ok: r.code ?? r.name, to: back && back.startsWith("/") ? back : r.code ? `/suppliers/${r.code}` : "/suppliers" };
    }, `/suppliers/new${id ? `?id=${id}` : ""}`);
  }
  return (
    <div className="space-y-4">
      <PageHeader back={{ href: backTo, label: u("suppliers") }} title={s ? <><span className="font-mono">{s.code}</span> · {s.name}</> : u("newSupplier")} actions={<><Link href={backTo} className={btnGhost}>{t("cancel")}</Link><button form="f" className={btnPrimary}>{t("save")}</button></>} />
      <Flash error={error} />
      <FormMemory formId="f" />
      <UploadRecognize kind="entity" formId="f" title={u("upSupplierTitle")} hint={u("upSupplierHint")} />
      <SupplierSameName formId="f" known={known} labels={{ title: u("supSameTitle"), open: u("supSameOpen"), allow: u("supSameAllow") }} />
      <form id="f" action={save} className="space-y-4">
        <Card title={u("supBasics")}>
          <Grid>
            <Field label={t("name")} required><input name="nameEn" required defaultValue={v0.name ?? ""} className={inputCls} /></Field>
            <Field label={u("nameLocal")}><input name="nameLocal" defaultValue={v0.nameLocal ?? ""} className={inputCls} /></Field>
            <SupplierCountry country={s?.countryCode ?? "TH"} currency={s?.currency} countries={countries} labels={{ country: t("country"), currency: t("currency") }} />
            <Field label={t("taxId")}><input name="taxId" defaultValue={v0.taxId ?? ""} className={`${inputCls} font-mono`} /></Field>
            <Field label={u("branchCode")}><input name="branchCode" defaultValue={v0.branchCode ?? ""} placeholder="00000" className={`${inputCls} font-mono`} /></Field>
            <Field label={u("paymentTerms")}><input name="paymentTerms" defaultValue={v0.paymentTerms ?? ""} placeholder="30 days" className={inputCls} /></Field>
            <Field label={u("leadTime")}><input name="leadTimeDays" type="number" min="0" defaultValue={v0.leadTimeDays ?? ""} placeholder={u("supLeadHint")} className={inputCls} /></Field>
          </Grid>
        </Card>
        <Card title={u("supNote")}>
          <textarea name="note" rows={3} defaultValue={v0.note ?? ""} placeholder={u("supNoteHint")} className={inputCls} />
        </Card>
        <Card title={u("supContactCard")}>
          <Grid cols={4}>
            <Field label={u("contactName")}><input name="contactName" defaultValue={v0.contactName ?? ""} className={inputCls} /></Field>
            <Field label={t("phone")}><input name="phone" defaultValue={v0.phone ?? ""} className={inputCls} /></Field>
            <Field label={t("email")}><input name="email" defaultValue={v0.email ?? ""} className={inputCls} /></Field>
            <Field label="LINE"><input name="lineId" defaultValue={v0.lineId ?? ""} className={inputCls} /></Field>
          </Grid>
          <div className="mt-4 text-[13px] font-semibold text-navy">{u("supMoreContacts")}</div>
          <p className="mb-2 text-xs text-navy/65">{u("supEmailHint")}</p>
          <input type="hidden" name="contactRows" value={people.length} />
          <div className="space-y-2">
            {people.map((c, i) => (
              <div key={i} className="grid grid-cols-2 gap-2 md:grid-cols-5">
                <input name={`k_name${i}`} defaultValue={c.name ?? ""} placeholder={u("contactName")} aria-label={u("contactName")} className={inputCls} />
                <input name={`k_role${i}`} defaultValue={c.role ?? ""} placeholder={u("supRole")} aria-label={u("supRole")} className={inputCls} />
                <input name={`k_phone${i}`} defaultValue={c.phone ?? ""} placeholder={t("phone")} aria-label={t("phone")} className={inputCls} />
                <input name={`k_email${i}`} defaultValue={c.email ?? ""} placeholder={t("email")} aria-label={t("email")} className={inputCls} />
                <input name={`k_line${i}`} defaultValue={c.line ?? ""} placeholder="LINE" aria-label="LINE" className={inputCls} />
              </div>
            ))}
          </div>
        </Card>
        <Card title={u("supBusinessCard")}>
          <Grid cols={2}>
            <Field label={u("supBrands")}><input name="brands" defaultValue={v0.brands ?? ""} placeholder="SKF, NSK" className={inputCls} /></Field>
            <Field label={u("supProducts")}><input name="products" defaultValue={v0.products ?? ""} className={inputCls} /></Field>
            <Field label={u("supPlatform")}><input name="platform" list="platforms" defaultValue={v0.platform ?? ""} placeholder={u("supPlatformHint")} className={inputCls} /><datalist id="platforms">{PLATFORMS.map((x) => <option key={x} value={x} />)}</datalist></Field>
            <Field label={u("supWebsite")}><input name="website" defaultValue={v0.website ?? ""} placeholder="https://" className={inputCls} /></Field>
          </Grid>
          <div className="mt-3"><div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-sm" data-relations><input type="hidden" name="hasRel" value="1" /><span className="text-xs text-navy/60">{u("scRelations")}</span>{RELATIONS.map((r) => <label key={r} className="flex min-h-9 items-center gap-1.5"><input type="checkbox" name="rel" value={r} defaultChecked={(s?.relations ?? []).includes(r)} />{u(`rel_${r}`)}</label>)}</div></div>
          <div className="mt-3"><div className="mb-1 text-sm font-semibold text-navy">{u("scTitle")}</div>
            <CategoryPicker chosen={s?.categories ?? []} main={s?.mainCategories ?? []} suggested={s ? suggestedFor(s) : []} inUse={(await categoryCounts()).tags.map((c) => c.tag)} compact
              labels={{ main: u("scMain"), mainHint: u("scMainHint"), suggested: u("scSuggested"), add: u("scAdd"), addHint: u("scAddHint"), similar: u("scSimilar"), useNew: u("scUseNew"), more: u("scMore"), less: u("scLess") }} names={await categoryNames(locale)} /></div>
        </Card>
        <Card title={t("address")}>
          <Grid cols={4}>
            <Field label={u("supStreet")} className="md:col-span-4"><input name="addressEn" defaultValue={v0.address ?? ""} className={inputCls} /></Field>
            <Field label={u("supCity")}><input name="city" defaultValue={v0.city ?? ""} className={inputCls} /></Field>
            <Field label={u("supProvince")}><input name="province" defaultValue={v0.province ?? ""} className={inputCls} /></Field>
            <Field label={u("supPostal")}><input name="postalCode" defaultValue={v0.postalCode ?? ""} className={`${inputCls} font-mono`} /></Field>
          </Grid>
        </Card>
      </form>
    </div>
  );
}
