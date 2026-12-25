import Link from "next/link";
import { OTHER, ringPath, type Part } from "@/lib/asset-dashboard";

/**
 * The chart forms of the equipment dashboard (朱总 2026-12-25: "看比例的要用饼图，看对比的可以看柱状图，不要一种图形走到底").
 *   · `Share`  — a pie with its legend: how one whole splits. Each slice and each legend row is a link.
 *   · `Ranked` — horizontal bars, largest first: comparing many named things (series, machines).
 *   · `Columns`— upright bars along an ordered axis: power bands, plants in their own order, months.
 *   · `Gauge`  — one ring: a single share of the whole (how much of the ledger is confirmed).
 * Drawn on the server as SVG / CSS, no chart library and no script. Colours: eight categorical slots checked for
 * colour-blind separation in this order; grey for "not recorded" and for the folded tail. Identity never rests on colour
 * alone — every pie has its legend with the figures, and every mark carries a tooltip.
 */
export const SLOTS = ["#257de0", "#f47230", "#00b894", "#f2a600", "#ee7fac", "#008a17", "#6a4ce2", "#ec4647"];
export const GREY_NONE = "#c9cfd9", GREY_OTHER = "#98a2b3", BAR = "#257de0";
const inkOn = (fill: string) => (fill === "#f2a600" || fill === "#fbb315" || fill === GREY_NONE ? "#0b0b0b" : "#ffffff");
const num = (n: number) => n.toLocaleString("en-US");
const pctText = (share: number) => (share > 0 && share < 0.01 ? "<1%" : `${Math.round(share * 100)}%`);

export function Share({ parts, color, label, href, selected, unit, field }: { parts: Part[]; color: (key: string) => string; label: (key: string) => string; href: (key: string) => string | null; selected?: string; unit: string; field: string }) {
  const C = 80, R1 = 78, R0 = 0, mid = R1 * 0.64; // a full pie: he asked for 饼图, and the total stands beside the title
  return (
    <div className="flex flex-col items-center gap-3 sm:flex-row sm:items-start" data-share={field}>
      <svg viewBox="0 0 160 160" className="h-40 w-40 shrink-0" role="img" aria-label={parts.map((p) => `${label(p.key)} ${pctText(p.share)}`).join(", ")}>
        {parts.map((p) => { const fill = color(p.key), to = href(p.key), a = 2 * Math.PI * ((p.from + p.to) / 2) - Math.PI / 2;
          const slice = <><path d={ringPath(C, C, R0, R1, p.from, p.to)} fill={fill} stroke="#ffffff" strokeWidth={parts.length > 1 ? 2 : 0} fillRule="evenodd" opacity={selected && selected !== p.key ? 0.3 : 1} data-slice={p.key}><title>{`${label(p.key)} · ${num(p.n)} ${unit} · ${pctText(p.share)}`}</title></path>
            {p.share >= 0.06 && <text x={C + mid * Math.cos(a)} y={C + mid * Math.sin(a)} textAnchor="middle" dominantBaseline="central" fontSize="11" fontWeight="600" fill={inkOn(fill)} opacity={selected && selected !== p.key ? 0.45 : 1} pointerEvents="none">{pctText(p.share)}</text>}</>;
          return to ? <a key={p.key} href={to}>{slice}</a> : <g key={p.key}>{slice}</g>; })}
      </svg>
      <ul className="w-full min-w-0 flex-1 text-sm" data-legend>
        {parts.map((p) => { const to = href(p.key), row = <><span className="h-2.5 w-2.5 shrink-0 rounded-[3px]" style={{ background: color(p.key) }} /><span className="min-w-0 flex-1 truncate" title={label(p.key)}>{label(p.key)}</span><span className="tabular-nums">{num(p.n)}</span><span className="w-10 text-right text-xs tabular-nums text-navy/60">{pctText(p.share)}</span></>;
          const cls = `flex items-center gap-2 rounded px-1 py-[3px] ${selected === p.key ? "bg-[#EAF0FB] font-semibold" : ""}`;
          return <li key={p.key}>{to ? <Link href={to} className={`${cls} hover:bg-[#F4F7FB]`} data-part={p.key}>{row}</Link> : <div className={cls} data-part={p.key === OTHER ? "other" : p.key}>{row}</div>}</li>; })}
      </ul>
    </div>
  );
}

