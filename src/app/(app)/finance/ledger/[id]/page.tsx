import { notFound } from "next/navigation";
import { getTranslations } from "next-intl/server";
import { prisma } from "@/lib/db";
import { currentEmployee } from "@/server/auth";
import { payAccounts } from "@/server/pay";
import { ledgerHints } from "@/server/ledger";
import { Flash } from "@/components/Flash";
import { LedgerForm } from "@/components/LedgerForm";
import { ReportFiles } from "@/components/ReportFiles";
import { Card, PageHeader, Tag, inputCls } from "@/components/ui";
import { correctAction, reviewAction, voidAction } from "../actions";

export const dynamic = "force-dynamic";

/** One line of the book: correct it (every change kept), have it checked by somebody else, or void it with a reason. Never deleted. */
export default async function LedgerLine({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<{ error?: string; ok?: string }> }) {
  const [{ id }, { error, ok }] = await Promise.all([params, searchParams]);
  const [me, t, c] = await Promise.all([currentEmployee(), getTranslations("ledger"), getTranslations("nav")]);
  const e = await prisma.ledgerEntry.findUnique({ where: { id } });
  if (!e || e.entityId !== me.entityId) notFound();
  const [accounts, hints, people] = await Promise.all([payAccounts(me.entityId), ledgerHints(me.entityId).catch((e) => { console.error("[ledger] hints", e); return { subs: {}, payees: [], hands: [] }; }), prisma.employee.findMany({ select: { code: true, name: true, nameLocal: true } })]);
  const who = (code?: string | null) => { const p = code ? people.find((x) => x.code === code) : null; return p ? p.nameLocal || p.name : code ?? ""; };
  const when = (d?: Date | string | null) => (d ? new Date(new Date(d).getTime() + 7 * 3600_000).toISOString().slice(0, 16).replace("T", " ") : "");
  const dupOf = error?.startsWith("LEDGER_MAYBE_DUPLICATE:") ? error.split(":").slice(1).join(":") : undefined;
  const history = (e.history as { at: string; by: string; changes: Record<string, [string, string]>; added?: string[] }[] | null) ?? [];
  const files = (e.attachments as { name: string; url: string }[] | null) ?? [];
  const mayReview = !e.voidedAt && !e.reviewedAt && e.createdBy !== me.code && e.updatedBy !== me.code;
  const correct = correctAction.bind(null, e.id), review = reviewAction.bind(null, e.id), voidIt = voidAction.bind(null, e.id);
  const day = e.day.toISOString().slice(0, 10);
  return (
    <div className="space-y-4">
      <PageHeader back={{ href: `/finance?m=${day.slice(0, 7)}`, label: c("ledger") }} title={`${day} · ${e.direction === "IN" ? t("in") : t("out")} ${e.currency} ${Number(e.amount).toLocaleString("en-US", { minimumFractionDigits: 2 })}`}
        badge={e.voidedAt ? <Tag>{t("voided")}</Tag> : e.reviewedAt ? <Tag>✓ {t("reviewed")}</Tag> : <Tag>{t("notReviewed")}</Tag>} />
      <Flash ok={ok} error={error} />
      <p className="text-sm text-navy/70" data-made>{t("madeBy", { by: who(e.createdBy), at: when(e.createdAt) })}{e.source === "IMPORT" ? ` · ${t("imported")}` : ""}{e.reviewedAt ? ` · ${t("reviewedBy", { by: who(e.reviewedBy), at: when(e.reviewedAt) })}` : ""}</p>
      {e.voidedAt && <p className="rounded-lg border border-alert bg-alert/10 p-2 text-sm text-alert-ink">{t("voidedBy", { by: who(e.voidedBy), at: when(e.voidedAt), reason: e.voidReason ?? "" })}</p>}
      {mayReview && <form action={review} className="flex items-center gap-3 rounded-lg border border-blue/40 bg-blue/5 p-2 text-sm"><span className="flex-1 text-navy">{t("reviewAsk")}</span><button className="rounded-lg bg-blue px-3 py-1.5 font-semibold text-white">{t("review")}</button></form>}
      <ReportFiles files={files} title={t("files")} />
      {!e.voidedAt && (
        <Card title={t("correct")}>
          <LedgerForm id="lf" action={correct} accounts={accounts} hints={hints} dupOf={dupOf}
            values={{ day, direction: e.direction, account: e.account, currency: e.currency, amount: Number(e.amount).toFixed(2), category: e.category, sub: e.sub ?? "", item: e.item ?? "", payee: e.payee ?? "", detail: e.detail ?? "", voucherNo: e.voucherNo ?? "", handledBy: e.handledBy ?? "", reimburse: e.reimburse, note: e.note ?? "" }} />
        </Card>
      )}
      {history.length > 0 && (
        <Card title={t("history", { n: history.length })}>
          <ul className="space-y-1.5 text-sm" data-history>
            {history.map((h, i) => <li key={i}><b className="text-navy">{when(h.at)} {who(h.by)}</b>{" "}<span className="text-navy/80">{Object.entries(h.changes).map(([k, [a, b]]) => `${t.has(k) ? t(k) : k}：${a || "—"} → ${b || "—"}`).join("；")}{h.added?.length ? `；${t("added", { n: h.added.length })}` : ""}</span></li>)}
          </ul>
        </Card>
      )}
      {!e.voidedAt && (
        <form action={voidIt} className="flex flex-wrap items-center gap-2 rounded-lg border p-2 text-sm">
          <span className="text-navy/70">{t("voidAsk")}</span>
          <input name="reason" required placeholder={t("voidReason")} className={`${inputCls} max-w-sm flex-1`} />
          <button className="rounded-lg border border-alert px-3 py-1.5 text-alert-ink">{t("void")}</button>
        </form>
      )}
    </div>
  );
}
