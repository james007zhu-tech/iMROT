/**
 * 月度对账单, the sheet both sides read and sign (朱总 2026-12-24) — the same in the partner's portal and on our side, and
 * what the browser prints. A row per machine: our label, the serial number, what was done, the POTH, the day it was
 * finished, the amount. Never a customer, our order number or our selling price.
 */
import type { Statement } from "@/server/partner-statement";
import { signBy } from "@/lib/partner-statement";
import { TableAlign } from "@/components/TableAlign";

export function StatementSheet({ s, locale, t }: { s: Statement; locale: string; t: Record<string, string> }) {
  const day = (d: Date | string) => new Intl.DateTimeFormat(locale, { dateStyle: "medium", timeZone: "Asia/Bangkok" }).format(new Date(d));
  const stamp = (d: Date | string) => new Intl.DateTimeFormat(locale, { dateStyle: "medium", timeStyle: "short", timeZone: "Asia/Bangkok" }).format(new Date(d));
  const money = (n: number) => n.toLocaleString("en-US", { minimumFractionDigits: 2 });
  return (
    <div className="rounded-lg border bg-white p-4 print:border-0 print:p-0" data-statement={s.no}>
      <div className="flex items-start justify-between gap-3">
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img src="/brand/dcit-logo.png" alt="DCiT" className="h-9 w-auto" />
        <div className="text-right"><div className="text-lg font-bold text-navy">{t.title}</div><div className="font-mono text-sm">{s.no}{s.version > 1 ? ` · v${s.version}` : ""}</div></div>
      </div>
      <div className="mt-3 grid gap-x-6 gap-y-1 text-sm sm:grid-cols-3">
        <div><span className="text-navy/60">{t.partner}</span> <b>{s.supplier.name}</b></div>
        <div><span className="text-navy/60">{t.period}</span> <b>{s.period}</b></div>
        <div><span className="text-navy/60">{t.signBy}</span> <b>{day(new Date(signBy(s.period).getTime() - 1))}</b></div>
      </div>
      <div className="mt-3 overflow-x-auto"><table className="w-full text-sm">
        <TableAlign />
        <thead><tr className="border-b text-left text-xs text-navy/60"><th className="py-1 pr-2">#</th><th className="py-1 pr-2">{t.label}</th><th className="py-1 pr-2">S/N</th><th className="py-1 pr-2">{t.work}</th><th className="py-1 pr-2">POTH</th><th className="py-1 pr-2">{t.done}</th><th className="py-1 text-right">{t.amount} ({s.currency})</th></tr></thead>
        <tbody>{s.lines.map((l, i) => (
          <tr key={`${l.poNo}${l.assetCode}`} className="border-b border-hair align-top" data-row={l.assetCode}>
            <td className="py-1.5 pr-2">{i + 1}</td><td className="py-1.5 pr-2 font-mono">{l.assetCode}</td><td className="py-1.5 pr-2 font-mono">{l.serial}</td>
            <td className="py-1.5 pr-2"><div>{l.description}</div>{l.scope && <div className="text-xs text-navy/65">{l.scope}</div>}</td>
            <td className="whitespace-nowrap py-1.5 pr-2 font-mono">{l.poNo}</td><td className="whitespace-nowrap py-1.5 pr-2">{day(l.doneAt)}</td>
            <td className="py-1.5 text-right tabular-nums">{l.unpriced ? <span className="text-[#B26A00]" data-unpriced>{t.unpriced}</span> : money(l.amount)}</td>
          </tr>))}</tbody>
        <tfoot><tr><td colSpan={6} className="py-2 text-right font-semibold">{t.total} · {t.machines.replace("{n}", String(s.lines.length))}</td><td className="py-2 text-right text-base font-bold tabular-nums" data-total>{money(s.total)}</td></tr></tfoot>
      </table></div>
      <p className="mt-1 text-xs text-navy/60">{t.exVat}</p>
      {s.partnerNote && !s.partnerSignedAt && <p className="mt-2 rounded border border-[#E6A23C] bg-[#FFF4E5] p-2 text-sm text-[#8A4B00]" data-objection>{t.objection}: {s.partnerNote}</p>}
      <div className="mt-4 grid gap-3 sm:grid-cols-2">
        <div className="rounded border p-3" data-sign="partner"><div className="text-xs text-navy/60">{s.supplier.name}</div>
          {s.partnerSignedAt ? <div className="mt-1 text-sm font-semibold text-[#1F8A4C]">✓ {s.partnerSignedBy} · {stamp(s.partnerSignedAt)}</div> : <div className="mt-1 h-10 border-b border-dashed text-sm text-navy/50">{t.waits}</div>}</div>
        <div className="rounded border p-3" data-sign="dcit"><div className="text-xs text-navy/60">DUCHENG INDUSTRIAL (THAILAND) CO., LTD.</div>
          {s.ourSignedAt ? <div className="mt-1 text-sm font-semibold text-[#1F8A4C]">✓ {s.ourSignedName} · {stamp(s.ourSignedAt)}</div> : <div className="mt-1 h-10 border-b border-dashed text-sm text-navy/50">{t.waits}</div>}</div>
      </div>
    </div>
  );
}
/** The sheet's words, from the `ui` messages. */
export const statementWords = (u: { (k: string): string; raw(k: string): unknown }) => ({ ...Object.fromEntries(["title", "partner", "period", "signBy", "label", "work", "done", "amount", "unpriced", "total", "exVat", "objection", "waits"].map((k) => [k, u(`st_${k}`)])), machines: u.raw("st_machines") as string });
