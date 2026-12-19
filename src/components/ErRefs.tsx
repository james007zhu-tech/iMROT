"use client";
/**
 * 客户的单号和料号 on the ERTH form (流程简化 第 1 步, 朱总 2026-12-19).
 *  - RefInput: one of the three fields. Filled by a reading it is blue; doubtful it is orange with the reason under it
 *    and 「我核对过了」 — one tap (or retyping) clears the orange.
 *  - ErRefMatcher: when the upload box has read a paper, the customer part numbers of its lines are placed on the
 *    machines of this ERTH — by serial number first, else by model (orange: to be checked); a line that fits no machine
 *    is listed for the person to place by hand or to drop ("不是这批的"). It also tells the save which values were read
 *    and not retyped (`refsRead`), and lets a sender read from the paper be added to the customer's people.
 */
import { useEffect, useRef, useState } from "react";

const loose = (s: string) => s.replace(/[\s\-_.:/]/g, "").toUpperCase();

export function RefInput({ name, form, defaultValue, placeholder, labels, className }: { name: string; form?: string; defaultValue?: string; placeholder?: string; className: string; labels: { checked: string; readOk: string } }) {
  const ref = useRef<HTMLInputElement>(null);
  const [state, setState] = useState<{ doubt: boolean; read: boolean; note: string }>({ doubt: false, read: false, note: "" });
  useEffect(() => {
    const el = ref.current; if (!el) return;
    const look = () => setState({ doubt: el.classList.contains("ai-uncertain"), read: el.classList.contains("ai-filled") || el.classList.contains("ai-uncertain"), note: el.dataset.note ?? "" });
    const mo = new MutationObserver(look); mo.observe(el, { attributes: true, attributeFilter: ["class", "data-note"] });
    // a person retyping it makes it theirs: no longer "read"
    const typed = (e: Event) => { if (e.isTrusted) { delete el.dataset.read; delete el.dataset.note; } };
    el.addEventListener("input", typed);
    return () => { mo.disconnect(); el.removeEventListener("input", typed); };
  }, []);
  const confirm = () => { const el = ref.current; if (!el) return; el.classList.remove("ai-uncertain"); el.classList.add("ai-filled"); delete el.dataset.note; };
  return (
    <>
      <input ref={ref} name={name} form={form} defaultValue={defaultValue ?? ""} placeholder={placeholder} maxLength={80} autoComplete="off" autoCapitalize="characters" spellCheck={false} className={`${className} font-mono`} />
      {state.doubt ? <span className="text-xs leading-relaxed text-[#8A5200]">{state.note} <button type="button" onClick={confirm} className="whitespace-nowrap font-bold underline">{labels.checked}</button></span>
        : state.read ? <span className="text-xs text-[#2F6B3F]">{state.note || labels.readOk}</span> : null}
    </>
  );
}

type Line = { serialNumber?: string; modelCode?: string; customerPartNo?: string; description?: string; confidence?: string };
type Machine = { code: string; serial: string; model: string; field: string };

