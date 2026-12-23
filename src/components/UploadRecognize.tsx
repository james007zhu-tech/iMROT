"use client";
/**
 * Rule ④: every form starts with this box. Choose / photograph / drop / Ctrl+V a file or text;
 * it is stored, read, and the recognised values are written into the form (marked light blue until edited).
 * The stored files travel with the form in a hidden `attachments` input (JSON), so the original is kept with the record.
 */
import { Icon } from "@/components/Icon";
import { useEffect, useRef, useState } from "react";
import { mayFillField } from "@/lib/fill";
import { useLocale, useTranslations } from "next-intl";
import type { RecognizeKind } from "@/lib/recognize";
import { describeForm } from "@/lib/form-read";
import { useDictation } from "@/lib/dictation";

type Att = { name: string; url: string; kind: string };

/**
 * `lineFields` maps a recognised line column to the input-name prefix of the form's row inputs, e.g.
 * { description: "d", qty: "q", unitPrice: "p" } fills d0/q0/p0, d1/q1/p1 … from the document's line items.
 */
export function UploadRecognize({ kind, formId, title, hint, initial = [], lineFields, context, dictate = true }: { kind: RecognizeKind; formId: string; title: string; hint: string; initial?: Att[]; lineFields?: Record<string, string>; context?: string; dictate?: boolean }) {
  const t = useTranslations("ui");
  const [busy, setBusy] = useState(false);
  const [atts, setAtts] = useState<Att[]>(initial);
  const [msg, setMsg] = useState<{ tone: "ok" | "warn"; text: string } | null>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  const camRef = useRef<HTMLInputElement>(null);
  const boxRef = useRef<HTMLDivElement>(null);
  const locale = useLocale();
  const [heard, setHeard] = useState("");
  const noteRef = useRef<HTMLTextAreaElement>(null);
  const [noteOpen, setNoteOpen] = useState(false);
  /** 口述: recorded and transcribed, or the browser's recognition, or the keyboard's microphone — see src/lib/dictation.ts */
  const voice = useDictation(locale, {
    base: () => heard.trim(),
    onText: (text) => setHeard(text),
    onError: (code) => { setNoteOpen(true); setMsg({ tone: "warn", text: t(code === "denied" ? "dictateDenied" : "dictateFailed") }); setTimeout(() => noteRef.current?.focus(), 50); },
  });
  const listening = voice.state === "listening";
  function toggleDictation() {
    setMsg(null); setNoteOpen(true);
    if (voice.mode === "keyboard") { setTimeout(() => noteRef.current?.focus(), 50); return; } // the keyboard's microphone does the listening
    voice.toggle();
  }

  async function send(files: File[], text?: string) {
    if (!files.length && !text?.trim()) return;
    setBusy(true); setMsg(null);
    try {
      const fd = new FormData();
      fd.set("kind", kind);
      if (text) fd.set("text", text);
      if (context) fd.set("context", context);
      const live = document.getElementById(formId);
      if (live instanceof HTMLFormElement) fd.set("form", JSON.stringify(describeForm(live))); // the form itself: any field can be filled by name
      // 先存后读: the files are saved and on the form within a second; reading them follows and may fail without losing them
      let savedNow: Att[] = [];
      if (files.length) {
        const up = new FormData(); up.set("kind", kind); up.set("saveOnly", "1"); files.forEach((f) => up.append("file", f));
        const r0 = await fetch("/api/ai/recognize", { method: "POST", body: up });
        const j0 = await r0.json();
        if (!r0.ok) throw new Error(j0.error ?? r0.statusText);
        savedNow = j0.attachments as Att[];
        setAtts((a) => [...a, ...savedNow]);
        fd.set("saved", JSON.stringify(savedNow));
      }
      const r = await fetch("/api/ai/recognize", { method: "POST", body: fd });
      const j = await r.json().catch(() => ({ error: r.statusText }));
      if (!r.ok) { if (savedNow.length) { setMsg({ tone: "warn", text: t("savedNotRead") }); return; } throw new Error(j.error ?? r.statusText); }
      if (j.notes === "read-failed") { setMsg({ tone: "warn", text: t("savedNotRead") }); return; }
      if (j.rejected) { if (savedNow.length) setAtts((a) => a.filter((x) => !savedNow.some((y) => y.url === x.url))); setMsg({ tone: "warn", text: t(kind === "customer" ? "rejectedDoc" : "rejectedDocGeneric", { kind: j.docKind || "?" }) }); return; }
      { const got = j.attachments as Att[]; setAtts((a) => [...a.filter((x) => !got.some((y) => y.url === x.url)), ...got]); } // the same files, now under the kind the reading found
      const uncertain = new Set<string>((j.uncertain as string[] | undefined) ?? []);
      let n = fill(formId, j.fields as Record<string, string>, uncertain);
      // dictated rows arrive as row fields (d0, q0 …); a document's printed items arrive as lines — never both into the same rows
      const rowsWritten = lineFields ? Object.keys(j.fields as object).some((k) => Object.values(lineFields).some((p) => new RegExp(`^${p}\\d+$`).test(k))) : false;
      if (lineFields && Array.isArray(j.lines) && !rowsWritten) n += fillLines(formId, j.lines as Record<string, string>[], lineFields);
      numberPhotos(formId, [...atts, ...(j.attachments as Att[])]);
      // a page with rows of its own (the ERTH's machines) places the read lines itself
      document.getElementById(formId)?.dispatchEvent(new CustomEvent("dcit:recognized", { detail: { fields: j.fields, lines: j.lines ?? [], uncertain: [...uncertain], docKind: j.docKind, files: (j.attachments as Att[]).map((a) => a.name) } }));
      const checks = uncertain.size;
      const looked = Array.isArray(j.lookedUp) ? (j.lookedUp as string[]).length : 0; // company data found on the web, not on the paper
      const base = (n > 0 ? (checks ? t("filledNCheck", { n, c: checks }) : t("filledN", { n })) : t("nothingFound")) + (looked ? ` ${t("lookedUpN", { n: looked })}` : "");
      setMsg(j.notes === "no-model" ? { tone: "warn", text: `${n > 0 ? `${base} — ` : ""}${t("noModel")}` } : n > 0 ? { tone: checks ? "warn" : "ok", text: base } : { tone: "warn", text: base });
    } catch (e) {
      setMsg({ tone: "warn", text: (e as Error).message });
    } finally { setBusy(false); }
  }

  // until the page has finished loading the buttons do nothing — they say so instead of swallowing a file (朱总 2026-12-02)
  const [ready, setReady] = useState(false);
  useEffect(() => {
    setReady(true);
    // what a person types is theirs: recognition never replaces it (its own writes are not trusted events)
    const form = document.getElementById(formId);
    const mark = (e: Event) => { if (e.isTrusted && e.target instanceof HTMLElement) e.target.dataset.touched = "1"; };
    form?.addEventListener("input", mark, true); form?.addEventListener("change", mark, true);
    return () => { form?.removeEventListener("input", mark, true); form?.removeEventListener("change", mark, true); };
  }, [formId]);
  // Ctrl+V anywhere on the page while no field has focus, or inside the box.
  useEffect(() => {
    function onPaste(e: ClipboardEvent) {
      const target = e.target as HTMLElement | null;
      const typing = target && (target.tagName === "INPUT" || target.tagName === "TEXTAREA") && !boxRef.current?.contains(target);
      if (typing) return;
      const files = Array.from(e.clipboardData?.files ?? []);
      const text = e.clipboardData?.getData("text") ?? "";
      if (!files.length && !text) return;
      e.preventDefault();
      void send(files, text);
    }
    document.addEventListener("paste", onPaste);
    return () => document.removeEventListener("paste", onPaste);
  });

  return (
    <div ref={boxRef} onDragOver={(e) => e.preventDefault()} onDrop={(e) => { e.preventDefault(); void send(Array.from(e.dataTransfer.files)); }}
      className="rounded-xl border-2 border-dashed border-blue bg-blue/6 p-4 xl:px-3.5 xl:py-2" data-upload-box>
      <div className="flex flex-col gap-3 md:flex-row md:items-center">
        <div className="hidden h-14 w-14 shrink-0 items-center justify-center rounded-lg bg-blue/15 md:flex xl:h-10 xl:w-10">
          <svg width="28" height="28" viewBox="0 0 24 24" fill="none" stroke="#2374D5" strokeWidth="2" aria-hidden="true"><path d="M12 16V4m0 0l-4 4m4-4l4 4" /><path d="M4 16v3a1 1 0 001 1h14a1 1 0 001-1v-3" /></svg>
        </div>
        <div className="flex-1">
          <b className="text-[15px]">{title}</b>
          <p className="text-[13px] text-navy/75">{hint}</p>
        </div>
        <div className="flex flex-wrap gap-2">
          {dictate && <button type="button" disabled={busy || !ready} onClick={toggleDictation} className={`min-h-10 rounded-lg px-3 text-sm font-bold ${listening ? "bg-alert text-white" : "bg-blue text-white"}`}>{listening ? `■ ${t("dictateStop")}` : <><Icon name="mic" /> {t("dictate")}</>}</button>}
          <button type="button" disabled={busy || !ready} onClick={() => fileRef.current?.click()} className="min-h-10 rounded-lg border border-navy/45 bg-white px-3 text-sm font-semibold">{t("chooseFile")}</button>
          <button type="button" disabled={busy || !ready} onClick={() => camRef.current?.click()} className="min-h-10 rounded-lg border border-navy/45 bg-white px-3 text-sm font-semibold">{t("takePhoto")}</button>
          <button type="button" disabled={busy || !ready} onClick={async () => { try { const items = await navigator.clipboard.read(); const files: File[] = []; let text = ""; for (const it of items) { for (const type of it.types) { const b = await it.getType(type); if (type.startsWith("text/")) text += await b.text(); else files.push(new File([b], `paste.${type.split("/")[1]}`, { type })); } } void send(files, text); } catch { setMsg({ tone: "warn", text: t("pasteHint") }); } }} className="min-h-10 rounded-lg border border-navy/45 bg-white px-3 text-sm font-semibold">{t("paste")}</button>
        </div>
      </div>
      {dictate && (noteOpen || listening || heard) && (
        <div className="mt-3 space-y-2">
          <textarea ref={noteRef} value={heard} onChange={(e) => setHeard(e.target.value)} rows={3} placeholder={t(voice.mode === "keyboard" ? "dictateKeyboardPh" : "dictatePh")} className="w-full rounded-lg border border-navy/30 bg-white px-3 py-2 text-[16px]" />
          {voice.state === "transcribing" && <p className="text-xs text-blue">{t("dictateTranscribing")}</p>}
          {voice.mode === "keyboard" && !heard.trim() && <p className="text-xs text-navy/70">{t("dictateKeyboardHint")}</p>}
          {!listening && voice.state !== "transcribing" && heard.trim() && <div className="flex gap-2"><button type="button" disabled={busy || !ready} onClick={() => { const x = heard; setHeard(""); setNoteOpen(false); void send([], x); }} className="min-h-10 rounded-lg bg-navy px-4 text-sm font-bold text-white">{t("dictateUse")}</button><button type="button" onClick={() => setHeard("")} className="min-h-10 rounded-lg border border-navy/45 bg-white px-3 text-sm">{t("dictateClear")}</button></div>}
        </div>
      )}
      <input ref={fileRef} type="file" multiple hidden accept="image/*,application/pdf,.txt,.csv,.eml" onChange={(e) => { void send(Array.from(e.target.files ?? [])); e.target.value = ""; }} />
      <input ref={camRef} type="file" hidden accept="image/*" capture="environment" onChange={(e) => { void send(Array.from(e.target.files ?? [])); e.target.value = ""; }} />
      {(busy || msg || atts.length > 0) && (
        <div className="mt-3 flex flex-wrap items-center gap-2 text-xs">
          {busy && <span className="text-blue">{t("reading")}</span>}
          {atts.map((a) => <a key={a.url} href={a.url} target="_blank" className="rounded-full border border-navy/35 bg-white px-2.5 py-0.5 font-semibold"><Icon name="doc" /> {a.name}</a>)}
          {msg && <span className={msg.tone === "ok" ? "text-blue" : "rounded border border-alert bg-alert/10 px-2 py-0.5 text-alert-ink"}>{msg.tone === "warn" ? "⚠ " : "✓ "}{msg.text}</span>}
        </div>
      )}
      <AttachmentsField formId={formId} atts={atts} onRestore={setAtts} />
      {context && <div data-ai-context hidden>{context}</div>}{/* the same briefing serves the assistant button on this page */}
    </div>
  );
}

