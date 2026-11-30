"use client";
import { useTranslations } from "next-intl";

export type IntakeCheck = { level: "ok" | "warn" | "fail"; code: string; p?: Record<string, string | number> };
export type IntakeButton = { label: string; id?: string; href?: string; primary?: boolean; state?: "done" | "cancelled" | "failed" | "busy"; note?: string; doneHref?: string };
export type IntakeProposal = { kind: string; files: string[]; summary: string; facts: { k: string; v: string; doubt?: boolean; href?: string }[]; checks: IntakeCheck[]; lines?: { no: number; part?: string; desc?: string; qty?: number; price?: number; to?: string; state: "ok" | "near" | "none"; doubt?: boolean }[]; buttons: IntakeButton[] };

const MARK = { ok: ["✓", "text-[#1F8A4C]"], warn: ["!", "text-[#B7791F]"], fail: ["✕", "text-alert-ink"] } as const;
const num = (n: number) => n.toLocaleString("en-US", { maximumFractionDigits: 2 });

/**
 * 一个入口 (2026-11-30): what the system made of one paper — what it is, what it matches, what was verified — and the
 * button that does it. Yellow = a value to look at before confirming; a red line means the one-click was withheld.
 */
export function IntakeCard({ p, onDecide }: { p: IntakeProposal; onDecide: (button: number, go: boolean) => void }) {
  const t = useTranslations("intake");
  const u = useTranslations("ui");
  // a refusal comes back as a stable code ("INQUIRY_CLOSED:PRTH…"): said in the reader's language where there are words for it
  const why = (note?: string) => { const [code, ...rest] = (note ?? "").split(":"); return /^[A-Z][A-Z0-9_]+$/.test(code) && u.has(`err_${code}`) ? u(`err_${code}`, { detail: rest.join(":") }) : note; };
  const label = (b: IntakeButton) => { const [k, arg] = b.label.split(":"); return t.has(`b.${k}`) ? t(`b.${k}`, { no: arg ?? "" }) : b.label; };
  const check = (c: IntakeCheck) => (t.has(`c.${c.code}`) ? t(`c.${c.code}`, c.p ?? {}) : `${c.code}${c.p ? ` ${Object.values(c.p).join(" ")}` : ""}`);
  // what was done, in the reader's language, with the numbers the action gave back (IBTH…, STH…, CTH…)
  const done = (b: IntakeButton) => { const k = b.label.split(":")[0]; if (!t.has(`done.${k}`)) return b.note ?? label(b); const nos = [...new Set((b.note ?? "").match(/\b(?:TEST-)?[A-Z]{1,2}TH\d{6,}\b/g) ?? [])].filter((n) => !p.facts.some((f) => f.v.includes(n)) && !p.checks.some((c) => Object.values(c.p ?? {}).some((v) => String(v).includes(n)))); return `${t(`done.${k}`)}${nos.length ? ` · ${nos.join("、")}` : ""}`; };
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
      {p.checks.length > 0 && (
        <ul className="mt-2 space-y-0.5">
          {p.checks.map((c, i) => <li key={i} className="flex gap-1.5"><span className={`w-3 shrink-0 text-center font-bold ${MARK[c.level][1]}`}>{MARK[c.level][0]}</span><span className={c.level === "fail" ? "text-alert-ink" : c.level === "warn" ? "text-[#8A5A12]" : "text-navy/75"}>{check(c)}</span></li>)}
        </ul>
      )}
      {p.checks.some((c) => c.level === "fail") && p.buttons.every((b) => !b.id) && <div className="mt-2 rounded bg-alert/10 px-2 py-1 text-alert-ink">{t("held")}</div>}
      {p.buttons.length > 0 && (
        <div className="mt-2.5 flex flex-wrap items-center gap-2">
          {p.buttons.map((b, i) => b.id ? (
            b.state === "done" ? <a key={i} href={b.doneHref ?? "#"} className="rounded-lg border border-[#BFE3CB] bg-[#F1FAF4] px-3 py-1.5 text-[#1F8A4C]">✓ {done(b)}{b.doneHref && " →"}</a>
            : b.state === "failed" ? <span key={i} className="rounded-lg border border-alert/40 bg-alert/10 px-3 py-1.5 text-alert-ink">⚠ {why(b.note)}</span>
            : b.state === "cancelled" ? null
            : <button key={i} type="button" disabled={b.state === "busy" || acted} onClick={() => onDecide(i, true)} className={`rounded-lg px-3 py-1.5 font-bold disabled:opacity-40 ${b.primary ? "bg-navy text-white" : "border border-navy/40 bg-white"}`}>{b.state === "busy" ? "…" : label(b)}</button>
          ) : <a key={i} href={b.href} className={`rounded-lg px-3 py-1.5 font-semibold ${b.primary && !pending ? "bg-blue text-white" : "border border-blue/40 bg-white text-blue hover:bg-blue hover:text-white"}`}>{label(b)} →</a>)}
          {pending && !acted && <button type="button" onClick={() => onDecide(-1, false)} className="rounded-lg px-2 py-1.5 text-navy/55 hover:text-alert-ink">{t("b.SKIP")}</button>}
          {p.buttons.some((b) => b.state === "cancelled") && !p.buttons.some((b) => b.state === "done") && <span className="text-navy/55">{t("skipped")}</span>}
        </div>
      )}
    </div>
  );
}
