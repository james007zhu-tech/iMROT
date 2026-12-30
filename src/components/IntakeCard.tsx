"use client";
import { useState } from "react";
import { useTranslations } from "next-intl";
import { matchCustomers } from "@/components/CustomerPicker";
import { TableAlign } from "@/components/TableAlign";

export type IntakeCheck = { level: "ok" | "warn" | "fail"; code: string; p?: Record<string, string | number> };
export type IntakeButton = { label: string; id?: string; href?: string; primary?: boolean; state?: "done" | "cancelled" | "failed" | "busy"; note?: string; doneHref?: string };
export type IntakeMachine = { type: string; brand?: string; model?: string; serial?: string; rated?: string; state: "new" | "known" | "elsewhere" | "noSerial"; code?: string; owner?: string; doubt?: boolean };
export type IntakeAsk = { key: string; kind: "customer" | "text" | "choice"; choices?: { v: string; l: string }[]; why?: string; label?: string; options?: { id: string; code: string; name: string; nameLocal: string | null }[]; value?: string; required?: boolean };
export type IntakeProposal = { kind: string; files: string[]; summary: string; facts: { k: string; v: string; doubt?: boolean; href?: string }[]; checks: IntakeCheck[]; lines?: { no: number; part?: string; desc?: string; qty?: number; price?: number; to?: string; state: "ok" | "near" | "none"; doubt?: boolean }[]; machines?: IntakeMachine[]; asks?: IntakeAsk[]; buttons: IntakeButton[] };

const MARK = { ok: ["✓", "text-[#1F8A4C]"], warn: ["!", "text-[#B7791F]"], fail: ["✕", "text-alert-ink"] } as const;
const num = (n: number) => n.toLocaleString("en-US", { maximumFractionDigits: 2 });

/**
 * 一个入口 (2026-11-30): what the system made of one paper — what it is, what it matches, what was verified — and the
 * button that does it. Yellow = a value to look at before confirming; a red line means the one-click was withheld.
 */
