"use client";
/**
 * The INTH's conclusion, written by the system first (朱总 2026-12-28). While the engineer has not typed in the field it
 * follows the findings, the cause, the plan and the parts rows of the same form; once touched it is theirs. A value that
 * came with a draft or a saved report counts as theirs unless it is exactly what the system would write.
 */
import { useEffect, useRef } from "react";
import { draftConclusion } from "@/lib/inth-conclusion";

export function ConclusionDraft({ defaultValue, lang, className, rows, hint }: { defaultValue: string; lang: "zh" | "en" | "th"; className: string; rows: number; hint: string }) {
  const ref = useRef<HTMLTextAreaElement>(null), own = useRef(false);
  useEffect(() => {
    const el = ref.current, form = el?.form;
    if (!el || !form) return;
    const val = (n: string) => ((form.elements.namedItem(n) as HTMLInputElement | HTMLTextAreaElement | null)?.value ?? "").trim();
    const compose = () => {
      const parts: string[] = [];
      for (let i = 0; i < 40; i++) { if (!form.elements.namedItem(`nd${i}`)) break; if (val(`nk${i}`) === "LABOUR") continue; const d = val(`nd${i}`) || val(`ns${i}`), q = val(`nq${i}`); if (d && Number(q) > 0) parts.push(`${d} ×${q}`); }
      return draftConclusion({ findings: val("findings"), cause: val("probableCause"), plan: val("repairPlan") || val("recommendation"), parts }, lang);
    };
    own.current = !!el.value.trim() && el.value.trim() !== compose();
    const sync = (e?: Event) => { if (e?.target === el) { own.current = el.value.trim() !== ""; return; } if (!own.current) el.value = compose(); };
    sync();
    form.addEventListener("input", sync); form.addEventListener("change", sync);
    const t = setTimeout(() => { if (!own.current) el.value = compose(); }, 800); // after a draft has been put back into the form
    return () => { form.removeEventListener("input", sync); form.removeEventListener("change", sync); clearTimeout(t); };
  }, [lang]);
  return <><textarea ref={ref} name="conclusion" rows={rows} defaultValue={defaultValue} className={className} data-conclusion /><p className="mt-0.5 text-xs text-navy/60">{hint}</p></>;
}
