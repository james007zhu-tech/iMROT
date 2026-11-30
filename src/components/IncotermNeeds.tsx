"use client";
/**
 * 报价按 Incoterm 调整 (朱总 2026-11-30): on the PFTH page each cost line says whether the chosen term asks for it. When
 * the term is changed in the form, the marks follow at once — before anything is saved.
 */
import { useEffect } from "react";

export function IncotermNeeds({ select, needs }: { /** name of the Incoterm <select> in the same form */ select: string; needs: Record<string, readonly string[]> }) {
  useEffect(() => {
    const el = document.querySelector<HTMLSelectElement>(`select[name="${select}"]`);
    if (!el) return;
    const mark = () => { const want = needs[el.value] ?? []; document.querySelectorAll<HTMLElement>("[data-charge]").forEach((row) => { const tag = row.querySelector<HTMLElement>("[data-need]"); if (tag) tag.hidden = !want.includes(row.dataset.charge ?? ""); }); };
    mark();
    el.addEventListener("change", mark);
    return () => el.removeEventListener("change", mark);
  }, [select, needs]);
  return null;
}
