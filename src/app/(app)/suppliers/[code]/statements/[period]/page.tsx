import { notFound, redirect } from "next/navigation";
import { getLocale, getTranslations } from "next-intl/server";
import { prisma } from "@/lib/db";
import { currentEmployee } from "@/server/auth";
import { can, hasRole } from "@/lib/caps";
import { rewriteStatement, signStatementAsUs, statementOf } from "@/server/partner-statement";
import { StatementSheet, statementWords } from "@/components/StatementSheet";
import { PrintButton } from "@/components/PrintButton";
import { PageHeader, btnGhost, btnPrimary } from "@/components/ui";
import { errorCode } from "@/lib/errors";

export const dynamic = "force-dynamic";

/** 月度对账单, our side (朱总 2026-12-24): the same sheet the partner sees; the MD or finance signs, purchasing may have it written again. */
export default async function SupplierStatementPage({ params, searchParams }: { params: Promise<{ code: string; period: string }>; searchParams: Promise<{ e?: string; ok?: string }> }) {
  const [{ code, period }, { e, ok }] = await Promise.all([params, searchParams]);
  const me = await currentEmployee();
  if (!can.purchase(me) && !hasRole(me, "MD", "FINANCE")) notFound();
  const sup = await prisma.supplier.findUnique({ where: { code }, select: { id: true, name: true } });
  const s = sup ? await statementOf(sup.id, period) : null;
  if (!sup || !s) notFound();
  const [u, locale] = await Promise.all([getTranslations("ui"), getLocale()]);
  const back = `/suppliers/${code}/statements/${period}`;
  async function sign() { "use server"; const me = await currentEmployee(); try { await signStatementAsUs({ actorCode: me.code, supplierId: sup!.id, period }); } catch (err) { redirect(`${back}?e=${encodeURIComponent(errorCode(err).split(":")[0])}`); } redirect(`${back}?ok=1`); }
  async function again() { "use server"; const me = await currentEmployee(); try { await rewriteStatement({ actorCode: me.code, supplierId: sup!.id, period }); } catch (err) { redirect(`${back}?e=${encodeURIComponent(errorCode(err).split(":")[0])}`); } redirect(`${back}?ok=2`); }
  const maySign = hasRole(me, "MD", "FINANCE") && !s.ourSignedAt, mayRewrite = hasRole(me, "MD", "FINANCE", "PURCHASING") && s.state !== "SIGNED";
  return (
    <div className="space-y-3 min-[1700px]:max-w-[1560px]">
      <div className="print:hidden"><PageHeader back={{ href: `/suppliers/${code}`, label: sup.name }} title={<span>{u("st_title")} <span className="font-mono">{s.period}</span></span>}
        actions={<>{mayRewrite && <form action={again}><button className={btnGhost} data-rewrite>{u("st_rewrite")}</button></form>}<PrintButton label={u("st_print")} className={btnGhost} />{maySign && <form action={sign}><button className={btnPrimary} data-our-sign>{u("st_ourSign")}</button></form>}</>} /></div>
      {ok && <p className="rounded-lg border border-[#BFE3CB] bg-[#F1FAF4] p-3 text-sm font-semibold text-[#1F8A4C] print:hidden">{u(ok === "2" ? "st_rewritten" : "st_signedOk")}</p>}
      {e && <p className="rounded-lg border border-alert-ink/40 bg-white p-3 text-sm text-alert-ink print:hidden">{u.has(`err_${e}`) ? u(`err_${e}`) : e}</p>}
      <StatementSheet s={s} locale={locale} t={statementWords(u)} />
    </div>
  );
}
