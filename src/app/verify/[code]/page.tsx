import { getTranslations } from "next-intl/server";
import { localIso } from "@/lib/dates";
import { verifySeal } from "@/server/seal";
import { VerifyFile } from "@/components/VerifyFile";

export const dynamic = "force-dynamic";
export const metadata = { title: "DCiT · Document verification", robots: { index: false, follow: false } };

/**
 * 验真页 (朱总 2026-12-12: "第 5 项很重要，跟一个数字签名一样") — open to anyone who holds a sealed paper: its QR code
 * leads here. It says that DCiT sealed this number, for this total, on this day, by whom — and whether that still stands
 * (valid / replaced by a newer version / withdrawn). It never shows the paper itself or who it was for.
 */
export default async function Verify({ params }: { params: Promise<{ code: string }> }) {
  const { code } = await params;
  const t = await getTranslations("ui");
  const v = await verifySeal(code.toUpperCase());
  const row = (k: string, val: React.ReactNode) => <div className="flex justify-between gap-6 border-b border-navy/10 py-2 text-sm"><dt className="shrink-0 whitespace-nowrap text-slate">{k}</dt><dd className="text-right font-medium text-navy">{val}</dd></div>;
  return (
    <main className="mx-auto min-h-screen max-w-xl px-4 py-10">
      {/* eslint-disable-next-line @next/next/no-img-element */}
      <img src="/brand/dcit-logo.png" alt="DCiT" className="h-10" />
      <h1 className="mt-6 text-xl font-bold text-navy">{t("verifyTitle")}</h1>
      {!v ? <p data-verify="unknown" className="mt-6 rounded-lg bg-red-50 px-4 py-3 text-sm font-semibold text-red-800">{t("verifyUnknown")}</p> : (
        <>
          <p data-verify={v.state} className={`mt-6 rounded-lg px-4 py-3 text-sm font-semibold ${v.state === "VALID" ? "bg-green-50 text-green-800" : v.state === "SUPERSEDED" ? "bg-amber-50 text-amber-900" : "bg-red-50 text-red-800"}`}>{t(`verifyState_${v.state}`)}</p>
          <dl className="mt-4">
            {row(t("verifyCompany"), v.company)}
            {row(t("verifyPaper"), <span className="font-mono">{v.no}</span>)}
            {row(t("verifyKind"), v.kind)}
            {v.issued ? row(t("verifyIssued"), v.issued) : null}
            {v.total ? row(t("verifyTotal"), `${v.currency ?? ""} ${v.total}`.trim()) : null}
            {row(t("verifyPrepared"), v.preparedBy ?? "—")}
            {v.authorisedBy ? row(t("verifyAuthorised"), v.authorisedBy) : null}
            {row(t("verifySealedAt"), `${localIso(v.sealedAt)?.slice(0, 16).replace("T", " ")} (UTC+7)`)}
            {row(t("verifyVersion"), `R${v.rev}`)}
            {row(t("verifyFingerprint"), <span className="break-all font-mono text-xs">{v.sha256}</span>)}
          </dl>
          <VerifyFile sha256={v.sha256} labels={{ pick: t("verifyPick"), same: t("verifySame"), differs: t("verifyDiffers"), hint: t("verifyFileHint") }} />
        </>
      )}
      <p className="mt-8 text-xs text-slate">{t("verifyFoot")}</p>
    </main>
  );
}
