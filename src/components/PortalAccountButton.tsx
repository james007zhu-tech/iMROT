"use client";
/**
 * 客户门户账号 (朱总 2026-12-02): open an account for a contact, issue a new first-login link, or close it. The link is
 * shown once, here, for the colleague to pass on; the person sets their own password with it.
 */
import { useState } from "react";
import { useRouter } from "next/navigation";

export interface AccountLabels { open: string; again: string; close: string; linkFor: string; copy: string; copied: string; note: string; sure: string }
export function PortalAccountButton({ contactId, login, live, labels }: { contactId: string; login: string | null; live: boolean; labels: AccountLabels }) {
  const [busy, setBusy] = useState(false), [res, setRes] = useState<{ login: string; link: string; days: number } | null>(null), [error, setError] = useState(""), [copied, setCopied] = useState(false), [ask, setAsk] = useState(false);
  const router = useRouter();
  const small = "inline-flex min-h-8 items-center whitespace-nowrap rounded-lg border border-navy/45 bg-white px-2.5 text-xs font-semibold text-navy hover:bg-navy/5 disabled:opacity-50";
  async function call(close: boolean) {
    setBusy(true); setError(""); setAsk(false);
    try {
      const r = await fetch("/api/portal-accounts", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ contactId, close }) });
      const j = await r.json();
      if (!r.ok) setError(j.error ?? String(r.status)); else { setRes(close ? null : j); router.refresh(); }
    } catch (e) { setError((e as Error).message); }
    setBusy(false);
  }
  return (
    <div className="space-y-1.5">
      <div className="flex flex-wrap items-center gap-1.5">
        <button type="button" disabled={busy} onClick={() => call(false)} className={small}>{login ? labels.again : labels.open}</button>
        {login && live && !ask && <button type="button" disabled={busy} onClick={() => setAsk(true)} className={small}>{labels.close}</button>}
        {ask && <button type="button" disabled={busy} onClick={() => call(true)} className={`${small} !border-alert !text-alert-ink`}>{labels.sure}</button>}
      </div>
      {error && <div className="text-xs text-alert-ink">{error}</div>}
      {res && (
        <div className="max-w-md rounded-lg border border-blue bg-[#F5F9FF] p-2 text-xs">
          <div className="font-semibold">{labels.linkFor.replace("{login}", res.login).replace("{days}", String(res.days))}</div>
          <div className="mt-1 break-all font-mono">{res.link}</div>
          <div className="mt-1.5 flex flex-wrap items-center gap-2"><button type="button" className={small} onClick={async () => { try { await navigator.clipboard.writeText(res.link); setCopied(true); } catch { /* the link is on the screen to copy by hand */ } }}>{copied ? labels.copied : labels.copy}</button><span className="text-navy/70">{labels.note}</span></div>
        </div>
      )}
    </div>
  );
}
