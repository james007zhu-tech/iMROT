"use client";
/**
 * 能搜索的下拉菜单 (朱总 2026-12-19: "客户、设备等下拉菜单，上面应该可以搜索，模糊匹配，否则很难找到").
 * One piece for every long drop-down in the app: a <select> with MIN or more options (or marked data-search) no longer
 * opens the phone's wheel — tapping it opens a panel with a search box on top and the options below, matched loosely
 * (src/lib/fuzzy.ts). The <select> itself stays in the form: its name, `required`, the form checks and React's onChange
 * all work as before; the panel only sets its value. Short lists keep the native control.
 * A select whose options come from the server as one types (the machine picker) hears what is typed as an `ss:query`
 * event and may replace its options; the panel follows.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { fuzzyFilter } from "@/lib/fuzzy";

const MIN = 8, SHOW = 120;
type Item = { v: string; l: string; g: string };
const read = (s: HTMLSelectElement): Item[] => Array.from(s.options).filter((o) => !o.disabled).map((o) => ({ v: o.value, l: o.textContent ?? "", g: o.parentElement instanceof HTMLOptGroupElement ? o.parentElement.label : "" }));
const titleOf = (s: HTMLSelectElement) => (s.getAttribute("aria-label") || s.closest("label")?.querySelector("span")?.textContent || (s.id && document.querySelector(`label[for="${CSS.escape(s.id)}"]`)?.textContent) || "").replace(/\s*\*\s*$/, "").trim();

export function SelectSearch({ labels }: { labels: { search: string; none: string; more: string; close: string; add: string; /** shown in a list that takes new entries, before anything is typed: how to add one */ addHow: string; addSearch: string } }) {
  const [sel, setSel] = useState<HTMLSelectElement | null>(null);
  const [q, setQ] = useState("");
  const [items, setItems] = useState<Item[]>([]);
  const [at, setAt] = useState(0);
  const list = useRef<HTMLDivElement>(null);
  // 朱总 2026-12-19 (screen recording): after a choice the phone's own list opened as well, asking a second time — giving
  // the focus back to the <select> does that on iOS. The focus only returns when the panel was opened from the keyboard.
  const byKey = useRef(false);

  // which selects are long enough to get the panel
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const mark = () => document.querySelectorAll<HTMLSelectElement>("select:not([multiple])").forEach((s) => { const on = s.options.length >= MIN || s.hasAttribute("data-search") || s.hasAttribute("data-add"); if (on !== s.hasAttribute("data-ss")) s.toggleAttribute("data-ss", on); });
    const later = () => { clearTimeout(timer); timer = setTimeout(mark, 80); };
    mark();
    const mo = new MutationObserver(later); mo.observe(document.body, { childList: true, subtree: true });
    return () => { mo.disconnect(); clearTimeout(timer); };
  }, []);

  const open = useCallback((s: HTMLSelectElement, typed = "", key = false) => { byKey.current = key; (document.activeElement as HTMLElement | null)?.blur?.(); setItems(read(s)); setQ(typed); setAt(0); setSel(s); if (typed) s.dispatchEvent(new CustomEvent("ss:query", { detail: typed, bubbles: true })); }, []);
  const close = useCallback(() => { const s = sel; setSel(null); if (s && q) s.dispatchEvent(new CustomEvent("ss:query", { detail: "", bubbles: true })); if (byKey.current) s?.focus({ preventScroll: true }); }, [sel, q]);

  // a tap on (or on the label of) a long select opens the panel; so do the keys that would open the native list
  useEffect(() => {
    const usable = (s: HTMLSelectElement) => !s.matches(":disabled") && s.getClientRects().length > 0;
    const click = (e: MouseEvent) => {
      if (sel || !(e.target instanceof Element) || e.target.closest("[data-ss-panel]")) return;
      let hit: HTMLSelectElement | null = null;
      for (const s of document.querySelectorAll<HTMLSelectElement>("select[data-ss]")) {
        if (!usable(s)) continue;
        const r = s.getBoundingClientRect();
        if (e.clientX >= r.left && e.clientX <= r.right && e.clientY >= r.top && e.clientY <= r.bottom && e.target.contains(s)) { hit = s; break; }
      }
      if (!hit && !e.target.closest("input,button,a,textarea,select")) { const c = e.target.closest("label")?.control; if (c instanceof HTMLSelectElement && c.hasAttribute("data-ss") && usable(c)) hit = c; }
      if (!hit) return;
      e.preventDefault(); open(hit);
    };
    const key = (e: KeyboardEvent) => {
      const s = e.target;
      if (sel || !(s instanceof HTMLSelectElement) || !s.hasAttribute("data-ss") || e.ctrlKey || e.metaKey || e.altKey) return;
      const typed = e.key.length === 1 && e.key !== " " ? e.key : "";
      if (typed || ["Enter", " ", "ArrowDown", "ArrowUp"].includes(e.key)) { e.preventDefault(); open(s, typed, true); }
    };
    document.addEventListener("click", click, true); document.addEventListener("keydown", key, true);
    return () => { document.removeEventListener("click", click, true); document.removeEventListener("keydown", key, true); };
  }, [sel, open]);

  // while open: follow the options (they may be replaced as one types), tell the select what is typed, hold the page still
  useEffect(() => {
    if (!sel) return;
    const mo = new MutationObserver(() => setItems(read(sel))); mo.observe(sel, { childList: true, subtree: true });
    const was = document.body.style.overflow; document.body.style.overflow = "hidden";
    return () => { mo.disconnect(); document.body.style.overflow = was; };
  }, [sel]);
  // what is typed goes to the select too (only what the person types here — opening the panel changes nothing)
  const type = (v: string, s = sel) => { setQ(v); setAt(0); s?.dispatchEvent(new CustomEvent("ss:query", { detail: v, bubbles: true })); };

  const found = useMemo(() => fuzzyFilter(items, q, (x) => `${x.l} ${x.g}`), [items, q]);
  const shown = found.slice(0, SHOW);
  const choose = (v: string) => {
    if (!sel) return;
    Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, "value")!.set!.call(sel, v);
    sel.dispatchEvent(new Event("input", { bubbles: true })); sel.dispatchEvent(new Event("change", { bubbles: true }));
    const s = sel; setSel(null); if (byKey.current) s.focus({ preventScroll: true });
  };
  // 可以新增 (data-add): what is typed and not on the list can be taken as a new entry — the form's own save decides what
  // a value "new:<text>" means (a new contact of the customer, for 报修人 and 送修人)
  const typedNew = sel?.hasAttribute("data-add") && q.trim() && !items.some((o) => o.l.trim().toLowerCase() === q.trim().toLowerCase()) ? q.trim().slice(0, 80) : "";
  const addNew = () => {
    if (!sel || !typedNew) return;
    const v = `new:${typedNew}`;
    let o = Array.from(sel.options).find((x) => x.value === v);
    if (!o) { o = document.createElement("option"); o.value = v; o.textContent = typedNew; sel.appendChild(o); }
    choose(v);
  };
  useEffect(() => { list.current?.querySelector(`[data-i="${at}"]`)?.scrollIntoView({ block: "nearest" }); }, [at]);

  return (
    <>
      <style>{`select[data-ss]{pointer-events:none}:has(>select[data-ss]){cursor:pointer}`}</style>
      {sel && (
        <div data-ss-panel className="fixed inset-0 z-[80] flex items-end justify-center bg-navy/45 md:items-center" onClick={(e) => { if (e.target === e.currentTarget) close(); }}>
          <div role="dialog" aria-modal="true" aria-label={titleOf(sel)} className="flex h-[88dvh] w-full flex-col rounded-t-2xl bg-white shadow-xl md:h-auto md:max-h-[72vh] md:w-[36rem] md:rounded-2xl">
            <div className="flex items-center gap-2 border-b border-navy/15 px-4 pb-2 pt-3">
              <span className="min-w-0 flex-1 truncate text-sm font-bold text-navy">{titleOf(sel)}</span>
              <button type="button" onClick={close} aria-label={labels.close} className="-mr-2 flex h-10 w-10 items-center justify-center rounded-full text-lg text-navy/60 hover:bg-navy/10">✕</button>
            </div>
            <div className="px-4 py-2">
              <input autoFocus type="search" enterKeyHint="search" autoComplete="off" autoCorrect="off" spellCheck={false} value={q} onChange={(e) => type(e.target.value)} placeholder={sel.hasAttribute("data-add") ? labels.addSearch : labels.search}
                onKeyDown={(e) => {
                  if (e.key === "Escape") { e.preventDefault(); close(); }
                  else if (e.key === "ArrowDown") { e.preventDefault(); setAt((i) => Math.min(i + 1, shown.length - 1)); }
                  else if (e.key === "ArrowUp") { e.preventDefault(); setAt((i) => Math.max(i - 1, 0)); }
                  else if (e.key === "Enter") { e.preventDefault(); if (shown[at] && (shown[at].v || !typedNew)) choose(shown[at].v); else if (typedNew) addNew(); }
                }}
                className="w-full rounded-lg border border-navy/35 bg-white px-3 py-2.5 text-base outline-none focus:border-blue" />
            </div>
            <div ref={list} className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-2 pb-[max(0.75rem,env(safe-area-inset-bottom))]">
              {typedNew && <button type="button" data-add-new onClick={addNew} className="mb-1 flex min-h-11 w-full items-center gap-2 rounded-lg border border-dashed border-blue/60 bg-blue/5 px-3 py-2.5 text-left text-[15px] font-semibold text-blue">＋ {labels.add.replace("{name}", typedNew)}</button>}
              {/* 可以新增的名单 (朱总 2026-12-19: 没看出来能新增): the way to add is said before anything is typed — tapping it puts the cursor in the box */}
              {sel.hasAttribute("data-add") && !typedNew && <button type="button" data-add-how onClick={(e) => (e.currentTarget.closest("[role=dialog]")?.querySelector("input[type=search]") as HTMLInputElement | null)?.focus()} className="mb-1 flex min-h-11 w-full items-center gap-2 rounded-lg border border-dashed border-blue/60 bg-blue/5 px-3 py-2.5 text-left text-[15px] font-semibold text-blue">＋ {labels.addHow}</button>}
              {shown.length === 0 && !typedNew && <p className="px-3 py-6 text-center text-sm text-navy/60">{labels.none}</p>}
              {shown.map((o, i) => (
                <div key={`${o.v}|${i}`}>
                  {o.g && o.g !== "—" && (i === 0 || shown[i - 1].g !== o.g) && <div className="sticky top-0 bg-white px-3 pb-1 pt-2 text-xs font-semibold text-navy/55">{o.g}</div>}
                  <button type="button" data-i={i} onClick={() => choose(o.v)} onMouseEnter={() => setAt(i)}
                    className={`flex min-h-11 w-full items-start gap-2 rounded-lg px-3 py-2.5 text-left text-[15px] leading-snug ${i === at ? "bg-blue/10" : ""} ${o.v === sel.value ? "font-semibold text-blue" : "text-navy"}`}>
                    <span className="w-4 shrink-0">{o.v === sel.value ? "✓" : ""}</span><span className="min-w-0 break-words">{o.l || "—"}</span>
                  </button>
                </div>
              ))}
              {found.length > shown.length && <p className="px-3 py-3 text-center text-xs text-navy/60">{labels.more.replace("{n}", String(found.length - shown.length))}</p>}
            </div>
          </div>
        </div>
      )}
    </>
  );
}
