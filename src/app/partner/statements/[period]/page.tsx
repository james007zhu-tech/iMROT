import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { getLocale, getTranslations } from "next-intl/server";
import { currentPartner } from "@/server/auth";
import { disputeStatement, signStatementAsPartner, statementOf } from "@/server/partner-statement";
import { StatementSheet, statementWords } from "@/components/StatementSheet";
import { PrintButton } from "@/components/PrintButton";
import { PendingButton } from "@/components/PendingButton";
import { errorCode } from "@/lib/errors";

export const dynamic = "force-dynamic";

/** 月度对账单, from the partner's chair (朱总 2026-12-24): read it, sign it — or say what is wrong. */
export default async function PartnerStatementPage({ params, searchParams }: { params: Promise<{ period: string }>; searchParams: Promise<{ e?: string; ok?: string }> }) {
  const [{ period }, { e, ok }] = await Promise.all([params, searchParams]);
  const me = await currentPartner();
  const s = await statementOf(me.supplierId, period);
  if (!s) notFound();
  const [u, locale] = await Promise.all([getTranslations("ui"), getLocale()]);
  const back = `/partner/statements/${period}`;
  async function sign(form: FormData) { "use server"; const me = await currentPartner(); try { await signStatementAsPartner(me, period, String(form.get("name") ?? "")); } catch (err) { redirect(`${back}?e=${encodeURIComponent(errorCode(err).split(":")[0])}`); } redirect(`${back}?ok=1`); }
  async function object(form: FormData) { "use server"; const me = await currentPartner(); try { await disputeStatement(me, period, String(form.get("note") ?? "")); } catch (err) { redirect(`${back}?e=${encodeURIComponent(errorCode(err).split(":")[0])}`); } redirect(`${back}?ok=2`); }
  const unpriced = s.lines.some((l) => l.unpriced);
  return (
    <div className="space-y-3">
      <div className="flex items-center gap-2 print:hidden"><Link href="/partner" className="inline-flex min-h-11 items-center rounded-lg border border-navy/45 bg-white px-3">←</Link><h1 className="flex-1 text-lg font-bold">{u("st_title")} <span className="font-mono">{s.period}</span></h1><PrintButton label={u("st_print")} /></div>
      {ok && <p className="rounded-lg border border-[#BFE3CB] bg-[#F1FAF4] p-3 text-sm font-semibold text-[#1F8A4C] print:hidden">{u(ok === "2" ? "st_objected" : "st_signedOk")}</p>}
      {e && <p className="rounded-lg border border-alert-ink/40 bg-white p-3 text-sm text-alert-ink print:hidden">{u.has(`err_${e}`) ? u(`err_${e}`) : e}</p>}
      <StatementSheet s={s} locale={locale} t={statementWords(u)} />
      {!s.partnerSignedAt && <div className="grid gap-3 print:hidden lg:grid-cols-2" data-sign-forms>
        <form action={sign} className="rounded-lg border bg-white p-3">
          <h2 className="font-semibold">{u("st_agree")}</h2>
          {unpriced ? <p className="mt-1 text-sm text-[#B26A00]">{u("err_STATEMENT_UNPRICED")}</p> : me.admin ? <p className="mt-1 text-sm text-navy/70">{u("err_STATEMENT_SIGN_OWN")}</p> : <>
            <label className="mt-2 block text-sm font-semibold">{u("st_signer")}<input name="name" required defaultValue={me.name} className="mt-1 w-full rounded border px-3 py-2.5 text-base font-normal" /></label>
            <PendingButton className="mt-3 w-full rounded-lg bg-blue py-3 text-lg font-bold text-white" pending="…">{u("st_signGo")}</PendingButton></>}
        </form>
        {!me.admin && <form action={object} className="rounded-lg border bg-white p-3">
          <h2 className="font-semibold">{u("st_disagree")}</h2>
          <label className="mt-2 block text-sm font-semibold">{u("st_note")}<textarea name="note" required rows={2} defaultValue={s.partnerNote ?? ""} className="mt-1 w-full rounded border px-3 py-2.5 text-base font-normal" /></label>
          <PendingButton className="mt-3 w-full rounded-lg border border-navy/45 bg-white py-3 font-bold text-navy" pending="…">{u("st_objectGo")}</PendingButton>
        </form>}
      </div>}
    </div>
  );
}
