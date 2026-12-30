"use client";
import { useState } from "react";
import { useTranslations } from "next-intl";
import { TableAlign } from "@/components/TableAlign";

type Row = { code: string; name: string; role: string; position: string | null; active: boolean; key: { prefix: string; createdAt: string; lastUsedAt: string | null; useCount: number } | null };

/**
 * 工作钥匙 on 芒果工作台: one row per 硅基员工 (a Grok bot). 生成 shows the key once — copy it into that bot's settings;
 * after this box is closed nobody can see it again (a lost key = a new key, which ends the old one). 作废 stops the bot.
 */
export function AgentKeys({ rows, api }: { rows: Row[]; api: string }) {
  const t = useTranslations("agent");
  const [list, setList] = useState(rows);
  const [shown, setShown] = useState<{ code: string; key: string } | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const post = async (body: object) => {
    const r = await fetch("/api/agent-keys", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
    const j = await r.json();
    if (!r.ok) throw new Error(j.error ?? "error");
    return j;
  };
  const issue = async (code: string) => {
    if (list.find((x) => x.code === code)?.key && !confirm(t("keyReplaceAsk"))) return;
    setBusy(code); setErr(null); setCopied(false);
    try {
      const j = await post({ code });
      setShown({ code, key: j.key });
      setList((l) => l.map((x) => (x.code === code ? { ...x, key: { prefix: j.prefix, createdAt: new Date().toISOString(), lastUsedAt: null, useCount: 0 } } : x)));
    } catch (e) { setErr((e as Error).message); } finally { setBusy(null); }
  };
  const revoke = async (code: string) => {
    if (!confirm(t("keyRevokeAsk"))) return;
    setBusy(code); setErr(null);
    try { await post({ code, revoke: true }); setList((l) => l.map((x) => (x.code === code ? { ...x, key: null } : x))); if (shown?.code === code) setShown(null); }
    catch (e) { setErr((e as Error).message); } finally { setBusy(null); }
  };
  const when = (s: string | null) => (s ? new Date(s).toLocaleString("en-GB", { timeZone: "Asia/Bangkok", day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit" }) : "—");
  return (
    <div className="space-y-3">
      <p className="text-sm text-navy/70">{t("keysIntro", { api })}</p>
      {err && <p className="rounded-lg border border-alert bg-alert/10 p-2 text-sm text-alert-ink">{err}</p>}
      {shown && (
        <div data-key-shown className="rounded-lg border-2 border-blue bg-blue/5 p-3">
          <p className="text-sm font-semibold text-navy">{t("keyOnce", { code: shown.code })}</p>
          <div className="mt-2 flex flex-wrap items-center gap-2">
            <code className="min-w-0 flex-1 break-all rounded bg-white px-2 py-1.5 font-mono text-[13px] text-navy">{shown.key}</code>
            <button type="button" className="rounded-lg bg-blue px-3 py-1.5 text-sm font-semibold text-white" onClick={async () => { try { await navigator.clipboard.writeText(shown.key); setCopied(true); } catch { setCopied(false); } }}>{copied ? t("copied") : t("copy")}</button>
            <button type="button" className="rounded-lg border border-navy/30 px-3 py-1.5 text-sm text-navy" onClick={() => { setShown(null); setCopied(false); }}>{t("keyDone")}</button>
          </div>
        </div>
      )}
      <div className="overflow-x-auto">
        <table className="w-full text-sm">
          <TableAlign />
          <thead><tr className="border-b text-left text-navy/70"><th className="py-2 pr-3">{t("keyWho")}</th><th className="pr-3">{t("keyRole")}</th><th className="pr-3">{t("keyState")}</th><th className="pr-3">{t("keyUsed")}</th><th /></tr></thead>
          <tbody>
            {list.map((r) => (
              <tr key={r.code} data-agent-row={r.code} className="border-b border-hair">
                <td className="py-2 pr-3"><span className="font-mono">{r.code}</span> {r.name}{r.position ? <span className="block text-xs text-navy/60">{r.position}</span> : null}</td>
                <td className="whitespace-nowrap pr-3">{r.role}</td>
                <td className="whitespace-nowrap pr-3">{!r.active ? <span className="text-navy/50">{t("keyClosed")}</span> : r.key ? <span className="text-[#1E7A44]">✓ <span className="font-mono">{r.key.prefix}…</span><span className="block text-xs text-navy/60">{when(r.key.createdAt)}</span></span> : <span className="text-navy/60">{t("keyNone")}</span>}</td>
                <td className="whitespace-nowrap pr-3 text-xs text-navy/70">{r.key ? `${when(r.key.lastUsedAt)} · ${r.key.useCount}` : ""}</td>
                <td className="whitespace-nowrap py-2 text-right">
                  {r.active && <button type="button" disabled={busy === r.code} onClick={() => issue(r.code)} className="rounded-lg bg-blue px-3 py-1 text-[13px] font-semibold text-white disabled:opacity-50">{r.key ? t("keyRenew") : t("keyIssue")}</button>}
                  {r.key && <button type="button" disabled={busy === r.code} onClick={() => revoke(r.code)} className="ml-2 rounded-lg border border-alert px-3 py-1 text-[13px] text-alert-ink disabled:opacity-50">{t("keyRevoke")}</button>}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}
