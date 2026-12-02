import { redirect } from "next/navigation";
import { getTranslations } from "next-intl/server";
import { PasswordInput } from "@/components/PasswordInput";
import { signInPartner } from "@/server/auth";
import { acceptPartnerInvite, partnerInviteOf } from "@/server/partner-portal";
import { errorCode } from "@/lib/errors";

export const dynamic = "force-dynamic";

/** The one-time link of a new partner account: the person sees their sign-in name and sets their own password. */
export default async function PartnerStart({ searchParams }: { searchParams: Promise<{ t?: string; e?: string }> }) {
  const { t: token = "", e } = await searchParams;
  const [t, u] = await Promise.all([getTranslations("common"), getTranslations("ui")]);
  const l = await partnerInviteOf(token);
  if (!l) return <div className="rounded-lg border bg-white p-4"><h1 className="text-base font-semibold text-navy">{u("portalLinkDeadTitle")}</h1><p className="mt-2 text-sm text-navy/80">{u("portalLinkDead")}</p></div>;
  async function start(form: FormData) {
    "use server";
    const token = String(form.get("t") || ""), pw = String(form.get("password") || "");
    if (pw !== String(form.get("again") || "")) redirect(`/partner/start?t=${encodeURIComponent(token)}&e=PW_DIFFER`);
    let login = "";
    try { login = (await acceptPartnerInvite(token, pw)).login; } catch (err) { redirect(`/partner/start?t=${encodeURIComponent(token)}&e=${errorCode(err).split(":")[0]}`); }
    await signInPartner(login, pw);
    redirect("/partner");
  }
  return (
    <form action={start} className="space-y-3 rounded-lg border bg-white p-4">
      <input type="hidden" name="t" value={token} />
      <h1 className="text-base font-semibold text-navy">{u("portalStartTitle")}</h1>
      <p className="text-sm text-navy/80">{l.supplier.name} · {l.name}</p>
      <div className="rounded-lg bg-[#F4F7FB] p-3 text-sm"><span className="text-navy/70">{u("portalYourLogin")}</span> <b className="ml-1 font-mono text-base">{l.login}</b></div>
      <PasswordInput name="password" autoComplete="new-password" placeholder={u("portalNewPw")} className="w-full rounded border px-3 py-3 text-base" required label={{ show: t("pwShow"), hide: t("pwHide") }} />
      <PasswordInput name="again" autoComplete="new-password" placeholder={u("portalNewPwAgain")} className="w-full rounded border px-3 py-3 text-base" required label={{ show: t("pwShow"), hide: t("pwHide") }} />
      <p className="text-xs text-navy/65">{u("portalPwRule")}</p>
      {e && <p className="text-sm text-alert-ink">{u.has(`err_${e}`) ? u(`err_${e}`, { detail: "" }) : e}</p>}
      <button className="w-full rounded bg-blue py-3 text-base font-semibold text-white">{u("portalStartGo")}</button>
    </form>
  );
}