/** The box sits above the <form>, so the hidden input is attached with the HTML `form` attribute. */
function AttachmentsField({ formId, atts, onRestore }: { formId: string; atts: Att[]; onRestore: (a: Att[]) => void }) {
  // 朱总 2026-12-03 "原始的文件在系统里面没地方存储": a form that is put back from a draft (or comes back after a refused save)
  // brings its files back in this field — the draft keeper writes it and fires `input`. The box takes them up again;
  // without this the first re-render wrote "[]" over them and the record was saved without its papers.
  const ref = useRef<HTMLInputElement>(null);
  useEffect(() => {
    const el = ref.current; if (!el) return;
    const on = () => { try { const v = JSON.parse(el.value || "[]") as Att[]; if (Array.isArray(v) && v.every((x) => x && typeof x.url === "string" && x.url.startsWith("/api/uploads/"))) onRestore(v); } catch { /* not ours */ } };
    el.addEventListener("input", on); return () => el.removeEventListener("input", on);
  }, [onRestore]);
  return <input ref={ref} type="hidden" name="attachments" form={formId} value={JSON.stringify(atts)} readOnly />;
}

function setValue(el: HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement, value: string, uncertain: boolean): boolean {
  if (el instanceof HTMLSelectElement && !Array.from(el.options).some((o) => o.value === value)) return false;
  if (el instanceof HTMLInputElement && el.type === "checkbox") { el.checked = /^(1|true|yes|y)$/i.test(value); }
  else if (el instanceof HTMLInputElement && el.type === "datetime-local" && /^\d{4}-\d{2}-\d{2}$/.test(value)) el.value = `${value}T09:00`; // the paper gives a date, the field wants a time too
  else el.value = value;
  el.dispatchEvent(new Event("input", { bubbles: true }));
  el.dispatchEvent(new Event("change", { bubbles: true }));
  // light blue = filled by recognition; orange = filled but the person must check it (low confidence or code not found in the document)
  el.classList.add(uncertain ? "ai-uncertain" : "ai-filled");
  el.addEventListener("input", () => el.classList.remove("ai-filled", "ai-uncertain"), { once: true });
  return true;
}

