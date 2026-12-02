"use client";
/**
 * 供应商门户账号 (朱总 2026-11-30 decision 6: opened by the MD or purchasing): the people of a partner who sign in, a
 * new one, a fresh first-login link, closing. The link is shown once, here, for the colleague to pass on.
 */
import { useState } from "react";
import { useRouter } from "next/navigation";

export interface PartnerAccountLabels { name: string; phone: string; open: string; again: string; close: string; sure: string; linkFor: string; copy: string; copied: string; note: string; live: string; waiting: string; closed: string; none: string; door: string }
export function PartnerAccounts({ supplierCode, logins, labels, door }: { supplierCode: string; logins: { id: string; login: string; name: string; state: "live" | "waiting" | "closed" }[]; labels: PartnerAccountLabels; door: string }) {
  const [busy, setBusy] = useState(false), [res, setRes] = useState<{ login: string; link: string; days: number } | null>(null), [error, setError] = useState(""), [copied, setCopied] = useState(false), [ask, setAsk] = useState("");
  const [name, setName] = useState(""), [phone, setPhone] = useState("");
  const router = useRouter();
  const small = "inline-flex min-h-8 items-center whitespace-nowrap rounded-lg border border-navy/45 bg-white px-2.5 text-xs font-semibold text-navy hover:bg-navy/5 disabled:opacity-50";
  async function call(body: Record<string, unknown>) {
    setBusy(true); setError(""); setAsk(""); setCopied(false);
    try {
      const r = await fetch("/api/partner-accounts", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
      const j = await r.json();
      if (!r.ok) setError(j.error ?? String(r.status)); else { setRes(body.close ? null : j); if (!body.loginId && !body.close) { setName(""); setPhone(""); } router.refresh(); }
    } catch (e) { setError((e as Error).message); }
    setBusy(false);
  }
  return (
    <div className="space-y-3 text-sm">
      <p className="text-xs text-navy/70">{labels.door} <span className="font-mono">{door}</span></p>
      {logins.length === 0 && <p className="text-navy/65">{labels.none}</p>}
      {logins.length > 0 && <ul className="divide-y divide-hair">{logins.map((l) => (
        <li key={l.id} className="flex flex-wrap items-center gap-x-3 gap-y-1.5 py-2">
          <span className="font-mono font-semibold">{l.login}</span><span className="min-w-0 flex-1">{l.name}</span>
          <span className={`whitespace-nowrap rounded-full px-2 py-0.5 text-xs font-semibold ${l.state === "live" ? "bg-navy text-white" : l.state === "waiting" ? "bg-[#FFF1DD] text-[#8A4B00]" : "bg-[#EEF2F7] text-[#42566E]"}`}>{labels[l.state]}</span>
          <button type="button" disabled={busy} onClick={() => call({ loginId: l.id })} className={small}>{labels.again}</button>
          {l.state !== "closed" && ask !== l.id && <button type="button" disabled={busy} onClick={() => setAsk(l.id)} className={small}>{labels.close}</button>}
          {ask === l.id && <button type="button" disabled={busy} onClick={() => call({ loginId: l.id, close: true })} className={`${small} !border-alert !text-alert-ink`}>{labels.sure}</button>}
        </li>))}</ul>}
      <div className="flex flex-wrap items-end gap-2">
        <label className="block text-xs text-navy/70">{labels.name} *<input value={name} onChange={(e) => setName(e.target.value)} autoComplete="off" className="mt-0.5 block h-9 w-48 rounded-lg border border-navy/40 px-2 text-sm" /></label>
        <label className="block text-xs text-navy/70">{labels.phone}<input value={phone} onChange={(e) => setPhone(e.target.value)} autoComplete="off" className="mt-0.5 block h-9 w-40 rounded-lg border border-navy/40 px-2 text-sm" /></label>
        <button type="button" disabled={busy || !name.trim()} onClick={() => call({ supplierCode, name, phone })} className={`${small} !min-h-9 !bg-navy !text-white`}>{labels.open}</button>
      </div>
      {error && <div className="text-xs text-alert-ink">{error}</div>}
      {res && (
        <div className="max-w-xl rounded-lg border border-blue bg-[#F5F9FF] p-2 text-xs">
          <div className="font-semibold">{labels.linkFor.replace("{login}", res.login).replace("{days}", String(res.days))}</div>
          <div className="mt-1 break-all font-mono">{res.link}</div>
          <div className="mt-1.5 flex flex-wrap items-center gap-2"><button type="button" className={small} onClick={async () => { try { await navigator.clipboard.writeText(res.link); setCopied(true); } catch { /* the link is on the screen to copy by hand */ } }}>{copied ? labels.copied : labels.copy}</button><span className="text-navy/70">{labels.note}</span></div>
        </div>
      )}
    </div>
  );
}
