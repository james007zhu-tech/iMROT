"use client";
/**
 * 查重 (朱总 2026-12-01): while the name is typed, the suppliers already on file under the same company name are shown
 * with a link — before the save, not after. To file a second company of that name the person ticks the box.
 */
import { useEffect, useState } from "react";
import Link from "next/link";
import { sameSupplier } from "@/lib/supplier";

type Known = { id: string; code: string | null; name: string; nameLocal: string | null };
export function SupplierSameName({ formId, known, labels }: { formId: string; known: Known[]; labels: { title: string; open: string; allow: string } }) {
  const [same, setSame] = useState<Known[]>([]);
  useEffect(() => {
    const form = document.getElementById(formId) as HTMLFormElement | null;
    if (!form) return;
    const val = (n: string) => (form.elements.namedItem(n) as HTMLInputElement | null)?.value ?? "";
    const look = () => { const a = val("nameEn"), b = val("nameLocal"); setSame(known.filter((k) => [a, b].some((n) => sameSupplier(n, k.name) || sameSupplier(n, k.nameLocal))).slice(0, 5)); };
    look();
    form.addEventListener("input", look);
    window.addEventListener("draft-restored", look);
    return () => { form.removeEventListener("input", look); window.removeEventListener("draft-restored", look); };
  }, [formId, known]);
  if (!same.length) return null;
  return (
    <div className="rounded-lg border border-alert bg-alert/10 px-3 py-2 text-[13px] text-alert-ink">
      <div className="font-semibold">⚠ {labels.title}</div>
      <ul className="mt-1 space-y-0.5">{same.map((k) => <li key={k.id}><span className="font-mono">{k.code}</span> {k.name}{k.nameLocal ? ` · ${k.nameLocal}` : ""} <Link href={k.code ? `/suppliers/${k.code}` : `/suppliers/new?id=${k.id}`} target="_blank" className="ml-1 text-blue underline">{labels.open}</Link></li>)}</ul>
      <label className="mt-2 flex items-center gap-2 text-navy"><input type="checkbox" name="allowSameName" form={formId} /> {labels.allow}</label>
    </div>
  );
}
