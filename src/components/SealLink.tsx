import Link from "next/link";
import { getTranslations } from "next-intl/server";
import { sealState } from "@/server/seal";
import { holdWords } from "@/server/hold-words";

/**
 * 签章版 PDF (朱总 2026-12-12): the link to a paper's sealed version — or, when it may not be sealed yet, the reason in
 * words, so nobody presses a button to be told no. Shows nothing for papers that are never sealed (invoices) or not yet
 * (the papers of step 2).
 */
export async function SealLink({ no, template, className }: { no: string; template?: string; className?: string }) {
  const [t, st] = await Promise.all([getTranslations("ui"), sealState(no, template)]);
  if (st.ok) return <a data-seal-link={no} href={`/api/documents/${no}/sealed${template ? `?template=${template}` : ""}`} className={className ?? "whitespace-nowrap inline-flex min-h-10 items-center justify-center gap-1 rounded-lg border border-navy/45 bg-white px-4 text-sm font-semibold text-navy hover:bg-tint"}>{t("sealPdf")}</a>;
  if (st.reason === "SEAL_NOT_THIS_PAPER" || st.reason === "SEAL_VOID") return null;
  return <span data-seal-why={st.reason} className="inline-flex min-h-10 max-w-xs items-center text-xs leading-snug text-slate">{t("sealPdf")}: {t(`sealWhy_${st.reason}`, { who: st.reason === "SEAL_WAITS_TERMS" ? (await holdWords((st.who ?? "").split(" "))).join("；") : st.who ?? "" })}{st.reason === "SEAL_NO_SIGNATURE" || st.reason === "SEAL_NO_MD_SIGNATURE" ? <Link href="/me#signature" className="ml-1 text-blue underline">{t("sealGoRecord")}</Link> : null}</span>;
}
