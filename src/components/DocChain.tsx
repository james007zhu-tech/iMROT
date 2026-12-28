import Link from "next/link";
import { useTranslations } from "next-intl";
import type { ChainSlot } from "@/lib/doc-chain";
import { DOC_PLACES } from "@/lib/doc-center";
import { ChainFocus } from "./ChainFocus";

/** Papers that are read as a PDF and have no form of their own to open. */
const PAPERS = new Set(["IV", "TI", "RC"]);

/**
 * 单据链: one strip across the order page — every document this kind of order walks through, which exist (with
 * their numbers, each a link), which one is next, and which are optional. Scrolls sideways on a phone.
 */
export function DocChain({ order, slots, here, intl }: { order: string; slots: ChainSlot[]; /** 国际贸易: the delivery note is the packing list, the last receipt the balance, the customer confirms the PFI or sends a PO */ intl?: boolean; /** the step or the document number this page is about — marked "this page" (朱总 2026-11-29: the chain stands on every page) */ here?: string[] }) {
  const isHere = (s: ChainSlot) => !!here && (here.includes(s.key) || s.docs.some((d) => here.includes(d.no)));
  const t = useTranslations("chain");
  const href = (type: string, no: string, key?: string) => key === "ENQ" ? `/service-orders/${order}` : type === "CUS" ? `/service-orders/${order}#export-docs` : type === "CPO" ? `/service-orders/${order}/confirm` : type === "AC" ? `/service-orders/${order}/accept` : DOC_PLACES[type]?.open(no, order) ?? `/search?q=${no}`;
  return (
    <section aria-label={t("title")} className="rounded-xl border bg-white px-3 py-2.5">
      <div className="mb-1.5 flex items-baseline gap-2 text-xs"><span className="font-semibold text-navy">{t("title")}</span><span className="text-navy/60">{t("hint")}</span></div>
      <ChainFocus />
      <ol className="flex items-stretch gap-1 overflow-x-auto p-1 text-xs xl:flex-wrap xl:gap-y-1.5 xl:overflow-visible">
        {slots.map((s, i) => (
          <li key={s.key} className="flex shrink-0 items-stretch gap-1">
            {i > 0 && <span aria-hidden className={`self-center ${s.done ? "text-navy" : "text-navy/30"}`}>→</span>}
            <div aria-current={isHere(s) ? "step" : undefined} data-next={s.next ? "" : undefined} className={`min-w-[5.5rem] rounded-lg border px-2 py-1 ${isHere(s) ? "outline outline-2 outline-offset-1 outline-navy " : ""}${s.done ? "border-navy/30 bg-blue/10" : s.next ? "border-blue bg-white ring-1 ring-blue" : s.optional ? "border-dashed border-navy/25 bg-white text-navy/50" : "border-navy/25 bg-white text-navy/60"}`}>
              <div className={`font-semibold ${s.next ? "text-blue" : s.done ? "text-navy" : ""}`}>{t(s.as ?? (intl && ["DN", "RC", "CPO"].includes(s.key) ? `${s.key}_X` : s.key))}{isHere(s) ? ` · ${t("here")}` : s.next ? ` · ${t("next")}` : ""}</div>
              {s.docs.length === 0 ? (s.href ? <Link data-chain-go={s.key} href={s.href} className="block whitespace-nowrap text-[11px] font-semibold text-blue underline-offset-2 hover:underline">{t("go")} →</Link> : <div className="text-[11px]">{s.skipped ? t("skipped") : s.optional ? t("optional") : "—"}</div>)
                : s.docs.map((d) => d.hidden ? <span key={d.no} className="block text-[11px] text-navy/60">{/* a paper this role does not open: only that the step is done, and when — money papers say who handled them */}{["TI", "IV", "RC", "CN", "PV", "BL"].includes(d.type) ? t("finHandled") : t("doneStep")}{d.date ? <span className="ml-1">{d.date.slice(5)}</span> : null}</span> : <span key={d.no} className="block whitespace-nowrap"><Link href={href(d.type, d.no, s.key)} className="font-mono text-[11px] text-blue hover:underline">{d.no}{d.date ? <span className="ml-1 font-sans text-navy/60">{d.date.slice(5)}</span> : null}</Link>{/* 朱总 2026-12-22: the IVTH could not be opened or downloaded from the chain — the money papers have no form of their own, so the paper itself is one tap away */}{PAPERS.has(d.type) && /^(TEST-)?[A-Z]{2}(TH|VN|CN)\d/.test(d.no) ? <a data-chain-pdf={d.no} href={`/api/documents/${d.no}/render?format=pdf`} target="_blank" rel="noopener" className="ml-1 rounded border border-blue/40 px-1 text-[10px] font-semibold text-blue hover:bg-blue/10">PDF</a> : null}{/* 朱总 2026-12-22: the same button on QTTH / PRTH / POTH — the signed and stamped version by default; where the paper may not be sealed yet, the plain PDF, said so */}{d.pdf ? <a data-chain-pdf={d.no} data-sealed={d.pdf.sealed ? "1" : "0"} href={d.pdf.href} target="_blank" rel="noopener" title={d.pdf.sealed ? t("pdfSealed") : d.pdf.why ? `${t("pdfPlain")}: ${d.pdf.why}` : t("pdfPlain")} className={`ml-1 rounded border px-1 text-[10px] font-semibold ${d.pdf.sealed ? "border-blue/40 text-blue hover:bg-blue/10" : "border-dashed border-navy/40 text-navy/70 hover:bg-tint"}`}>PDF{d.pdf.sealed ? null : <span className="ml-0.5 font-normal">{t("pdfPlainTag")}</span>}</a> : null}</span>)}
            </div>
          </li>
        ))}
      </ol>
    </section>
  );
}