export function Ranked({ rows, label, href, selected, field, tip, tone = BAR, empty }: { rows: { key: string; n: number }[]; label: (key: string) => string; href: (key: string) => string; selected?: string; field: string; tip?: (key: string) => string; tone?: string; empty: string }) {
  const max = Math.max(1, ...rows.map((r) => r.n));
  return (
    <ul data-bars={field}>
      {rows.map((r) => (
        <li key={r.key}><Link href={href(r.key)} title={tip?.(r.key)} className={`grid grid-cols-[minmax(0,11rem)_1fr_auto] items-center gap-2 rounded px-1 py-1 text-sm hover:bg-[#F4F7FB] ${selected === r.key ? "bg-[#EAF0FB] font-semibold" : ""}`} data-bar={r.key}>
          <span className="truncate" title={label(r.key)}>{label(r.key)}</span>
          <span className="block h-2.5"><span className="block h-2.5 rounded-r-[4px]" style={{ width: `${Math.max(1.5, (r.n / max) * 100)}%`, background: tone }} /></span>
          <span className="min-w-8 whitespace-nowrap text-right tabular-nums">{num(r.n)}</span>
        </Link></li>))}
      {rows.length === 0 && <li className="py-2 text-sm text-navy/60">{empty}</li>}
    </ul>
  );
}

export function Columns({ rows, label, value = (r) => num(r.n), size = (r) => r.n, href, tip, selected, tone = BAR, field }: { rows: { key: string; n: number; kw?: number }[]; label: (key: string) => string; value?: (r: { key: string; n: number; kw?: number }) => string; size?: (r: { key: string; n: number; kw?: number }) => number; href?: (key: string) => string; tip?: (key: string) => string; selected?: string; tone?: string; field: string }) {
  const max = Math.max(1, ...rows.map(size));
  return (
    <div className="mb-6 flex h-40 items-stretch gap-1 border-b border-[#c2c2c2] sm:gap-1.5" data-cols={field}>
      {rows.map((r) => { const v = size(r), body = <><span className="whitespace-nowrap text-[10px] tabular-nums text-navy/80 sm:text-[11px]">{v ? value(r) : ""}</span><span className="mt-0.5 w-full max-w-6 rounded-t-[4px]" style={{ height: `${v ? Math.max(2, (v / max) * 78) : 0}%`, background: tone, opacity: selected && selected !== r.key ? 0.3 : 1 }} /></>;
        const cls = "flex h-full min-w-0 flex-1 flex-col items-center justify-end";
        return <div key={r.key} className="relative flex min-w-0 flex-1 flex-col pb-0" data-col={r.key}>{href ? <Link href={href(r.key)} title={tip?.(r.key)} className={`${cls} hover:opacity-80`}>{body}</Link> : <div className={cls} title={tip?.(r.key)}>{body}</div>}
          <span className="absolute inset-x-0 top-full mt-1 overflow-hidden whitespace-nowrap text-center text-[10px] text-navy/65 sm:text-[11px]">{label(r.key)}</span></div>; })}
    </div>
  );
}

export function Gauge({ share, label, note }: { share: number; label: string; note: string }) {
  const s = Math.max(0, Math.min(1, share));
  return (
    <div className="flex min-w-0 flex-col items-center text-center" data-gauge>
      <svg viewBox="0 0 80 80" className="h-20 w-20" role="img" aria-label={`${label} ${pctText(s)}`}>
        <circle cx="40" cy="40" r="31" fill="none" stroke="#E8EEF7" strokeWidth="9" />
        {s > 0 && <path d={ringPath(40, 40, 26.5, 35.5, 0, s)} fill="#008a17" fillRule="evenodd" />}
        <text x="40" y="40" textAnchor="middle" dominantBaseline="central" fontSize="15" fontWeight="700" fill="#0B2A4A">{pctText(s)}</text>
        <title>{`${label} · ${note}`}</title>
      </svg>
      <div className="mt-1 text-xs leading-tight">{label}</div><div className="text-[11px] tabular-nums text-navy/55">{note}</div>
    </div>
  );
}