/** Photos kept with the record are P1, P2 … in the order taken; the form's reference field is filled when still empty. */
function numberPhotos(formId: string, atts: Att[]) {
  const el = (document.getElementById(formId) as HTMLFormElement | null)?.elements.namedItem("attachmentRefs") as HTMLInputElement | null;
  const n = atts.filter((a) => /\.(jpe?g|png|webp|heic|gif)$/i.test(a.name)).length;
  if (el && n && (!el.value.trim() || /^P1(–P\d+)?$/.test(el.value.trim()))) setValue(el, n === 1 ? "P1" : `P1–P${n}`, false);
}

/**
 * 只填空栏 (朱总 2026-12-02): recognition takes seconds, and the person keeps typing meanwhile. What a person typed, and
 * what the record already held, is never replaced — recognition fills an empty field, replaces what recognition itself
 * put there earlier, and sets a pick-list or tick box the person has not touched. Nothing is ever emptied by it.
 */
const mayFill = (el: HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement, value: string) =>
  mayFillField({ value: el.value, touched: el.dataset.touched === "1", ai: el.classList.contains("ai-filled") || el.classList.contains("ai-uncertain"), pick: el instanceof HTMLSelectElement || (el instanceof HTMLInputElement && el.type === "checkbox") }, value);

function fill(formId: string, fields: Record<string, string>, uncertain = new Set<string>()): number {
  const form = document.getElementById(formId) as HTMLFormElement | null;
  if (!form) return 0;
  let n = 0;
  for (const [name, value] of Object.entries(fields)) {
    const el = form.elements.namedItem(name) as HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement | null;
    if (!el || !("value" in el)) continue;
    if (mayFill(el, value) && setValue(el, value, uncertain.has(name))) n++;
  }
  return n;
}

/** Row inputs are named <prefix><index>; rows hidden by RevealRows are revealed by dispatching input on them. */
function fillLines(formId: string, lines: Record<string, string>[], map: Record<string, string>): number {
  const form = document.getElementById(formId) as HTMLFormElement | null;
  if (!form) return 0;
  let n = 0;
  lines.forEach((line, i) => {
    for (const [col, prefix] of Object.entries(map)) {
      const value = line[col];
      if (value == null) continue;
      const el = form.elements.namedItem(`${prefix}${i}`) as HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement | null;
      if (!el || !("value" in el)) continue;
      const row = el.closest("[data-row]") as HTMLElement | null;
      if (row) row.hidden = false;
      if (mayFill(el, value) && setValue(el, value, col === "hsCode")) n++; // an HS code may be the model's own classification: always for a person to check
    }
  });
  return n;
}
