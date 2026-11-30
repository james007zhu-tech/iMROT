"use client";
/** Repeating form rows: the server renders `children` (all possible rows); this shows the first `initial` and reveals one per click.
 *  Rows that hold a value after a restored draft (see FormMemory) are shown again. */
import { Children, cloneElement, isValidElement, useEffect, useRef, useState } from "react";

export function RevealRows({ children, initial = 1, addLabel, removeLabel }: { children: React.ReactNode; initial?: number; addLabel: string; /** 选错了要能删 (朱总 2026-11-30): with this, every row carries a ✕ that empties it — an empty row is not saved */ removeLabel?: string }) {
  const rows = Children.toArray(children);
  const [n, setN] = useState(initial);
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const on = () => {
      const divs = Array.from(box.current?.querySelectorAll(":scope > div[data-row]") ?? []);
      let last = -1;
      divs.forEach((d, i) => { if (Array.from(d.querySelectorAll("input,textarea")).some((x) => (x as HTMLInputElement).type !== "checkbox" && (x as HTMLInputElement).value.trim() && !(x as HTMLInputElement).defaultValue)) last = i; });
      setN((cur) => Math.max(cur, last + 1));
    };
    window.addEventListener("draft-restored", on);
    return () => window.removeEventListener("draft-restored", on);
  }, []);
  // Phone (朱总 2026-11-10): a row of a line table becomes a card of its own — numbered, alternate ground, every
  // field under its name. Names come from the desktop header row just above (hidden on a phone), else the placeholder.
  const [heads, setHeads] = useState<string[]>([]);
  useEffect(() => {
    const h = box.current?.previousElementSibling;
    if (h && (h.classList.contains("md:grid") || h.classList.contains("xl:grid"))) setHeads(Array.from(h.children).map((x) => x.textContent ?? ""));
  }, []);
  // the ✕ of a row: every field of the row back to empty, and whoever listens to the fields (the part's name under the
  // number, the running sums, the stock check) is told
  const clear = (i: number) => {
    const row = box.current?.querySelectorAll(":scope > div[data-row]")[i];
    if (!row) return;
    row.querySelectorAll<HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement>("input,select,textarea").forEach((el) => {
      if (el.disabled || (el as HTMLInputElement).type === "hidden") return;
      if ((el as HTMLInputElement).type === "checkbox" || (el as HTMLInputElement).type === "radio") (el as HTMLInputElement).checked = false; else el.value = "";
      el.classList.remove("field-bad");
      el.dispatchEvent(new Event("input", { bubbles: true })); el.dispatchEvent(new Event("change", { bubbles: true }));
    });
    row.querySelectorAll<HTMLElement>("[data-row-hint]").forEach((x) => { x.hidden = true; });
    row.querySelector<HTMLElement>("input,select,textarea")?.focus();
  };
  useEffect(() => { const h = box.current?.previousElementSibling as HTMLElement | null; if (removeLabel && h && (h.classList.contains("md:grid") || h.classList.contains("xl:grid"))) h.style.paddingRight = "3rem"; }, [removeLabel]);
  const card = (r: React.ReactNode, i: number) => {
    if (!isValidElement<{ className?: string; children?: React.ReactNode }>(r) || typeof r.type !== "string" || !/\bgrid\b/.test(r.props.className ?? "")) return r;
    // a row too wide for a tablet (xl:grid-cols-…) stays a card with named fields up to 1280px (朱总 2026-11-18 截图)
    const wide = /\bxl:grid-cols-/.test(r.props.className ?? "");
    const cells = Children.toArray(r.props.children).map((c, j) => {
      const p = isValidElement<{ placeholder?: string; className?: string }>(c) ? c.props : undefined;
      if (p?.className?.includes("row-note")) return <div key={j} className="row-note">{c}</div>; // a note under the line: the full width
      const name = heads[j] || p?.placeholder;
      return <label key={j} className="flex min-w-0 flex-col gap-0.5"><span className={`truncate text-[11px] text-navy/60 ${wide ? "xl:hidden" : "md:hidden"}`}>{name || "\u00a0"}</span>{c}</label>;
    });
    return cloneElement(r, { className: `${r.props.className} ${wide ? `max-xl:rounded-xl max-xl:border max-xl:border-hair max-xl:p-3 ${i % 2 ? "max-xl:bg-[#E9F0F9]" : "max-xl:bg-white"}` : `max-md:rounded-xl max-md:border max-md:border-hair max-md:p-3 ${i % 2 ? "max-md:bg-[#E9F0F9]" : "max-md:bg-white"}`}` },
      <span key="no" className={`col-span-full -mb-1 text-xs font-bold text-blue ${wide ? "xl:hidden" : "md:hidden"}`}>#{i + 1}</span>, ...cells);
  };
  return (
    <div ref={box} className="space-y-3 md:space-y-2">
      {rows.map((r, i) => removeLabel
        ? <div key={i} data-row hidden={i >= n} className={i >= n ? undefined : "flex items-start gap-2"}><div className="min-w-0 flex-1">{card(r, i)}</div><button type="button" title={removeLabel} aria-label={`${removeLabel} #${i + 1}`} onClick={() => clear(i)} className="mt-0.5 inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-lg border border-navy/30 bg-white text-base text-navy/70 hover:border-fault hover:text-fault">✕</button></div>
        : <div key={i} data-row hidden={i >= n}>{card(r, i)}</div>)}
      {n < rows.length && addLabel && <button type="button" onClick={() => setN(n + 1)} className="min-h-10 rounded-lg border border-navy/45 bg-white px-3 text-sm font-semibold">＋ {addLabel}</button>}
    </div>
  );
}
