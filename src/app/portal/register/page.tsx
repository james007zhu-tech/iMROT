import Link from "next/link";
import { redirect } from "next/navigation";
import { getLocale, getTranslations } from "next-intl/server";
import { PasswordInput } from "@/components/PasswordInput";
import { PendingButton } from "@/components/PendingButton";
import { blocked, clientAddress, noteFailure } from "@/server/login-guard";
import { startSignup } from "@/server/portal-desk";
import { takeFiles } from "@/server/portal-files";
import { errorCode } from "@/lib/errors";

export const dynamic = "force-dynamic";

/**
 * 客户自助注册 (朱总 2026-12-02), step one: the company's papers and who is asking. Nothing is filed here — the papers
 * are read and the person checks the reading on the next page.
 */
export default async function Register({ searchParams }: { searchParams: Promise<{ e?: string; d?: string }> }) {
  const { e, d } = await searchParams;
  const [t, u, locale] = await Promise.all([getTranslations("common"), getTranslations("ui"), getLocale()]);
  async function go(form: FormData) {
    "use server";
    const from = await clientAddress();
    if (blocked(`signup:${from}`, from)) redirect("/portal/register?e=SIGNUP_WAIT");
    noteFailure(`signup:${from}`, from); // every try counts: a door that files companies is not to be hammered
    if (String(form.get("password") ?? "") !== String(form.get("again") ?? "")) redirect("/portal/register?e=PW_DIFFER");
    let token = "";
    try {
      const files = [...(await takeFiles(form, "dbd", "reg", 3)).map((f) => ({ ...f, kind: "DBD" as const })), ...(await takeFiles(form, "pp20", "reg", 3)).map((f) => ({ ...f, kind: "PP20" as const })), ...(await takeFiles(form, "bank", "reg", 2)).map((f) => ({ ...f, kind: "BANK" as const }))];
      token = (await startSignup({ files, contactName: String(form.get("contactName") ?? ""), phone: String(form.get("phone") ?? ""), email: String(form.get("email") ?? ""), password: String(form.get("password") ?? ""), locale: String(form.get("locale") ?? "th"), address: from })).token;
    } catch (err) { const c = errorCode(err); redirect(`/portal/register?e=${encodeURIComponent(c.split(":")[0])}&d=${encodeURIComponent(c.split(":").slice(1).join(":").slice(0, 80))}`); }
    redirect(`/portal/register/${token}`);
  }
  const box = "w-full rounded border px-3 py-3 text-base", file = "block w-full text-sm file:mr-3 file:rounded file:border file:border-navy/40 file:bg-white file:px-3 file:py-2";
  return (
    <form action={go} className="space-y-3 rounded-lg border bg-white p-4">
      <input type="hidden" name="locale" value={locale} />
      <h1 className="text-base font-semibold text-navy">{u("regTitle")}</h1>
      <p className="text-sm text-navy/80">{u("regIntro")}</p>
      <label className="block text-sm font-semibold">{u("regDbd")} *<input type="file" name="dbd" accept="image/*,application/pdf" multiple required className={`${file} mt-1 font-normal`} /></label>
      <label className="block text-sm font-semibold">{u("regPp20")}<input type="file" name="pp20" accept="image/*,application/pdf" multiple className={`${file} mt-1 font-normal`} /></label>
      <label className="block text-sm font-semibold">{u("regBank")}<input type="file" name="bank" accept="image/*,application/pdf" className={`${file} mt-1 font-normal`} /></label>
      <hr className="border-hair" />
      <input name="contactName" required placeholder={`${u("regYourName")} *`} autoComplete="name" className={box} />
      <input name="phone" placeholder={t("phone")} autoComplete="tel" className={box} />
      <input name="email" type="email" required placeholder={`${u("regEmail")} *`} autoComplete="email" className={box} />
      <PasswordInput name="password" autoComplete="new-password" placeholder={u("portalNewPw")} className={box} required label={{ show: t("pwShow"), hide: t("pwHide") }} />
      <PasswordInput name="again" autoComplete="new-password" placeholder={u("portalNewPwAgain")} className={box} required label={{ show: t("pwShow"), hide: t("pwHide") }} />
      <p className="text-xs text-navy/65">{u("portalPwRule")}</p>
      {e && <p className="text-sm text-alert-ink">{u.has(`err_${e}`) ? u(`err_${e}`, { detail: d ?? "" }) : e}</p>}
      <PendingButton className="w-full rounded bg-blue py-3 text-base text-white" pending={u("regReading")}>{u("regNext")}</PendingButton>
      <Link href="/portal/login" className="block text-center text-sm text-blue">{u("regHaveAccount")}</Link>
    </form>
  );
}
