"use client";
/**
 * 供货品类 picker (朱总 2026-12-20): tap a tag to give it to the supplier, tap its ★ to mark the supplier 主力 for it.
 * Candidates read from the file's own words come dashed — they count only once tapped (or, on the confirm page, are
 * pre-chosen and count when the person presses 确认). A new tag shows the ones that look like it first.
 * Posts `cat` (each chosen tag) and `mainCat` (each 主力 tag).
 */
import { useMemo, useState } from "react";
import { CATEGORY_POOL, canonCategory, similarCategories } from "@/lib/supplier-tags";

export type PickerLabels = { main: string; mainHint: string; suggested: string; add: string; addHint: string; similar: string; useNew: string; more: string; less: string };
export function CategoryPicker({ chosen, main, suggested = [], inUse = [], preselect = false, compact = false, labels, names }: { chosen: string[]; main: string[]; suggested?: string[]; inUse?: string[]; preselect?: boolean; compact?: boolean; labels: PickerLabels; /** the tags' names in the language of the page (English, Thai); absent = the tag as stored */ names?: Record<string, string> }) {
  const nm = (t: string) => names?.[t] ?? t;
  const [cats, setCats] = useState<string[]>(preselect ? [...new Set([...chosen, ...suggested])] : chosen);
  const [mains, setMains] = useState<string[]>(main);
  const [typed, setTyped] = useState("");
  const [open, setOpen] = useState(!compact);
  const pool = useMemo(() => [...new Set([...CATEGORY_POOL.map((c) => c.tag), ...inUse, ...chosen])], [inUse, chosen]);
  const toggle = (t: string) => { setCats((c) => (c.includes(t) ? c.filter((x) => x !== t) : [...c, t])); setMains((m) => m.filter((x) => x !== t)); };
  const star = (t: string) => setMains((m) => (m.includes(t) ? m.filter((x) => x !== t) : [...m, t]));
  const canon = typed.trim() ? canonCategory(typed) : "";
  const isNew = !!canon && !pool.includes(canon);
  const alike = isNew ? similarCategories(typed, pool) : [];
  const add = (t: string) => { if (t && !cats.includes(t)) setCats((c) => [...c, t]); setTyped(""); };
  const rest = pool.filter((t) => !cats.includes(t));
  const hint = suggested.filter((t) => !cats.includes(t));
  const chip = "inline-flex min-h-9 items-center gap-1 rounded-full border px-3 py-1 text-sm";
  return (
    <div className="space-y-2" data-category-picker>
      {cats.map((t) => <input key={`c${t}`} type="hidden" name="cat" value={t} />)}
      {mains.filter((t) => cats.includes(t)).map((t) => <input key={`m${t}`} type="hidden" name="mainCat" value={t} />)}
      {cats.length > 0 && <div className="flex flex-wrap gap-1.5" data-chosen>
        {cats.map((t) => <span key={t} className={`${chip} border-navy bg-navy text-white`} data-cat={t}>
          <button type="button" onClick={() => star(t)} aria-pressed={mains.includes(t)} title={labels.mainHint} data-star={t} className={`-ml-1 rounded-full px-1.5 text-base leading-none ${mains.includes(t) ? "text-[#F5B700]" : "text-white/40"}`}>★</button>
          {nm(t)}{mains.includes(t) ? <span className="rounded bg-[#F5B700] px-1 text-[11px] font-bold text-navy">{labels.main}</span> : null}
          <button type="button" onClick={() => toggle(t)} aria-label={`✕ ${nm(t)}`} className="-mr-1 rounded-full px-1.5 text-white/70">✕</button>
        </span>)}
      </div>}
      {cats.length > 0 && <p className="text-xs text-navy/60">{labels.mainHint}</p>}
      {hint.length > 0 && <div className="flex flex-wrap items-center gap-1.5" data-suggested><span className="text-xs text-navy/60">{labels.suggested}</span>
        {hint.map((t) => <button key={t} type="button" onClick={() => add(t)} className={`${chip} border-dashed border-blue text-blue`} data-suggest={t}>+ {nm(t)}</button>)}</div>}
      {open ? <div className="flex flex-wrap gap-1.5" data-pool>{rest.filter((t) => !hint.includes(t)).map((t) => <button key={t} type="button" onClick={() => add(t)} className={`${chip} bg-white text-navy`} data-add={t}>{nm(t)}</button>)}
        {compact && <button type="button" onClick={() => setOpen(false)} className="text-xs text-blue">{labels.less}</button>}</div>
        : <button type="button" onClick={() => setOpen(true)} className="text-xs text-blue" data-more>{labels.more}</button>}
      <div className="flex flex-wrap items-center gap-2">
        <input value={typed} onChange={(e) => setTyped(e.target.value)} onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); if (canon && (!isNew || !alike.length)) add(canon); } }} placeholder={labels.addHint} aria-label={labels.add} data-nodraft-field className="min-h-9 w-56 max-w-full rounded-md border px-2 py-1 text-sm" />
        {canon && !isNew && <button type="button" onClick={() => add(canon)} className={`${chip} border-blue text-blue`} data-typed-hit>+ {nm(canon)}</button>}
        {isNew && alike.length > 0 && <span className="flex flex-wrap items-center gap-1.5 text-xs text-navy/70" data-alike>{labels.similar}{alike.map((t) => <button key={t} type="button" onClick={() => add(t)} className={`${chip} border-blue text-blue`}>+ {nm(t)}</button>)}</span>}
        {isNew && <button type="button" onClick={() => add(canon)} className={`${chip} border-navy/40 text-navy`} data-new>{labels.useNew} “{canon}”</button>}
      </div>
    </div>
  );
}
