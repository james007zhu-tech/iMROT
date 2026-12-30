"use client";
import { useState } from "react";
import { useTranslations } from "next-intl";
import { TableAlign } from "@/components/TableAlign";

type Row = { line: number; ok: boolean; problems: string[]; dup?: string; v?: { day: string; direction: string; account: string; currency: string; amount: number; category: string; payee?: string; detail?: string } };

/** 帐目明细 · 导入: paste the sheet, look at what each row would become, then write the good rows. Rows already in the book are skipped. */
export function LedgerImport({ example }: { example: string }) {
  const t = useTranslations("ledger");
  const [text, setText] = useState("");
  const [rows, setRows] = useState<Row[] | null>(null);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);
  const go = async (commit: boolean) => {
    setBusy(true); setMsg(null);
    try {
      const r = await fetch("/api/ledger/import", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ text, commit }) });
      const j = await r.json();
      if (!r.ok) { setMsg(t.has(`importErr_${j.error}`) ? t(`importErr_${j.error}`) : j.error); setRows(null); return; }
      setRows(j.rows);
      if (commit) { setMsg(t("importDone", { n: j.written })); setText(""); setRows(null); }
    } finally { setBusy(false); }
  };
  const good = rows?.filter((r) => r.ok).length ?? 0;
  return (
    <div className="space-y-3">
      <p className="text-sm text-navy/70">{t("importIntro")}</p>
      <pre className="overflow-x-auto rounded bg-tint/60 p-2 text-xs text-navy/80">{example}</pre>
      <textarea value={text} onChange={(e) => { setText(e.target.value); setRows(null); }} rows={10} placeholder={t("importPh")} className="w-full rounded-lg border p-2 font-mono text-xs" data-import-text />
      <div className="flex flex-wrap gap-2">
        <button type="button" disabled={busy || !text.trim()} onClick={() => go(false)} className="rounded-lg border border-navy/30 px-3 py-1.5 text-sm text-navy disabled:opacity-50">{t("importPreview")}</button>
        {rows && good > 0 && <button type="button" disabled={busy} onClick={() => go(true)} className="rounded-lg bg-blue px-3 py-1.5 text-sm font-semibold text-white disabled:opacity-50" data-import-commit>{t("importCommit", { n: good })}</button>}
      </div>
      {msg && <p className="rounded-lg border border-blue/40 bg-blue/5 p-2 text-sm text-navy" data-import-msg>{msg}</p>}
      {rows && (
        <div className="overflow-x-auto"><table className="w-full min-w-[720px] text-[13px]" data-import-rows>
          <TableAlign />
          <thead><tr className="border-b text-left text-navy/70"><th className="py-1 pr-2">#</th><th className="pr-2">{t("day")}</th><th className="pr-2">{t("direction")}</th><th className="pr-2">{t("account")}</th><th className="pr-2 text-right">{t("amount")}</th><th className="pr-2">{t("category")}</th><th className="pr-2">{t("payeeDetail")}</th><th className="pr-2">{t("importState")}</th></tr></thead>
          <tbody>{rows.map((r) => <tr key={r.line} className={`border-b border-navy/10 ${r.ok ? "" : "text-navy/50"}`}>
            <td className="py-1 pr-2">{r.line}</td><td className="whitespace-nowrap pr-2">{r.v?.day}</td><td className="pr-2">{r.v?.direction === "IN" ? t("in") : t("out")}</td><td className="whitespace-nowrap pr-2">{r.v?.account}</td>
            <td className="whitespace-nowrap pr-2 text-right tabular-nums">{r.v?.amount ? r.v.amount.toFixed(2) : ""} {r.v?.currency}</td><td className="pr-2">{r.v?.category}</td><td className="max-w-[240px] pr-2">{r.v?.payee ?? r.v?.detail}</td>
            <td className="pr-2">{r.ok ? <span className="text-[#1E7A44]">✓</span> : r.dup ? <span className="text-alert-ink">{t("importDup", { of: r.dup })}</span> : <span className="text-alert-ink">{r.problems.map((p) => t(`importBad_${p}`)).join("、")}</span>}</td>
          </tr>)}</tbody>
        </table></div>
      )}
    </div>
  );
}
