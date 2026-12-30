"use client";
/**
 * 「更多」 — 表单清理 (朱总 2026-12-29: "现在的每个页面的表单太复杂了"; PRD「按客户定流程」: 收起不删). A form shows what its step
 * needs; the fields that are rarely filled sit here, one tap away. Nothing is deleted: a folded field is still part of
 * the form, is saved with it, and old papers show and print what they hold. The fold opens by itself when one of its
 * fields already has something in it (an amended paper, a draft brought back) — a value is never hidden.
 * Never put a required field inside: the browser cannot point at a field it does not show.
 */
import { useEffect, useRef } from "react";

export function More({ label, open, children, className = "" }: { label: React.ReactNode; /** the server knows a field inside is filled */ open?: boolean; children: React.ReactNode; className?: string }) {
  const ref = useRef<HTMLDetailsElement>(null);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    // what the server stored opens the fold through `open`; here: something the browser put back that the page did not come with
    const filled = () => [...el.querySelectorAll<HTMLInputElement | HTMLTextAreaElement>("input:not([type=hidden]):not([type=checkbox]):not([type=radio]):not([type=file]), textarea")].some((x) => x.value.trim() !== "" && x.value !== x.defaultValue)
      || [...el.querySelectorAll<HTMLSelectElement>("select")].some((x) => x.value !== "" && x.value !== ([...x.options].find((o) => o.defaultSelected)?.value ?? x.options[0]?.value ?? ""))
      || [...el.querySelectorAll<HTMLInputElement>("input[type=checkbox], input[type=radio]")].some((x) => x.checked !== x.defaultChecked);
    const look = () => { if (!el.open && filled()) el.open = true; };
    look();
    const t = window.setTimeout(look, 600); // a draft is put back a moment after the page is drawn
    // … and whatever fills the form later (a draft brought back, 芒果 reading an uploaded paper) is seen too
    const form = el.closest("form");
    window.addEventListener("draft-restored", look);
    form?.addEventListener("input", look); form?.addEventListener("change", look);
    return () => { window.clearTimeout(t); window.removeEventListener("draft-restored", look); form?.removeEventListener("input", look); form?.removeEventListener("change", look); };
  }, []);
  return (
    <details ref={ref} data-more open={open || undefined} className={`rounded-lg border border-dashed border-navy/25 px-3 py-1.5 ${className}`}>
      <summary className="cursor-pointer select-none text-xs font-semibold text-navy/70">{label}</summary>
      <div className="mt-2">{children}</div>
    </details>
  );
}
