import Link from "next/link";
import { redirect } from "next/navigation";
import { getTranslations } from "next-intl/server";
import { PendingButton } from "@/components/PendingButton";
import { confirmSignup, signupByToken, type Company } from "@/server/portal-desk";
import { errorCode } from "@/lib/errors";

export const dynamic = "force-dynamic";

/** 客户自助注册, step two: what we read from the papers, for the person to check and correct — then the company is filed. */
export default async function RegisterCheck({ params, searchParams }: { params: Promise<{ token: string }>; searchParams: Promise<{ e?: string; d?: string }> }) {
  const [{ token }, { e, d }] = await Promise.all([params, searchParams]);
  const [t, u] = await Promise.all([getTranslations("common"), getTranslations("ui")]);
  const s = await signupByToken(token);
  if (!s) redirect("/portal/register");
  const card = "space-y-3 rounded-lg border bg-white p-4";
  if (s.status === "DONE") return <div className={card}><h1 className="text-base font-semibold text-navy">{u("regDoneTitle")}</h1><p className="text-sm">{u("regDone", { email: s.email })}</p><Link href="/portal/login" className="block rounded bg-blue py-3 text-center text-base text-white">{t("portalSignIn")}</Link></div>;
  if (s.status === "PENDING") return <div className={card}><h1 className="text-base font-semibold text-navy">{u("regPendingTitle")}</h1><p className="text-sm">{u("regPending", { email: s.email })}</p></div>;
  if (s.status !== "DRAFT") return <div className={card}><h1 className="text-base font-semibold text-navy">{u("regRejectedTitle")}</h1><p className="text-sm">{u("regRejected")}</p></div>;
  const c = s.company as Company, read = !!s.reading;
  async function go(form: FormData) {
    "use server";
    const v = (k: string) => String(form.get(k) ?? "");
    try { await confirmSignup(token, { name: v("name"), nameLocal: v("nameLocal"), taxId: v("taxId"), branchCode: v("branchCode"), address: v("address"), phone: v("phone") }); }
    catch (err) { const c = errorCode(err); redirect(`/portal/register/${token}?e=${encodeURIComponent(c.split(":")[0])}&d=${encodeURIComponent(c.split(":").slice(1).join(":").slice(0, 80))}`); }
    redirect(`/portal/register/${token}`);
  }
  const box = "mt-1 w-full rounded border px-3 py-3 text-base font-normal", lab = "block text-sm font-semibold";
  return (
    <form action={go} className={card}>
      <h1 className="text-base font-semibold text-navy">{u("regCheckTitle")}</h1>
      <p className="text-sm text-navy/80">{read ? u("regCheckRead") : u("regCheckNotRead")}</p>
      <label className={lab}>{u("regCompany")} *<input name="name" required defaultValue={c.name ?? ""} className={box} /></label>
      <label className={lab}>{u("regCompanyLocal")}<input name="nameLocal" defaultValue={c.nameLocal ?? ""} className={box} /></label>
      <div className="grid grid-cols-3 gap-2">
        <label className={`${lab} col-span-2`}>{t("taxId")} *<input name="taxId" required inputMode="numeric" defaultValue={c.taxId ?? ""} className={`${box} font-mono`} /></label>
        <label className={lab}>{u("branchCode")}<input name="branchCode" inputMode="numeric" defaultValue={c.branchCode ?? "00000"} className={`${box} font-mono`} /></label>
      </div>
      <label className={lab}>{t("address")}<textarea name="address" rows={2} defaultValue={c.address ?? ""} className={box} /></label>
      <label className={lab}>{u("regCompanyPhone")}<input name="phone" defaultValue={c.phone ?? ""} className={box} /></label>
      <div className="rounded-lg bg-[#F4F7FB] p-3 text-sm"><div>{u("regYou")}：{s.contactName}{s.phone ? ` · ${s.phone}` : ""}</div><div>{u("regLogin")}：<b className="font-mono">{s.email}</b></div><div className="text-navy/70">{u("regFiles", { n: (s.files as object[]).length })}</div></div>
      {e && <p className="text-sm text-alert-ink">{u.has(`err_${e}`) ? u(`err_${e}`, { detail: d ?? "" }) : e}</p>}
      <PendingButton className="w-full rounded bg-blue py-3 text-base text-white" pending={u("regSaving")}>{u("regConfirm")}</PendingButton>
    </form>
  );
}