export function ErRefMatcher({ formId, machines, labels }: { formId: string; machines: Machine[]; labels: { bySerial: string; byModel: string; differs: string; unclear: string; headDoubt: string; left: string; pick: string; notThis: string; says: string } }) {
  const [left, setLeft] = useState<Line[]>([]);
  const form = () => document.getElementById(formId) as HTMLFormElement | null;
  const input = (name: string) => form()?.elements.namedItem(name) as HTMLInputElement | null;

  const put = (m: Machine, line: Line, how: "serial" | "model" | "hand", file: string) => {
    const el = input(m.field); const v = (line.customerPartNo ?? "").trim();
    if (!el || !v || el.dataset.touched === "1") return false; // what a person typed stays
    const before = el.value.trim();
    if (before && loose(before) === loose(v)) return true;
    const unsure = Number(line.confidence ?? "1") < 0.8;
    el.value = v; el.dataset.read = "1";
    const doubt = how === "model" || unsure || !!before;
    el.dataset.note = how === "model" ? labels.byModel : unsure ? labels.unclear : before ? labels.differs.replace("{old}", before) : labels.bySerial.replace("{file}", file);
    el.classList.remove("ai-filled", "ai-uncertain"); el.classList.add(doubt ? "ai-uncertain" : "ai-filled");
    el.dispatchEvent(new Event("input", { bubbles: true }));
    return true;
  };

  useEffect(() => {
    const f = form(); if (!f) return;
    const on = (e: Event) => {
      const d = (e as CustomEvent<{ fields?: Record<string, string>; lines?: Line[]; uncertain?: string[]; files?: string[] }>).detail ?? {};
      const file = d.files?.[0] ?? "";
      // the two numbers on top were filled by name: remember they were read, and say why an orange one is orange
      for (const k of ["customerRequestNo", "customerInquiryNo"]) { const el = input(k); if (el && d.fields?.[k] && el.value.trim() === d.fields[k].trim()) { el.dataset.read = "1"; el.dataset.note = d.uncertain?.includes(k) ? labels.headDoubt : labels.bySerial.replace("{file}", file); } }
      // 送修人 read from the paper and not among the customer's people yet: offered as a new person
      const s = f.elements.namedItem("sender");
      if (s instanceof HTMLSelectElement && d.fields?.sender && !s.value) { const name = d.fields.sender.trim().slice(0, 80); let o = Array.from(s.options).find((x) => x.value === name || x.value === `new:${name}`); if (!o) { o = document.createElement("option"); o.value = `new:${name}`; o.textContent = name; s.appendChild(o); } s.value = o.value; s.classList.add("ai-uncertain"); s.dispatchEvent(new Event("change", { bubbles: true })); }
      const lines = (d.lines ?? []).filter((l) => l.customerPartNo?.trim());
      const taken = new Set<string>(), rest: Line[] = [];
      for (const l of lines) {
        const sn = l.serialNumber ? loose(l.serialNumber) : "";
        const m = sn ? machines.find((x) => !taken.has(x.code) && x.serial && loose(x.serial) === sn) : undefined;
        if (m && put(m, l, "serial", file)) { taken.add(m.code); continue; }
        rest.push(l);
      }
      const still: Line[] = [];
      for (const l of rest) {
        const md = l.modelCode ? loose(l.modelCode) : "";
        const fits = md ? machines.filter((x) => !taken.has(x.code) && x.model && (loose(x.model) === md || loose(x.model).includes(md) || md.includes(loose(x.model)))) : [];
        if (fits.length === 1 && put(fits[0], l, "model", file)) { taken.add(fits[0].code); continue; }
        still.push(l);
      }
      setLeft((x) => [...x, ...still]);
    };
    // which of the three kinds of field still hold what the reading wrote
    const data = (e: FormDataEvent) => {
      const read: string[] = [];
      for (const k of ["customerRequestNo", "customerInquiryNo"]) if (input(k)?.dataset.read === "1") read.push(k);
      for (const m of machines) if (input(m.field)?.dataset.read === "1") read.push(`customerPartNo:${m.code}`);
      e.formData.set("refsRead", JSON.stringify(read));
    };
    f.addEventListener("dcit:recognized", on); f.addEventListener("formdata", data);
    return () => { f.removeEventListener("dcit:recognized", on); f.removeEventListener("formdata", data); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [formId, machines.map((m) => m.code).join(",")]);

  if (!left.length) return null;
  const place = (i: number, code: string) => { const m = machines.find((x) => x.code === code); if (m && put(m, { ...left[i], confidence: left[i].confidence }, "hand", "")) setLeft((x) => x.filter((_, k) => k !== i)); };
  return (
    <div data-er-left className="min-w-0 space-y-3 overflow-hidden rounded-xl border border-[#E6A23C] bg-[#FFF8EC] p-4">
      <b className="text-sm text-[#8A5200]">{labels.left.replace("{n}", String(left.length))}</b>
      {left.map((l, i) => (
        <div key={`${l.customerPartNo}|${i}`} className="space-y-1.5 text-[13px]">
          <div><b className="font-mono">{l.customerPartNo}</b>{l.description || l.modelCode ? <span className="text-navy/70"> · {labels.says.replace("{text}", [l.description, l.modelCode, l.serialNumber].filter(Boolean).join(" · "))}</span> : null}</div>
          <div className="flex min-w-0 flex-col gap-2 sm:flex-row sm:items-center">
            <select aria-label={labels.pick} value="" onChange={(e) => place(i, e.target.value)} className="min-h-10 w-full min-w-0 max-w-full rounded-md border bg-white px-2.5 py-2 text-sm sm:flex-1">
              <option value="">{labels.pick}</option>{machines.map((m) => <option key={m.code} value={m.code}>{m.code} · {m.model || "—"} · S/N {m.serial}</option>)}
            </select>
            <button type="button" onClick={() => setLeft((x) => x.filter((_, k) => k !== i))} className="min-h-10 shrink-0 self-start whitespace-nowrap text-navy/70 underline">{labels.notThis}</button>
          </div>
        </div>
      ))}
    </div>
  );
}
