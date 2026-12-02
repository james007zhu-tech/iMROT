import Link from "next/link";
import { redirect } from "next/navigation";
import { getLocale, getTranslations } from "next-intl/server";
import { currentContact } from "@/server/auth";
import { prisma } from "@/lib/db";
import { PendingButton } from "@/components/PendingButton";
import { startRepairRequest } from "@/server/portal-desk";
import { takeFiles } from "@/server/portal-files";
import { errorCode } from "@/lib/errors";

export const dynamic = "force-dynamic";

/**
 * 报修 (朱总 2026-12-02): photograph the nameplates, say what is wrong and where the machines are — we read the plates,
 * file the machines and come to collect them. A machine already on file comes along by its number (?asset=).
 */
export default async function Repair({ searchParams }: { searchParams: Promise<{ asset?: string | string[]; e?: string; d?: string }> }) {
  const { asset, e, d } = await searchParams;
  const me = await currentContact();
  const [t, u, locale] = await Promise.all([getTranslations("common"), getTranslations("ui"), getLocale()]);
  const codes = [asset ?? []].flat().slice(0, 30);
  const known = codes.length ? await prisma.asset.findMany({ where: { code: { in: codes }, customerId: { in: me.customerIds } }, select: { code: true, serialNumber: true, location: true, model: { select: { code: true } } } }) : [];
  const place = me.customer.addressLocal || me.customer.addressEn || "";
  async function go(form: FormData) {
    "use server";
    const me = await currentContact();
    const v = (k: string) => String(form.get(k) ?? "").trim();
    let id = "";
    try {
      const files = await takeFiles(form, "plates", "plate", 12);
      id = await startRepairRequest(me, { files, assetCodes: form.getAll("asset").map(String), note: v("note"), pickup: { place: v("place"), wish: v("wish"), who: v("who"), phone: v("phone") }, companyId: v("company") || undefined, locale: v("locale") || "th" });
    } catch (err) { const c = errorCode(err); redirect(`/portal/repair?e=${encodeURIComponent(c.split(":")[0])}&d=${encodeURIComponent(c.split(":").slice(1).join(":").slice(0, 80))}${codes.map((x) => `&asset=${x}`).join("")}`); }
    redirect(`/portal/requests/${id}`);
  }
  const box = "mt-1 w-full rounded border px-3 py-3 text-base font-normal", lab = "block text-sm font-semibold";
  return (
    <form action={go} className="space-y-3">
      <input type="hidden" name="locale" value={locale} />
      <div className="flex items-center gap-2"><Link href="/portal" className="inline-flex min-h-11 items-center rounded-lg border border-navy/45 bg-white px-3">←</Link><h1 className="text-lg font-bold">{t("reportIssue")}</h1></div>
      <div className="space-y-3 rounded-lg border bg-white p-4">
        <label className={lab}>{u("repPlates")}<input type="file" name="plates" accept="image/*" multiple required={known.length === 0} className="mt-1 block w-full text-sm font-normal file:mr-3 file:rounded file:border file:border-navy/40 file:bg-white file:px-3 file:py-2" /></label>
        <p className="text-xs text-navy/65">{u("repPlatesHint")}</p>
        {known.length > 0 && <div className="rounded-lg bg-[#F4F7FB] p-3 text-sm"><div className="font-semibold">{u("repKnown")}</div>{known.map((a) => <label key={a.code} className="mt-1 flex items-center gap-2"><input type="checkbox" name="asset" value={a.code} defaultChecked /><span className="font-mono">{a.code}</span><span className="text-navy/75">{a.model?.code ?? ""} · {a.serialNumber}{a.location ? ` · ${a.location}` : ""}</span></label>)}</div>}
        {me.companies.length > 1 && <label className={lab}>{u("repCompany")}<select name="company" defaultValue={me.customerId} className={box}>{me.companies.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}</select></label>}
        <label className={lab}>{u("repWhat")} *<textarea name="note" rows={3} required placeholder={u("repWhatHint")} className={box} /></label>
      </div>
      <div className="space-y-3 rounded-lg border bg-white p-4">
        <div className="font-semibold text-navy">{u("repPickup")}</div>
        <label className={lab}>{u("repPlace")} *<textarea name="place" rows={2} required defaultValue={place} className={box} /></label>
        <label className={lab}>{u("repWish")}<input name="wish" placeholder={u("repWishHint")} className={box} /></label>
        <div className="grid grid-cols-2 gap-2"><label className={lab}>{u("repWho")} *<input name="who" required defaultValue={me.name} className={box} /></label><label className={lab}>{t("phone")} *<input name="phone" required defaultValue={me.phone ?? ""} className={box} /></label></div>
      </div>
      {e && <p className="text-sm text-alert-ink">{u.has(`err_${e}`) ? u(`err_${e}`, { detail: d ?? "" }) : e}</p>}
      <PendingButton className="w-full rounded-lg bg-blue py-4 text-lg font-bold text-white" pending={u("repReading")}>{u("repNext")}</PendingButton>
    </form>
  );
}
