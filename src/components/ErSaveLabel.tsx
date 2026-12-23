"use client";
/**
 * The ERTH's save button says what the save sets going (朱总 2026-12-23 "应该是保存并生成 INTH，而不是生成报告 … 推进到可能的下一步"):
 * machines we repair ourselves get their INTH, machines for a partner their inquiry (PRTH) — read from the 谁来修 choice
 * of every machine that is being received, and following it as the person changes it.
 */
import { useEffect, useState } from "react";

export function ErSaveLabel({ formId, labels }: { formId: string; labels: { self: string; partner: string; both: string; plain: string } }) {
  const [text, setText] = useState(labels.plain);
  useEffect(() => {
    const form = document.getElementById(formId) as HTMLFormElement | null;
    if (!form) return;
    const read = () => {
      const ways = new Set<string>();
      for (const box of form.querySelectorAll<HTMLElement>("[data-route]")) {
        // a machine left out of this receipt (the 这台一起接收 box unticked) sets nothing going
        const card = box.closest("section"); const take = card?.querySelector<HTMLInputElement>('input[type=checkbox][name="assetCode"]');
        if (take && !take.checked) continue;
        const on = box.querySelector<HTMLInputElement>("input[type=radio]:checked"); if (on) ways.add(on.value);
      }
      setText(ways.has("SELF") && ways.has("PARTNER") ? labels.both : ways.has("SELF") ? labels.self : ways.has("PARTNER") ? labels.partner : labels.plain);
    };
    read(); form.addEventListener("change", read);
    return () => form.removeEventListener("change", read);
  }, [formId, labels.both, labels.partner, labels.plain, labels.self]);
  return <span data-save-next>{text}</span>;
}
