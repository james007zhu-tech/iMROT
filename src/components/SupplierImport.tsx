"use client";
/**
 * 批量导入 (朱总 2026-12-01): paste the table from a spreadsheet (or pick a CSV file), look at what each row would do,
 * then import. Nothing is written by the first look.
 */
import { useState } from "react";
import Link from "next/link";
import { Alert, Card, Table, Tag, btnGhost, btnPrimary, inputCls } from "@/components/ui";

type Row = { line: number; name: string; status: "new" | "exists" | "twice" | "problem" | "created"; code?: string; problem?: string };
export interface ImportLabels { paste: string; file: string; preview: string; commit: string; done: string; unknown: string; line: string; name: string; result: string; st: Record<Row["status"], string>; open: string }

export function SupplierImport({ labels }: { labels: ImportLabels }) {
  const [text, setText] = useState(""), [rows, setRows] = useState<Row[] | null>(null), [unknown, setUnknown] = useState<string[]>([]), [error, setError] = useState(""), [busy, setBusy] = useState(false), [done, setDone] = useState(false);
  const n = (s: Row["status"]) => rows?.filter((r) => r.status === s).length ?? 0;
  async function run(commit: boolean) {
    setBusy(true); setError("");
    try {
      const res = await fetch("/api/suppliers/import", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ text, commit }) });
      const j = await res.json();
      if (!res.ok) { setError(j.error ?? String(res.status)); setRows(null); }
      else { setRows(j.rows); setUnknown(j.unknown ?? []); setDone(commit); }
    } catch (e) { setError((e as Error).message); }
    setBusy(false);
  }
  return (
    <div className="space-y-4">
      <Card title={labels.paste}>
        <textarea value={text} onChange={(e) => { setText(e.target.value); setRows(null); setDone(false); }} rows={8} className={`${inputCls} font-mono text-xs`} wrap="off" />
        <div className="mt-2 flex flex-wrap items-center gap-3">
          <label className="text-sm text-navy/80">{labels.file} <input type="file" accept=".csv,.tsv,.txt" className="ml-1 text-sm" onChange={async (e) => { const f = e.target.files?.[0]; if (f) { setText(await f.text()); setRows(null); setDone(false); } }} /></label>
          <button type="button" disabled={busy || !text.trim()} onClick={() => run(false)} className={`${btnPrimary} ml-auto disabled:opacity-50`}>{labels.preview}</button>
        </div>
      </Card>
      {error && <Alert>{error}</Alert>}
      {rows && (
        <Card accent title={<span className="flex flex-wrap items-center gap-2">{(["created", "new", "exists", "twice", "problem"] as const).filter((s) => n(s) > 0).map((s) => <Tag key={s} hot={s === "problem"}>{labels.st[s]} {n(s)}</Tag>)}</span>}>
          {unknown.length > 0 && <div className="mb-2"><Alert>{labels.unknown.replace("{list}", unknown.join("、"))}</Alert></div>}
          {done ? <p className="mb-2 text-sm font-semibold">✓ {labels.done.replace("{n}", String(n("created")))}</p> : null}
          <Table head={[labels.line, labels.name, labels.result]}>
            {rows.map((r) => (
              <tr key={r.line} className={r.status === "problem" ? "text-alert-ink" : r.status === "exists" || r.status === "twice" ? "text-navy/60" : ""}>
                <td className="whitespace-nowrap font-mono">{r.line}</td><td>{r.name}</td>
                <td>{labels.st[r.status]}{r.code ? <Link href={`/suppliers/${r.code}`} target="_blank" className="ml-2 font-mono text-blue hover:underline">{r.code}</Link> : null}{r.problem ? <span className="ml-2">{r.problem}</span> : null}</td>
              </tr>
            ))}
          </Table>
          <div className="mt-3 flex justify-end gap-2">
            {done ? <Link href="/suppliers" className={btnGhost}>{labels.open}</Link> : <button type="button" disabled={busy || n("new") === 0} onClick={() => run(true)} className={`${btnPrimary} disabled:opacity-50`}>{labels.commit.replace("{n}", String(n("new")))}</button>}
          </div>
        </Card>
      )}
    </div>
  );
}
