import Link from "next/link";
import { getTranslations } from "next-intl/server";
import { SEALABLE, sealState } from "@/server/seal";
import { holdWords } from "@/server/hold-words";
import { prisma } from "@/lib/db";

/**
 * 签章版 PDF ▾ (朱总 2026-12-12) on a service order: every paper of the order that step 1 can seal — the quotation, the
 * order confirmation, the delivery notes — each as a link, or greyed with the reason it cannot be sealed yet.
 */
export async function SealMenu({ reports, button }: { reports: { no: string; key: string; template?: string }[]; button: string }) {
  const t = await getTranslations("ui");
  const docs = new Map((await prisma.document.findMany({ where: { no: { in: [...new Set(reports.map((r) => r.no))] } }, select: { no: true, type: true, templateCode: true } })).map((d) => [d.no, d]));
  const rows = (await Promise.all(reports.map(async (r) => {
    const d = docs.get(r.no); const tpl = r.template ?? d?.templateCode ?? "";
    if (!d || !SEALABLE[d.type]?.includes(tpl)) return null;
    const st = await sealState(r.no, tpl);
    // 付款方式 waits: the guard codes in words
    return { ...r, tpl, st: !st.ok && st.reason === "SEAL_WAITS_TERMS" ? { ...st, who: (await holdWords((st.who ?? "").split(" "))).join("；") } : st };
  }))).filter((x): x is NonNullable<typeof x> => !!x && (x.st.ok || (x.st.reason !== "SEAL_NOT_THIS_PAPER" && x.st.reason !== "SEAL_VOID")));
  if (!rows.length) return null;
  return (
    <details className="relative" data-seal-menu>
      <summary className={`${button} cursor-pointer list-none`}>{t("sealPdf")} ▾</summary>
      <div className="absolute right-0 z-10 mt-1 flex w-72 flex-col gap-1 rounded-lg border bg-white p-2 text-sm shadow">
        {rows.map((r) => r.st.ok
          ? <a key={`${r.no}${r.key}`} data-seal-link={r.no} className="rounded px-2 py-1 hover:bg-tint" href={`/api/documents/${r.no}/sealed?template=${r.tpl}`}>{t(r.key)} <span className="font-mono text-xs text-navy/60">{r.no}</span></a>
          : <div key={`${r.no}${r.key}`} data-seal-why={r.st.reason} className="rounded px-2 py-1 text-navy/55">{t(r.key)} <span className="font-mono text-xs">{r.no}</span><div className="text-xs leading-snug text-slate">{t(`sealWhy_${r.st.reason}`, { who: r.st.who ?? "" })}{r.st.reason === "SEAL_NO_SIGNATURE" || r.st.reason === "SEAL_NO_MD_SIGNATURE" ? <Link href="/me#signature" className="ml-1 text-blue underline">{t("sealGoRecord")}</Link> : null}</div></div>)}
      </div>
    </details>
  );
}
