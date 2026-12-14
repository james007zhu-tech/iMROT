import Link from "next/link";
import { getTranslations } from "next-intl/server";
import { ASKABLE } from "@/lib/notify";
import { guardWord, type Why } from "@/lib/agent";
import { BellBox } from "@/components/BellBox";

/** One line of the ledger as the bell shows it (a row of `Duty`, src/server/agent.ts). */
export type BellDuty = { id: string; kind: string; ref: string; who: string | null; days: number; lane: string; why: unknown; closedAt?: Date | null; closedBy?: string | null; cause?: unknown; source?: string };

/**
 * 消息中心 = 芒果's ledger for this person (朱总 2026-12-12: "小铃铛里面的东西…怎么排序？是不是智能的排序？" ·
 * "批准完之后…没有明确的发生状态的改变"). Three groups — one tap and it is done / needs a thought / good to know —
 * each best first by 芒果's ranking, every line with why it stands there. What is done leaves the list and appears
 * under 今天已办 with who did it and when. The number on the bell counts what asks for work, not what is only to know.
 */
export async function MessageCenter({ open, done, mangoCount, md }: { open: BellDuty[]; done: BellDuty[]; mangoCount?: number; md?: boolean }) {
  const [t, ft] = await Promise.all([getTranslations("msg"), getTranslations("flow")]);
  const work = open.filter((d) => d.lane !== "KNOW");
  const late = work.some((d) => d.days < 0);
  const text = (d: BellDuty) => {
    const p = { ref: d.ref, who: d.who ?? "" };
    if (d.kind.startsWith("step_")) return t("k_step", { ...p, step: ft.has(`step.${d.kind.slice(5)}`) ? ft(`step.${d.kind.slice(5)}`) : d.kind.slice(5) });
    return t.has(`k_${d.kind}`) ? t(`k_${d.kind}`, p) : `${d.kind} ${d.ref}`;
  };
  const why = (d: BellDuty) => ((Array.isArray(d.why) ? d.why : []) as Why[]).map((w) => {
    if (w.k === "also") { const k = (w.v ?? "").startsWith("step_") ? "step" : w.v ?? ""; return t.has(`also_${k}`) ? t(`also_${k}`) : t("also_other"); }
    if (w.k === "hold") { const g = guardWord(w.v ?? ""); return t.has(`hold_${g.k}`) ? t(`hold_${g.k}`, { v: g.v }) : g.k; }
    return t.has(`why_${w.k}`) ? t(`why_${w.k}`, { n: w.n ?? 0, v: w.v ?? "" }) : w.k;
  });
  const cause = (d: BellDuty) => { const c = d.cause as { by?: string; at?: string } | null; return c?.by ? t("causeBy", { by: c.by, at: c.at ? new Date(c.at).toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit", timeZone: "Asia/Bangkok" }) : "" }) : null; };
  const hhmm = (x?: Date | null) => (x ? new Date(x).toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit", timeZone: "Asia/Bangkok" }) : "");
  const line = (d: BellDuty) => (
    <div key={d.id} data-duty={d.kind} className="flex items-start gap-2 border-b border-hair px-4 py-2.5 last:border-0">
      <span className={`mt-1.5 h-2 w-2 shrink-0 rounded-full ${d.days < 0 && d.lane !== "KNOW" ? "bg-alert" : d.source === "RECEIPT" ? "bg-[#2E9E5B]" : d.lane === "KNOW" ? "bg-navy/30" : "bg-blue"}`} />
      {/* a plain link through /go/<id>: the line is marked seen (a receipt: read and done) and its page opens */}
      <a href={`/go/${d.id}`} className="-my-2.5 min-w-0 flex-1 py-2.5 text-[13.5px] leading-snug text-navy hover:text-blue active:bg-tint">
        <span className="block">{text(d)}</span>
        <span className="block text-xs text-navy/60" data-why>{[...why(d), cause(d)].filter(Boolean).join("  ·  ")}</span>
      </a>
      {ASKABLE.has(d.kind) && <Link prefetch={false} href={`/home?ask=${encodeURIComponent(t(`ask_${d.kind}`, { ref: d.ref }))}`} className="shrink-0 rounded-full border border-blue/40 px-2 py-0.5 text-xs font-semibold text-blue hover:bg-blue hover:text-white">{t("ask")}</Link>}
    </div>
  );
  const groups: [string, BellDuty[]][] = [["laneACT", open.filter((d) => d.lane === "ACT")], ["laneTHINK", open.filter((d) => d.lane === "THINK")]];
  const know = open.filter((d) => d.lane === "KNOW");
  return (
    <BellBox className="group relative">
      <summary className="relative flex h-9 w-9 cursor-pointer list-none items-center justify-center rounded-full border border-navy/25 bg-white text-navy hover:bg-tint [&::-webkit-details-marker]:hidden" aria-label={t("title")} title={t("title")}>
        <svg viewBox="0 0 24 24" className="h-[18px] w-[18px] fill-none stroke-current" strokeWidth={1.8} strokeLinecap="round" strokeLinejoin="round"><path d="M6 9a6 6 0 0 1 12 0c0 6 2.5 7.5 2.5 7.5h-17S6 15 6 9z" /><path d="M10 20a2.2 2.2 0 0 0 4 0" /></svg>
        {work.length > 0 && <span data-bell-count className={`absolute -right-1.5 -top-1.5 min-w-[18px] rounded-full px-1 text-center text-[11px] font-bold leading-[18px] text-white ${late ? "bg-alert" : "bg-blue"}`}>{work.length > 99 ? "99+" : work.length}</span>}
      </summary>
      <div className="absolute right-0 top-11 z-50 w-[min(92vw,27rem)] rounded-xl border bg-white shadow-xl">
        <div className="flex items-baseline justify-between border-b px-4 py-2.5"><b className="text-navy">{t("title")}</b><span className="text-xs text-navy/60">{t("ledgerCount", { n: work.length, done: done.length })}</span></div>
        <div className="max-h-[70vh] overflow-y-auto">
          {work.length === 0 && <p className="px-4 py-5 text-center text-sm text-navy/60">{done.length ? t("allDone", { n: done.length }) : t("none")}</p>}
          {groups.map(([k, list]) => list.length > 0 && (
            <section key={k} data-lane={k}>
              <div className="bg-tint/60 px-4 py-1 text-[11.5px] font-semibold text-navy/70">{t(k, { n: list.length })}</div>
              {list.map(line)}
            </section>
          ))}
          {know.length > 0 && (
            <details data-lane="laneKNOW"><summary className="cursor-pointer bg-tint/40 px-4 py-1 text-[11.5px] font-semibold text-navy/60">{t("laneKNOW", { n: know.length })}</summary>{know.map(line)}</details>
          )}
          {done.length > 0 && (
            <details data-done><summary className="cursor-pointer border-t bg-[#EAF6EE] px-4 py-1.5 text-[12px] font-semibold text-[#1E7A44]">✓ {t("doneToday", { n: done.length })}</summary>
              {done.map((d) => <div key={d.id} className="flex items-start gap-2 border-b border-hair px-4 py-2 text-[13px] text-navy/60 last:border-0"><span className="text-[#2E9E5B]">✓</span><span className="min-w-0 flex-1"><span className="block line-through decoration-navy/30">{text(d)}</span><span className="block text-xs">{[d.closedBy ? t("doneBy", { by: d.closedBy }) : null, hhmm(d.closedAt)].filter(Boolean).join("  ·  ")}</span></span></div>)}
            </details>
          )}
          {md && mangoCount != null && <Link href="/agent" className="block border-t px-4 py-2 text-[12.5px] text-blue hover:bg-tint">{t("mangoToday", { n: mangoCount })}</Link>}
        </div>
      </div>
    </BellBox>
  );
}
