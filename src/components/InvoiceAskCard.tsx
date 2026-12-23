import type { InvoiceAsk } from "@prisma/client";
import { Card, Tag, btnGhost, btnPrimary, inputCls } from "@/components/ui";
import type { AskPayload } from "@/server/invoice-ask";
import { NO_BRANCH, taxBranch } from "@/lib/tax-branch";

type T = (k: string, v?: Record<string, string | number>) => string;
type Line = { descriptionLocal?: string | null; descriptionEn?: string | null; qty: number; unitPrice: number };
const fmt = (n: number) => n.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const when = (d: Date) => new Date(d.getTime() + 7 * 3600_000).toISOString().slice(0, 16).replace("T", " ");

/**
 * 发起开票 waiting (朱总 2026-12-16): what will be issued, who asked, and — for finance or the MD, never the one who asked —
 * one click to issue it, or return it with a reason. The one who asked may withdraw it.
 */
export function InvoiceAskCard(p: { ask: InvoiceAsk; names: Map<string, string>; me: string; issuer: boolean; lines: Line[] | null; total: number; currency: string; u: T; decide: (f: FormData) => Promise<void>; withdraw: (f: FormData) => Promise<void> }) {
  const { ask, u } = p, pl = ask.payload as AskPayload, mine = ask.askedBy === p.me;
  const sum = (p.lines ?? []).reduce((a, l) => a + l.qty * l.unitPrice, 0);
  return (
    <Card title={<>{u("askTitle")} <Tag hot>{u(ask.kind === "TAX" ? "askKindTax" : "askKindBill")}</Tag></>} accent>
      <p className="text-sm text-navy/80">{u("askBy", { who: p.names.get(ask.askedBy) ?? ask.askedBy, at: when(ask.askedAt) })}{pl.issuedAt ? ` · ${u("askDate", { day: pl.issuedAt })}` : ""}</p>
      {/* 开票的时候要可选 (2026-12-23): who confirms sees what will be printed for the buyer's place of business */}
      {ask.kind === "TAX" && pl.buyerBranch ? <p data-ask-branch className="mt-1 text-sm text-navy">{u("buyerBranch")}: <span className="font-semibold">{pl.buyerBranch === NO_BRANCH ? u("branchNone") : taxBranch(pl.buyerBranch)}</span></p> : null}
      {p.lines && <div className="mt-2 overflow-x-auto"><table className="w-full min-w-[560px] text-sm">
        <tbody>{p.lines.map((l, i) => <tr key={i} className="border-t border-hair align-top">
          <td className="w-8 py-1 text-navy/50">{i + 1}</td>
          <td className="py-1 pr-2">{l.descriptionEn}<span className="block text-navy">{l.descriptionLocal}{pl.byMango?.includes(i + 1) ? <> <Tag>{u("askByMango")}</Tag></> : null}</span></td>
          <td className="whitespace-nowrap py-1 pr-2 text-right">{l.qty} × {fmt(l.unitPrice)}</td>
          <td className="whitespace-nowrap py-1 text-right font-semibold">{fmt(l.qty * l.unitPrice)}</td>
        </tr>)}
          <tr className="border-t border-hair"><td /><td className="py-1 text-navy/60">{u("askExVat")}</td><td /><td className="whitespace-nowrap py-1 text-right font-semibold">{p.currency} {fmt(sum)}</td></tr>
        </tbody></table></div>}
      {!p.lines && <p className="mt-1 text-sm">{u("askAmount")}: <b>{p.currency} {fmt(p.total)}</b></p>}
      <div className="mt-3 flex flex-wrap items-end gap-2">
        {p.issuer && !mine && <form action={p.decide}><input type="hidden" name="id" value={ask.id} /><input type="hidden" name="issue" value="1" /><button className={btnPrimary}>{u("askIssue")}</button></form>}
        {p.issuer && !mine && <form action={p.decide} data-nodraft className="flex flex-wrap items-end gap-2"><input type="hidden" name="id" value={ask.id} /><input name="note" required placeholder={u("askReturnWhy")} className={`${inputCls} min-w-56`} /><button className={btnGhost}>{u("askReturn")}</button></form>}
        {mine && <form action={p.withdraw}><input type="hidden" name="id" value={ask.id} /><button className={btnGhost}>{u("askWithdraw")}</button></form>}
        <span className="text-xs text-navy/60">{p.issuer && !mine ? u("askIssueHint") : mine && p.issuer ? u("askOtherPerson") : u("askWaits")}</span>
      </div>
    </Card>
  );
}
