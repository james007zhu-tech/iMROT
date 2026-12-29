import { redirect } from "next/navigation";
import { getTranslations } from "next-intl/server";
import { PasswordInput } from "@/components/PasswordInput";
import { signInPartner } from "@/server/auth";
import { blocked, clientAddress, noteFailure, noteSuccess } from "@/server/login-guard";

export const dynamic = "force-dynamic";

/** The partners' sign-in: the name DCiT gave (STH…-1) and the password the person chose. */
export default async function PartnerLogin({ searchParams }: { searchParams: Promise<{ e?: string; next?: string }> }) {
  const { e, next } = await searchParams;
  // 免登录链接上的「登录填写」(rule 130): after the sign-in the supplier lands on that inquiry — only an address of the parts pages is honoured
  const to = next && /^\/partner\/parts\/by\/[A-Za-z0-9_-]{16,64}$/.test(next) ? next : "";
  const [t, u] = await Promise.all([getTranslations("common"), getTranslations("ui")]);
  async function go(form: FormData) {
    "use server";
    const login = String(form.get("login") ?? "").trim(), from = await clientAddress();
    if (blocked(`partner:${login}`, from)) redirect("/partner/login?e=wait");
    const ok = await signInPartner(login, String(form.get("password") ?? ""));
    if (ok) noteSuccess(`partner:${login}`); else noteFailure(`partner:${login}`, from);
    const back = String(form.get("next") ?? ""), safe = /^\/partner\/parts\/by\/[A-Za-z0-9_-]{16,64}$/.test(back) ? back : "";
    redirect(ok ? safe || "/partner" : `/partner/login?e=1${safe ? `&next=${encodeURIComponent(safe)}` : ""}`);
  }
  return (
    <form action={go} className="space-y-3 rounded-lg border bg-white p-4">
      {to && <input type="hidden" name="next" value={to} />}
      <h1 className="text-base font-semibold text-navy">{u("ptLoginTitle")}</h1>
      <p className="text-sm text-navy/75">{u("ptLoginHint")}</p>
      <input name="login" autoCapitalize="characters" autoCorrect="off" autoComplete="username" placeholder={u("ptLoginName")} className="w-full rounded border px-3 py-3 font-mono text-base" required />
      <PasswordInput name="password" autoComplete="current-password" placeholder={t("password")} className="w-full rounded border px-3 py-3 text-base" required label={{ show: t("pwShow"), hide: t("pwHide") }} />
      {e && <p className="text-sm text-alert-ink">{u(e === "wait" ? "ptLoginWait" : "ptLoginWrong")}</p>}
      <button className="w-full rounded bg-blue py-3 text-base font-semibold text-white">{t("ok")}</button>
    </form>
  );
}