export function IntakeCard({ p, onDecide }: { p: IntakeProposal; onDecide: (button: number, go: boolean, answers?: Record<string, string>) => void }) {
  // 设备进门: what only the person can say (whose the machines are, who brought them, what the customer says is wrong)
  const [vals, setVals] = useState<Record<string, string>>(() => Object.fromEntries((p.asks ?? []).filter((a) => a.value).map((a) => [a.key, a.value!])));
  const [q, setQ] = useState("");
  const missing = (p.asks ?? []).some((a) => a.required && !vals[a.key]);
  const t = useTranslations("intake");
  const u = useTranslations("ui");
  // a refusal comes back as a stable code ("INQUIRY_CLOSED:PRTH…"): said in the reader's language where there are words for it
  const why = (note?: string) => { const [code, ...rest] = (note ?? "").split(":"); return /^[A-Z][A-Z0-9_]+$/.test(code) && u.has(`err_${code}`) ? u(`err_${code}`, { detail: rest.join(":") }) : note; };
  const label = (b: IntakeButton) => { const [k, arg] = b.label.split(":"); return t.has(`b.${k}`) ? t(`b.${k}`, { no: arg ?? "" }) : b.label; };
  const check = (c: IntakeCheck) => (t.has(`c.${c.code}`) ? t(`c.${c.code}`, c.p ?? {}) : `${c.code}${c.p ? ` ${Object.values(c.p).join(" ")}` : ""}`);
  // what was done, in the reader's language, with the numbers the action gave back (IBTH…, STH…, CTH…)
  const done = (b: IntakeButton) => { const k = b.label.split(":")[0]; if (!t.has(`done.${k}`)) return b.note ?? label(b); const nos = [...new Set((b.note ?? "").match(/\b(?:TEST-)?[A-Z]{1,2}TH\d{6,}\b/g) ?? [])].filter((n) => !p.facts.some((f) => f.v.includes(n)) && !p.checks.some((c) => Object.values(c.p ?? {}).some((v) => String(v).includes(n)))); const to = k === "ROUTE_REPAIR" ? (b.note?.includes(" → ") ? t("assignedTo", { who: b.note.split(" → ")[1] }) : t("notAssigned")) : ""; return `${t(`done.${k}`)}${nos.length ? ` · ${nos.join("、")}` : ""}${to ? ` · ${to}` : ""}`; };
  const acted = p.buttons.some((b) => b.state === "done" || b.state === "cancelled");
  const pending = p.buttons.some((b) => b.id && !b.state);
  return (
    <div className="mt-2 rounded-xl border border-navy/15 bg-white px-3 py-2.5 text-[13px] text-navy">
      <div className="flex flex-wrap items-baseline gap-x-2">
        <b className="text-[14px]">{t.has(`kind.${p.kind}`) ? t(`kind.${p.kind}`) : p.kind}</b>
        <span className="text-navy/60">{p.files.join("、")}</span>
      </div>
      {p.summary && <div className="mt-0.5 text-navy/75">{p.summary}</div>}
      {p.facts.length > 0 && (
        <dl className="mt-2 grid grid-cols-[max-content_1fr] gap-x-3 gap-y-0.5">
          {p.facts.map((f, i) => (
            <div key={i} className="contents">
              <dt className="whitespace-nowrap text-navy/55">{t.has(`f.${f.k}`) ? t(`f.${f.k}`) : f.k}</dt>
              <dd className="min-w-0 break-words">{f.href ? <a href={f.href} className="text-blue hover:underline">{f.v}</a> : <span className={f.doubt ? "rounded bg-[#FFF1C2] px-1" : ""}>{f.v}</span>}{f.doubt && <span className="ml-1 text-[11px] text-[#B7791F]">{t("look")}</span>}</dd>
            </div>
          ))}
        </dl>
      )}
      {p.lines && p.lines.length > 0 && (
        <div className="mt-2 overflow-x-auto">
          <table className="w-full border-collapse text-[12px]">
            <TableAlign />
            <thead><tr className="text-left text-navy/55"><th className="whitespace-nowrap border-b border-navy/15 py-1 pr-2 font-normal">#</th><th className="whitespace-nowrap border-b border-navy/15 py-1 pr-2 font-normal">{t("col.part")}</th><th className="whitespace-nowrap border-b border-navy/15 py-1 pr-2 text-right font-normal">{t("col.qty")}</th>{p.lines.some((l) => l.price != null) && <th className="whitespace-nowrap border-b border-navy/15 py-1 pr-2 text-right font-normal">{t("col.price")}</th>}<th className="whitespace-nowrap border-b border-navy/15 py-1 font-normal">{t("col.to")}</th></tr></thead>
            <tbody>{p.lines.slice(0, 15).map((l) => (
              <tr key={l.no} className="align-top">
                <td className="border-b border-hair py-1 pr-2">{l.no}</td>
                <td className="border-b border-hair py-1 pr-2"><span className={`font-mono ${l.doubt ? "rounded bg-[#FFF1C2] px-1" : ""}`}>{l.part ?? "—"}</span>{l.desc && <div className="text-navy/60">{l.desc}</div>}</td>
                <td className="whitespace-nowrap border-b border-hair py-1 pr-2 text-right">{l.qty != null ? num(l.qty) : "—"}</td>
                {p.lines!.some((x) => x.price != null) && <td className="whitespace-nowrap border-b border-hair py-1 pr-2 text-right">{l.price != null ? num(l.price) : "—"}</td>}
                <td className={`whitespace-nowrap border-b border-hair py-1 ${l.state === "ok" ? "text-[#1F8A4C]" : l.state === "near" ? "text-[#B7791F]" : "text-alert-ink"}`}>{l.state === "none" ? t("line.none") : t(l.state === "ok" ? "line.ok" : "line.near", { no: l.to ?? "" })}</td>
              </tr>))}
            </tbody>
          </table>
          {p.lines.length > 15 && <div className="mt-1 text-navy/55">{t("moreLines", { n: p.lines.length - 15 })}</div>}
        </div>
      )}
      {p.machines && p.machines.length > 0 && (
        <div className="mt-2 overflow-x-auto">
          <table className="w-full border-collapse text-[12px]">
            <TableAlign />
            <thead><tr className="text-left text-navy/55"><th className="whitespace-nowrap border-b border-navy/15 py-1 pr-2 font-normal">#</th><th className="whitespace-nowrap border-b border-navy/15 py-1 pr-2 font-normal">{t("m.what")}</th><th className="whitespace-nowrap border-b border-navy/15 py-1 pr-2 font-normal">{t("m.serial")}</th><th className="whitespace-nowrap border-b border-navy/15 py-1 font-normal">{t("m.file")}</th></tr></thead>
            <tbody>{p.machines.map((m, i) => (
              <tr key={i} className="align-top">
                <td className="border-b border-hair py-1 pr-2">{i + 1}</td>
                <td className="border-b border-hair py-1 pr-2"><span className="whitespace-nowrap font-semibold">{t.has(`m.type.${m.type}`) ? t(`m.type.${m.type}`) : m.type}</span> <span className="text-navy/75">{[m.brand, m.model].filter(Boolean).join(" ")}</span>{m.rated && <div className="whitespace-nowrap text-navy/55">{m.rated}</div>}</td>
                <td className="whitespace-nowrap border-b border-hair py-1 pr-2 font-mono"><span className={m.doubt ? "rounded bg-[#FFF1C2] px-1" : ""}>{m.serial ?? "—"}</span></td>
                <td className={`border-b border-hair py-1 ${m.state === "new" ? "text-[#1F8A4C]" : m.state === "known" ? "text-navy/75" : "text-[#8A5A12]"}`}>{m.state === "new" ? <span className="whitespace-nowrap">{t("m.new")}</span> : m.state === "noSerial" ? <span className="whitespace-nowrap">{t("m.noSerial")}</span> : <><a href={`/assets/${m.code}`} className="whitespace-nowrap font-mono text-blue hover:underline">{m.code}</a>{m.owner && <span className="ml-1 text-navy/60">{m.owner}</span>}{m.state === "elsewhere" && <div className="whitespace-nowrap">{t("m.elsewhere")}</div>}</>}</td>
              </tr>))}
            </tbody>
          </table>
        </div>
      )}
      {p.checks.length > 0 && (
        <ul className="mt-2 space-y-0.5">
          {p.checks.map((c, i) => <li key={i} className="flex gap-1.5"><span className={`w-3 shrink-0 text-center font-bold ${MARK[c.level][1]}`}>{MARK[c.level][0]}</span><span className={c.level === "fail" ? "text-alert-ink" : c.level === "warn" ? "text-[#8A5A12]" : "text-navy/75"}>{check(c)}</span></li>)}
        </ul>
      )}
      {p.checks.some((c) => c.level === "fail") && p.buttons.every((b) => !b.id) && <div className="mt-2 rounded bg-alert/10 px-2 py-1 text-alert-ink">{t("held")}</div>}
      {p.asks && p.asks.length > 0 && pending && !acted && (
        <div className="mt-2.5 space-y-2 rounded-lg bg-[#F4F7FB] px-2.5 py-2">
          {p.asks.map((a) => a.kind === "customer" ? (
            <div key={a.key}>
              <div className="font-semibold">{t("ask.customerId")}</div>
              {vals[a.key] ? (
                <div className="mt-1 flex flex-wrap items-center gap-2"><span className="rounded-lg border border-navy/30 bg-white px-2 py-1">{(() => { const c = a.options?.find((o) => o.id === vals[a.key]); return c ? `${c.name}${c.nameLocal && c.nameLocal !== c.name ? ` · ${c.nameLocal}` : ""}` : ""; })()}</span><button type="button" onClick={() => setVals((v) => { const n = { ...v }; delete n[a.key]; return n; })} className="text-blue hover:underline">{t("ask.change")}</button></div>
              ) : (
                <>
                  <input value={q} onChange={(e) => setQ(e.target.value)} placeholder={t("ask.customerHint")} className="mt-1 w-full rounded-lg border border-navy/30 bg-white px-2 py-1.5 text-[13px]" />
                  <div className="mt-1 flex flex-wrap gap-1.5">{(q.trim() ? matchCustomers(q, a.options ?? []) : []).slice(0, 6).map((c) => <button key={c.id} type="button" onClick={() => setVals((v) => ({ ...v, [a.key]: c.id }))} className="rounded-full border border-navy/25 bg-white px-2.5 py-1 text-left hover:border-blue hover:text-blue">{c.name}{c.nameLocal && c.nameLocal !== c.name ? ` · ${c.nameLocal}` : ""}</button>)}</div>
                  {q.trim() && matchCustomers(q, a.options ?? []).length === 0 && <a href="/customers/new" className="mt-1 inline-block text-blue hover:underline">{t("ask.newCustomer")} →</a>}
                </>
              )}
            </div>
          ) : a.kind === "choice" ? (
            <label key={a.key} className="block"><span className="font-semibold text-navy">{t(`ask.${a.key}`)}</span>
              <select value={vals[a.key] ?? ""} onChange={(e) => setVals((v) => ({ ...v, [a.key]: e.target.value }))} className="mt-0.5 w-full rounded-lg border border-navy/30 bg-white px-2 py-2 text-[13px]">
                {(a.choices ?? []).map((c) => <option key={c.v} value={c.v}>{c.v ? c.l : t("ask.nobody")}</option>)}
              </select>
              {a.why ? <span className="mt-0.5 block text-navy/60">{a.why}</span> : null}
            </label>
          ) : (
            <label key={a.key} className="block"><span className="text-navy/70">{a.key.startsWith("serial_") ? t("ask.serial", { what: a.label ?? "" }) : t(`ask.${a.key}`)}</span><input value={vals[a.key] ?? ""} onChange={(e) => setVals((v) => ({ ...v, [a.key]: e.target.value }))} className="mt-0.5 w-full rounded-lg border border-navy/30 bg-white px-2 py-1.5 text-[13px]" /></label>
          ))}
        </div>
      )}
      {p.buttons.length > 0 && (
        <div className="mt-2.5 flex flex-wrap items-center gap-2">
          {p.buttons.map((b, i) => b.id ? (
            b.state === "done" ? <a key={i} href={b.doneHref ?? "#"} className="rounded-lg border border-[#BFE3CB] bg-[#F1FAF4] px-3 py-1.5 text-[#1F8A4C]">✓ {done(b)}{b.doneHref && " →"}</a>
            : b.state === "failed" ? <span key={i} className="rounded-lg border border-alert/40 bg-alert/10 px-3 py-1.5 text-alert-ink">⚠ {why(b.note)}</span>
            : b.state === "cancelled" ? null
            : <button key={i} type="button" disabled={b.state === "busy" || acted || missing} onClick={() => onDecide(i, true, vals)} className={`rounded-lg px-3 py-1.5 font-bold disabled:opacity-40 ${b.primary ? "bg-navy text-white" : "border border-navy/40 bg-white"}`}>{b.state === "busy" ? "…" : label(b)}</button>
          ) : <a key={i} href={b.href} className={`rounded-lg px-3 py-1.5 font-semibold ${b.primary && !pending ? "bg-blue text-white" : "border border-blue/40 bg-white text-blue hover:bg-blue hover:text-white"}`}>{label(b)} →</a>)}
          {pending && !acted && <button type="button" onClick={() => onDecide(-1, false)} className="rounded-lg px-2 py-1.5 text-navy/55 hover:text-alert-ink">{t("b.SKIP")}</button>}
          {p.buttons.some((b) => b.state === "cancelled") && !p.buttons.some((b) => b.state === "done") && <span className="text-navy/55">{t("skipped")}</span>}
        </div>
      )}
    </div>
  );
}
