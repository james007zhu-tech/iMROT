import Link from "next/link";
import { notFound } from "next/navigation";
import { getLocale, getTranslations } from "next-intl/server";
import { openInquiry } from "@/server/parts-desk";
import { TableAlign } from "@/components/TableAlign";

export const dynamic = "force-dynamic";
export const metadata = { robots: { index: false, follow: false } };

/**
 * 免登录链接 (朱总 2026-12-29, rule 130): a PARTS inquiry as anybody holding its link sees it — the goods asked for, and
 * the same as a spreadsheet. No customer, no order, no price. To quote, the supplier signs in (one button).
 */
export default async function OpenInquiryPage({ params }: { params: Promise<{ token: string }> }) {
  const { token } = await params;
  const q = await openInquiry(token);
  if (!q) notFound();
  const [u, locale] = await Promise.all([getTranslations("ui"), getLocale()]);
  const fmt = (d: Date) => new Intl.DateTimeFormat(locale, { dateStyle: "medium" }).format(d);
  return (
    <div className="mx-auto max-w-4xl space-y-3" data-open-inquiry={q.no}>
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div><h1 className="font-mono text-xl font-bold text-navy">{q.no}</h1>
          <div className="text-sm text-navy/70">{u("pq_openTitle")} · {fmt(q.createdAt)}{q.neededBy ? ` · ${u("ptNeededBy", { date: fmt(q.neededBy) })}` : ""}</div></div>
        <div className="flex gap-2 print:hidden">
          <a href={`/partner/open/${token}/xlsx`} className="rounded border border-navy/30 bg-white px-4 py-2.5 text-sm font-semibold text-navy" data-open-xlsx>{u("pq_excel")}</a>
          {!q.closed && <Link href={`/partner/parts/by/${token}`} className="rounded bg-blue px-4 py-2.5 text-sm font-semibold text-white" data-open-quote>{u("pq_signInToQuote")}</Link>}
        </div>
      </div>
      {q.closed && <p className="rounded-lg border bg-white p-3 text-sm text-navy/75">{u("pq_closed")}</p>}
      <div className="overflow-x-auto rounded-xl border bg-white">
        <table className="w-full text-sm">
          <TableAlign />
          <thead><tr className="border-b bg-[#F4F6F9] text-left text-navy/75"><th className="w-10 px-3 py-2">#</th><th className="px-3 py-2">{u("pq_partNo")}</th><th className="px-3 py-2">{u("pq_desc")}</th><th className="px-3 py-2 text-right">{u("pq_qty")}</th><th className="px-3 py-2">{u("pq_unit")}</th></tr></thead>
          <tbody>{q.lines.map((l) => <tr key={l.lineNo} className="border-b last:border-0"><td className="px-3 py-2 tabular-nums text-navy/60">{l.lineNo}</td><td className="whitespace-nowrap px-3 py-2 font-mono">{l.vendorPartNo ?? ""}</td><td className="px-3 py-2">{l.description}</td><td className="px-3 py-2 text-right tabular-nums font-semibold">{l.qty}</td><td className="px-3 py-2">{l.unit ?? "pcs"}</td></tr>)}</tbody>
        </table>
      </div>
      <p className="text-xs text-navy/60">{u("pq_openNote")}</p>
    </div>
  );
}
