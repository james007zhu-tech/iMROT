import Link from "next/link";
import { getTranslations } from "next-intl/server";
import { prisma } from "@/lib/db";
import { currentEmployee } from "@/server/auth";
import { hasRole } from "@/lib/caps";
import { cashJournal } from "@/server/fin-report";
import { Flash } from "@/components/Flash";
import { Card, PageHeader } from "@/components/ui";
import { setReimburseAction } from "./ledger/actions";
import { REIMBURSE } from "@/lib/ledger";
import { TableAlign } from "@/components/TableAlign";

export const dynamic = "force-dynamic";

const SOURCES = ["all", "book", "papers", "old"] as const;
const small = "rounded-lg border border-navy/25 bg-white px-2 py-1.5 text-sm text-navy";
const sourceOf = (href: string) => (href.startsWith("/finance/ledger/") ? "book" : href.startsWith("/documents/legacy/") ? "old" : "papers");

/**
 * 帐目明细 (朱总 2026-12-14: "不能记账，也没有记录" → "做"). One month of the company's money, account by account:
 * what finance wrote in the book, what the system's papers booked (receipts, supplier payments, paid claims, payroll for
 * the MD), and the old system's book before 2026-11-20 — the same rows as the cash journal of the finance report.
 */
export default async function Ledger({ searchParams }: { searchParams: Promise<{ m?: string; acc?: string; dir?: string; src?: string; q?: string; ok?: string; error?: string }> }) {
  const sp = await searchParams;
  const [me, t, c] = await Promise.all([currentEmployee(), getTranslations("ledger"), getTranslations("nav")]);
  const md = hasRole(me, "MD");
  const nowMonth = new Date(Date.now() + 7 * 3600_000).toISOString().slice(0, 7);
  const month = /^\d{4}-\d{2}$/.test(sp.m ?? "") ? sp.m! : nowMonth;
  const [y, mo] = month.split("-").map(Number);
  const range = { from: `${month}-01`, to: new Date(Date.UTC(y, mo, 0)).toISOString().slice(0, 10) };
  const shift = (n: number) => new Date(Date.UTC(y, mo - 1 + n, 1)).toISOString().slice(0, 7);
  const j = await cashJournal(me.entityId, range, { withPayroll: md });
  const src = (SOURCES as readonly string[]).includes(sp.src ?? "") ? sp.src! : "all";
  const q = (sp.q ?? "").trim().toLowerCase();
  const backHref = `/finance?${new URLSearchParams(Object.entries({ m: sp.m, acc: sp.acc, dir: sp.dir, src: sp.src, q: sp.q }).filter(([, v]) => !!v) as [string, string][]).toString()}`;
  const rows = j.accounts.flatMap((a) => a.rows.map((r) => ({ ...r, accLabel: a.label })))
    .filter((r) => (!sp.acc || r.account === sp.acc) && (!sp.dir || (sp.dir === "IN" ? r.inAmt > 0 : r.outAmt > 0)) && (src === "all" || sourceOf(r.href) === src))
    .filter((r) => !q || `${r.no} ${r.who} ${r.ref}`.toLowerCase().includes(q))
    .sort((a, b) => a.date.getTime() - b.date.getTime());
  const ids = rows.filter((r) => sourceOf(r.href) === "book").map((r) => r.href.split("/").pop()!);
  const book = new Map((ids.length ? await prisma.ledgerEntry.findMany({ where: { id: { in: ids } }, select: { id: true, detail: true, reviewedBy: true, source: true, reimburse: true } }) : []).map((x) => [x.id, x]));
  const [waiting, voided] = await Promise.all([
    prisma.ledgerEntry.count({ where: { entityId: me.entityId, voidedAt: null, reviewedAt: null } }),
    prisma.ledgerEntry.count({ where: { entityId: me.entityId, voidedAt: { not: null }, day: { gte: new Date(`${range.from}T00:00:00Z`), lte: new Date(`${range.to}T00:00:00Z`) } } }),
  ]);
  const money = (n: number) => n.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  const day = (d: Date) => new Date(d.getTime() + 7 * 3600_000).toISOString().slice(5, 10);
  const link = (o: Record<string, string | undefined>) => `/finance?${new URLSearchParams(Object.entries({ m: month, acc: sp.acc, dir: sp.dir, src: sp.src, q: sp.q, ...o }).filter(([, v]) => v) as [string, string][])}`;
  const tag = (href: string, no: string) => { const s = sourceOf(href); return s === "book" ? t("srcBook") : s === "old" ? t("srcOld") : no.split(" ")[0].replace(/\d.*$/, "") || t("srcPapers"); };
  return (
    <div className="space-y-4">
      <PageHeader title={c("ledger")} newHref="/finance/ledger/new" newLabel={t("new")}
        actions={<span className="flex flex-wrap gap-4 text-sm"><Link href="/finance/ledger/import" className="text-blue hover:underline">{t("import")} →</Link><Link href="/finance/invoices" className="text-blue hover:underline">{t("invoices")} →</Link><Link href="/finance/reports#cash" className="text-blue hover:underline">{t("report")} →</Link></span>} />
      <Flash ok={sp.ok} error={sp.error} />
      <div className="flex flex-wrap items-center gap-2">
        <Link href={link({ m: shift(-1) })} className="rounded-lg border px-3 py-1.5 text-sm text-navy hover:bg-tint">‹ {shift(-1)}</Link>
        <b className="px-2 text-navy">{month}</b>
        {month < nowMonth && <Link href={link({ m: shift(1) })} className="rounded-lg border px-3 py-1.5 text-sm text-navy hover:bg-tint">{shift(1)} ›</Link>}
        <form className="ml-auto flex flex-wrap items-center gap-2" action="/finance">
          <input type="hidden" name="m" value={month} />
          <select name="acc" defaultValue={sp.acc ?? ""} className={small}><option value="">{t("allAccounts")}</option>{j.options.map((a) => <option key={a.id} value={a.id}>{a.label}</option>)}</select>
          <select name="dir" defaultValue={sp.dir ?? ""} className={small}><option value="">{t("inAndOut")}</option><option value="IN">{t("in")}</option><option value="OUT">{t("out")}</option></select>
          <select name="src" defaultValue={src} className={small}>{SOURCES.map((s) => <option key={s} value={s}>{t(`src_${s}`)}</option>)}</select>
          <input name="q" defaultValue={sp.q ?? ""} placeholder={t("search")} className={`${small} w-44`} />
          <button className="rounded-lg bg-navy px-3 py-1.5 text-sm text-white">{t("filter")}</button>
        </form>
      </div>
      {waiting > 0 && <p className="rounded-lg border border-blue/40 bg-blue/5 px-3 py-2 text-sm text-navy">{t("toReview", { n: waiting })}</p>}
      <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-3" data-accounts>
        {j.accounts.map((a) => (
          <Link key={`${a.account}|${a.currency}`} href={link({ acc: a.account || undefined })} className={`rounded-xl border bg-white px-3 py-2 hover:border-blue ${sp.acc === a.account ? "border-blue" : ""}`}>
            <div className="flex items-baseline justify-between gap-2"><b className={`text-sm ${a.label ? "text-navy" : "text-alert-ink"}`}>{a.label || t("noAccount")}</b><span className="text-xs text-navy/60">{a.currency}</span></div>
            <div className="mt-1 grid grid-cols-4 gap-1 text-[12px] tabular-nums text-navy/70">
              <span>{t("opening")}<br /><b className="text-navy">{money(a.opening)}</b></span><span>{t("in")}<br /><b className="text-[#1E7A44]">{money(a.inAmt)}</b></span>
              <span>{t("out")}<br /><b className="text-alert-ink">{money(a.outAmt)}</b></span><span>{t("closing")}<br /><b className="text-navy">{money(a.closing)}</b></span>
            </div>
          </Link>
        ))}
      </div>
      <Card title={t("lines", { n: rows.length })}>
        {rows.length === 0 ? <p className="text-sm text-navy/60">{t("none")}</p> : (
          <div className="overflow-x-auto">
            <table className="w-full min-w-[820px] text-[13px]" data-ledger>
              <TableAlign />
              <thead><tr className="border-b text-left text-navy/70"><th className="py-2 pr-2">{t("day")}</th><th className="pr-2">{t("account")}</th><th className="pr-2 text-right">{t("in")}</th><th className="pr-2 text-right">{t("out")}</th><th className="pr-2">{t("category")}</th><th className="pr-2">{t("payeeDetail")}</th><th className="pr-2">{t("voucher")}</th><th className="pr-2">{t("reimburse")}</th><th className="pr-2">{t("source")}</th></tr></thead>
              <tbody>
                {rows.map((r, i) => {
                  const s = sourceOf(r.href), id = s === "book" ? r.href.split("/").pop()! : "", b = book.get(id);
                  return (
                    <tr key={`${r.href}-${i}`} data-src={s} className="border-b border-navy/10 align-top">
                      <td className="whitespace-nowrap py-1.5 pr-2 tabular-nums">{day(r.date)}</td>
                      <td className="whitespace-nowrap pr-2 text-navy/70">{(r.accLabel || "—").split(" · ")[0]}</td>
                      <td className="whitespace-nowrap pr-2 text-right tabular-nums text-[#1E7A44]">{r.inAmt ? money(r.inAmt) : ""}</td>
                      <td className="whitespace-nowrap pr-2 text-right tabular-nums text-alert-ink">{r.outAmt ? money(r.outAmt) : ""}{r.currency !== "THB" ? <span className="ml-1 text-xs text-navy/60">{r.currency}</span> : null}</td>
                      <td className="pr-2">{s === "papers" ? "" : r.ref.replace(/ · （未分类）$/, "")}</td>
                      <td className="max-w-[320px] pr-2">{r.who}{b?.detail && b.detail !== r.who ? <span className="block text-xs text-navy/60">{b.detail}</span> : null}</td>
                      <td className="whitespace-nowrap pr-2 font-mono text-xs">{s === "papers" ? "" : r.no === "帐目" || r.no === "原系统" ? "" : r.no}</td>
                      <td className="whitespace-nowrap pr-2">{s === "book" && b ? <form action={setReimburseAction.bind(null, id, backHref)} data-nodraft data-reimburse={id} className="flex items-center gap-1"><select name="reimburse" defaultValue={b.reimburse} aria-label={t("reimburse")} className={`rounded border px-1 py-0.5 text-xs ${b.reimburse === "NEEDED" ? "border-alert-ink text-alert-ink" : b.reimburse === "DONE" ? "border-[#1E7A44] text-[#1E7A44]" : "text-navy/70"}`}>{REIMBURSE.map((x) => <option key={x} value={x}>{t(`reimburse_${x}`)}</option>)}</select><button className="rounded border px-1.5 py-0.5 text-xs text-blue">{t("quickSave")}</button></form> : null}</td>
                      <td className="whitespace-nowrap pr-2"><Link href={r.href} className="text-blue hover:underline">{s === "papers" ? r.no : tag(r.href, r.no)}</Link>{s === "book" && <span className={`ml-1 text-xs ${b?.reviewedBy ? "text-[#1E7A44]" : "text-navy/50"}`}>{b?.reviewedBy ? `✓${t("reviewed")}` : t("notReviewed")}</span>}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
        <p className="mt-2 text-xs text-navy/60">{t("note")}{md ? "" : ` ${t("noPayroll")}`}{voided ? ` ${t("voidedHidden", { n: voided })}` : ""}</p>
      </Card>
    </div>
  );
}
