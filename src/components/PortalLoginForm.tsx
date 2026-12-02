import { getTranslations } from "next-intl/server";
import Link from "next/link";
import { PasswordInput } from "@/components/PasswordInput";
import { portalLogin } from "@/app/portal/login/actions";

/** The form itself — the general door and each customer's own door show the same one. */
export async function PortalLoginForm({ e, next, door, title }: { e?: string; next?: string; door?: string; title?: React.ReactNode }) {
  const t = await getTranslations("common");
  return (
    <form action={portalLogin} className="space-y-3 rounded-lg border bg-white p-4">
      <input type="hidden" name="next" value={next ?? ""} />
      <input type="hidden" name="door" value={door ?? ""} />
      <h1 className="text-base font-semibold text-navy">{title ?? t("portalSignIn")}</h1>
      <input name="login" autoCapitalize="characters" autoCorrect="off" autoComplete="username" placeholder={t("login")} className="w-full rounded border px-3 py-3 text-base" required />
      <PasswordInput name="password" autoComplete="current-password" placeholder={t("password")} className="w-full rounded border px-3 py-3 text-base" required label={{ show: t("pwShow"), hide: t("pwHide") }} />
      {e && <p className="text-sm text-alert-ink">{t(e === "wait" ? "loginWait" : "invalidPortalLogin")}</p>}
      <button className="w-full rounded bg-blue py-3 text-base text-white">{t("ok")}</button>
      <Link href="/portal/register" className="block rounded border border-navy/40 py-3 text-center text-base font-semibold text-navy">{t("portalRegister")}</Link>
      {!door && <Link href="/login" className="block text-center text-sm text-blue">{t("staffSignInLink")}</Link>}
    </form>
  );
}
