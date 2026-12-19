"use client";
import { Icon } from "@/components/Icon";
import { ASSIST_BUSY } from "@/components/SubmitGuard";
import { useEffect, useRef, useState } from "react";
import { MangoFace, type MangoState } from "@/components/MangoFace";
import { usePathname, useRouter } from "next/navigation";
import { useLocale, useTranslations } from "next-intl";
import { readForm, type FormInfo } from "@/lib/form-read";
import { useDictation } from "@/lib/dictation";
import { IntakeCard, type IntakeProposal } from "@/components/IntakeCard";

type Msg = { role: "user" | "assistant"; content: string; actions?: Action[]; proposals?: IntakeProposal[]; /** files sent along that no card speaks of */ unknown?: string[]; /** cards that follow from a step just done (设备进门: 建档 → ERTH → 去向) */ follow?: boolean };
type Action = { type: "navigate" | "fill_form" | "dashboard" | "confirm" | "done"; href?: string; fields?: Record<string, string>; id?: string; summary?: string; state?: "done" | "cancelled" | "failed"; note?: string };

/**
 * Floating assistant available on every page: type, dictate (Web Speech API), or attach a nameplate photo.
 * Answers come with record numbers; drafts can be written into the form on the current page with one tap.
 */
const MAX_FILES = 8; // per message: a company's papers come as several files (certificate, ภ.พ.20, bank book, cards)
export function AiAssistant({ scope, variant = "float", suggestions = [], seed, greeting, brief }: { scope: "staff" | "portal"; variant?: "float" | "page"; suggestions?: string[]; seed?: string; greeting?: string; /** 首页: what waits for this person, worked out by the dispatcher (server-rendered) */ brief?: React.ReactNode }) {
  const t = useTranslations("ai");
  const ti = useTranslations("intake");
  const locale = useLocale();
  const path = usePathname();
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [msgs, setMsgs] = useState<Msg[]>([]);
  const [input, setInput] = useState("");
  const [busy, setBusy] = useState(false);
  const [voiceHint, setVoiceHint] = useState(false);
  const [files, setFiles] = useState<File[]>([]);
  const shot = useRef(new WeakSet<File>()); // the files that came through the camera icon — counted on that icon
  const kept = useRef<{ name: string; url: string }[]>([]);
  const [formInfo, setFormInfo] = useState<FormInfo | null>(null);
  // opened on a page with a form, the assistant is that form's helper (朱总 2026-11-10); a new page starts afresh
  useEffect(() => { if (variant === "float" && scope === "staff") { setFormInfo(open ? readForm() : null); } }, [open, path, variant, scope]);
  useEffect(() => { if (variant === "float") { setMsgs([]); kept.current = []; } /* eslint-disable-next-line react-hooks/exhaustive-deps */ }, [path]); // files already handed over in this conversation
  const bottom = useRef<HTMLDivElement>(null);
  useEffect(() => { if (msgs.length) bottom.current?.scrollIntoView({ behavior: "smooth" }); }, [msgs, open]);
  // the home conversation survives opening a record and coming back (this tab only)
  useEffect(() => {
    if (variant !== "page" || seed) return;
    try { const saved = JSON.parse(sessionStorage.getItem("dcit-chat") ?? "null"); if (saved?.msgs?.length) { setMsgs(saved.msgs); kept.current = saved.files ?? []; } } catch { /* storage unavailable: start empty */ }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  useEffect(() => { if (variant !== "page") return; try { sessionStorage.setItem("dcit-chat", JSON.stringify({ msgs: msgs.slice(-40), files: kept.current })); } catch { /* ignore */ } }, [msgs, variant]);
  const seeded = useRef(false);
  useEffect(() => { if (seed && !seeded.current) { seeded.current = true; void send(seed); } /* a message-centre "ask" arrives as ?ask= */ // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [seed]);

  async function send(text: string) {
    if ((!text.trim() && !files.length) || busy) return;
    const sent = files;
    const shown = [text.trim(), ...sent.map((f) => `${f.name}`)].filter(Boolean).join("\n");
    const next = [...msgs, { role: "user" as const, content: shown }];
    voice.cancel(); // what was said is on its way: the box is empty from here, whatever the microphone still hears
    setMsgs(next); setInput(""); setFiles([]); setBusy(true);
    const onForm = variant === "float" && scope === "staff" && !!readForm(); // working on the form behind: the page says so
    if (onForm) window.dispatchEvent(new CustomEvent(ASSIST_BUSY, { detail: true }));
    try {
      const payload = { messages: next.map(({ role, content }) => ({ role, content })), path, attachments: kept.current, form: variant === "float" && scope === "staff" ? readForm() ?? undefined : undefined, fields: variant === "page" ? [] : Array.from(document.querySelectorAll<HTMLElement>("main form [name]")).map((el) => el.getAttribute("name")).filter((n, i, a): n is string => !!n && !n.startsWith("$") && a.indexOf(n) === i).slice(0, 80) };
      let r: Response;
      // 一个入口 (2026-11-30): papers handed over outside a form are first read for what they are and come back as
      // proposals to confirm; when there is nothing to propose the conversation takes the saved files as before
      let upload = sent;
      if (sent.length && scope === "staff" && !onForm) {
        const fd = new FormData(); fd.append("payload", JSON.stringify({ text: text.trim() })); for (const f of sent) fd.append("file", f);
        const ir = await fetch("/api/ai/intake", { method: "POST", body: fd }).catch(() => null);
        const ij = ir ? await ir.json().catch(() => null) : null;
        if (Array.isArray(ij?.files) && ij.files.length) { kept.current = [...kept.current.filter((k) => !ij.files.some((f: { url: string }) => f.url === k.url)), ...ij.files].slice(-8); payload.attachments = kept.current; upload = []; }
        if (ir?.ok && ij && !ij.fallback && Array.isArray(ij.proposals) && ij.proposals.length) {
          const ps = ij.proposals as IntakeProposal[];
          const lines = ps.map((p) => `${ti.has(`kind.${p.kind}`) ? ti(`kind.${p.kind}`) : p.kind}: ${p.summary}`);
          if (Array.isArray(ij.unknown) && ij.unknown.length) lines.push(ti("unknown", { list: ij.unknown.join("、") }));
          setMsgs([...next, { role: "assistant", content: lines.join("\n"), proposals: ps, unknown: Array.isArray(ij.unknown) ? (ij.unknown as string[]).slice(0, 12) : undefined }]);
          return;
        }
      }
      if (upload.length) { const fd = new FormData(); fd.append("payload", JSON.stringify(payload)); for (const f of upload) fd.append("file", f); r = await fetch("/api/ai/assist", { method: "POST", body: fd }); }
      else r = await fetch("/api/ai/assist", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(payload) });
      const j = await r.json();
      if (!r.ok) throw new Error(j.error ?? r.statusText);
      if (Array.isArray(j.files)) kept.current = j.files;
      const formFill = variant === "float" && payload.form ? (j.actions as Action[] | undefined)?.find((a) => a.type === "fill_form" && a.fields) : undefined;
      const done = formFill ? applyToForm(formFill.fields!) : null; // form mode: written at once, marked for confirmation
      setMsgs([...next, { role: "assistant", content: j.text + (done ? `\n\n${done.n ? t("formFilled", { n: done.n, list: done.labels.slice(0, 8).join("、") }) : t("formNothing")}` : ""), actions: (j.actions as Action[] | undefined)?.filter((a) => a !== formFill) }]);
      const go = (j.actions as Action[] | undefined)?.find((a) => a.type === "navigate");
      if (go?.href && variant !== "page") { router.push(go.href); } // on the home page the conversation stays; the answer carries a button instead
    } catch (e) {
      setMsgs([...next, { role: "assistant", content: `⚠ ${(e as Error).message}` }]);
    } finally { setBusy(false); if (onForm) window.dispatchEvent(new CustomEvent(ASSIST_BUSY, { detail: false })); }
  }

  /** The person presses confirm / cancel on a card the assistant prepared (tax invoice, payment). */
  async function decide(mi: number, ai: number, go: boolean) {
    const a = msgs[mi]?.actions?.[ai];
    if (!a?.id || a.state) return;
    const patch = (p: Partial<Action>) => setMsgs((m) => m.map((x, i) => (i === mi ? { ...x, actions: x.actions?.map((y, k) => (k === ai ? { ...y, ...p } : y)) } : x)));
    try {
      const r = await fetch("/api/ai/confirm", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ id: a.id, go }) });
      const j = await r.json();
      if (!r.ok) throw new Error(j.error ?? r.statusText);
      patch({ state: go ? "done" : "cancelled", note: go ? j.summary : undefined, href: j.href });
    } catch (e) { patch({ state: "failed", note: (e as Error).message }); }
  }

  /** The person presses a button on a proposal card: that one runs, the card's other parked actions are dropped. */
  async function decideProposal(mi: number, pi: number, bi: number, go: boolean, answers?: Record<string, string>) {
    const p = msgs[mi]?.proposals?.[pi];
    if (!p) return;
    const patch = (k: number, x: Partial<IntakeProposal["buttons"][number]>) => setMsgs((m) => m.map((msg, i) => (i === mi ? { ...msg, proposals: msg.proposals?.map((q, j) => (j === pi ? { ...q, buttons: q.buttons.map((b, n) => (n === k ? { ...b, ...x } : b)) } : q)) } : msg)));
    const call = async (id: string, yes: boolean) => { const r = await fetch("/api/ai/confirm", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ id, go: yes, answers: yes ? answers : undefined }) }); const j = await r.json(); if (!r.ok) throw new Error(j.error ?? r.statusText); return j as { summary?: string; href?: string; next?: IntakeProposal[] }; };
    const others = p.buttons.map((b, k) => ({ b, k })).filter(({ b, k }) => b.id && !b.state && k !== bi);
    if (go && bi >= 0) {
      const b = p.buttons[bi];
      if (!b?.id || b.state) return;
      patch(bi, { state: "busy" });
      try { const j = await call(b.id, true); patch(bi, { state: "done", note: j.summary, doneHref: j.href }); if (j.next?.length) setMsgs((m) => [...m, { role: "assistant", content: "", proposals: j.next, follow: true }]); }
      catch (e) { patch(bi, { state: "failed", note: (e as Error).message }); return; }
    }
    for (const { b, k } of others) { try { await call(b.id!, false); } catch { /* already decided */ } patch(k, { state: "cancelled" }); }
  }

  /** Write values into the page's form; each written field turns orange until the person touches it. */
  function applyToForm(fields: Record<string, string>): { n: number; labels: string[] } {
    const labels: string[] = [];
    for (const [k, v] of Object.entries(fields)) {
      const el = document.querySelector<HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement>(`main form [name="${CSS.escape(k)}"]`) ?? document.querySelector<HTMLInputElement>(`[name="${CSS.escape(k)}"]`);
      if (!el) continue;
      if (el instanceof HTMLSelectElement && !Array.from(el.options).some((o) => o.value === v)) continue;
      const row = el.closest("[data-row]") as HTMLElement | null;
      if (row) row.hidden = false;
      if (el instanceof HTMLInputElement && el.type === "checkbox") el.checked = /^(1|true|yes|y)$/i.test(v);
      else {
        const setter = Object.getOwnPropertyDescriptor(el instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : el instanceof HTMLSelectElement ? HTMLSelectElement.prototype : HTMLInputElement.prototype, "value")?.set;
        if (setter) setter.call(el, v); else el.value = v;
      }
      el.dispatchEvent(new Event("input", { bubbles: true })); el.dispatchEvent(new Event("change", { bubbles: true }));
      el.classList.add("ai-uncertain");
      el.addEventListener("input", () => el.classList.remove("ai-uncertain", "ai-filled"), { once: true });
      labels.push(el.closest("label")?.querySelector("span")?.textContent?.replace(/\*/g, "").trim() || k);
    }
    return { n: labels.length, labels: [...new Set(labels)] };
  }
  function fillForm(fields: Record<string, string>) {
    const { n } = applyToForm(fields);
    setMsgs((m) => [...m, { role: "assistant", content: t("filled", { n }) }]);
  }

  const inputRef = useRef<HTMLTextAreaElement>(null);
  const voice = useDictation(locale, {
    base: () => input.trim(),
    onText: (text) => setInput(text),
    onError: (code) => { setMsgs((m) => [...m, { role: "assistant", content: t(code === "denied" ? "voiceDenied" : "voiceFailed") }]); inputRef.current?.focus(); },
  });
  const listening = voice.state === "listening";
  // 芒果的脸: what it is doing right now
  const lastMsg = msgs[msgs.length - 1] as { state?: string; error?: unknown } | undefined;
  const face: MangoState = listening ? "listening" : busy ? "thinking" : lastMsg?.state === "error" || lastMsg?.error ? "error" : "idle";
  function toggleVoice() {
    if (voice.mode === "keyboard") { inputRef.current?.focus(); setVoiceHint(true); return; } // no speech in this browser: the keyboard's microphone
    voice.toggle();
  }

  async function attachPhoto(file: File) {
    setBusy(true);
    try {
      const fd = new FormData(); fd.append("photo", file);
      const r = await fetch("/api/ai/nameplate", { method: "POST", body: fd });
      const j = await r.json();
      if (!r.ok) throw new Error(j.error);
      const fields: Record<string, string> = {};
      if (j.serialNumber) fields.serialNumber = j.serialNumber;
      if (j.matchedModelId) fields.modelId = j.matchedModelId;
      setMsgs((m) => [...m, { role: "user", content: `${file.name}` }, { role: "assistant", content: `${j.brand ?? "?"} ${j.series ?? ""} ${j.model ?? "?"} · S/N ${j.serialNumber ?? "?"} · ${Math.round((j.confidence ?? 0) * 100)}%${j.notes ? `\n${j.notes}` : ""}`, actions: Object.keys(fields).length ? [{ type: "fill_form", fields }] : [] }]);
    } catch (e) { setMsgs((m) => [...m, { role: "assistant", content: `⚠ ${(e as Error).message}` }]); } finally { setBusy(false); }
  }

  const bubble = (m: Msg, i: number) => (
    <div key={i} className={m.role === "user" ? "ml-auto max-w-[85%] rounded-2xl bg-blue/10 px-3 py-2" : m.proposals?.length ? "w-full rounded-2xl bg-[#F4F7FB] py-2 md:px-3" : "mr-auto max-w-[95%] rounded-2xl bg-[#F4F7FB] px-3 py-2"}>
      {m.role === "user" ? <div className="whitespace-pre-wrap">{m.content}</div> : m.proposals?.length ? <div className="text-navy/70">{m.follow ? ti("followLead") : ti("lead", { n: Math.max(m.proposals.length, m.proposals.reduce((k, p) => k + p.files.length, 0)) + (m.unknown?.length ?? 0) })}</div> : <Md text={m.content} />}
      {m.proposals?.map((p, k) => <IntakeCard key={k} p={p} onDecide={(b, go, answers) => void decideProposal(i, k, b, go, answers)} />)}
      {m.proposals?.length && m.unknown?.length ? <div className="mt-2 text-[13px] text-[#8A5A12]">{ti("unused", { n: m.unknown.length, list: m.unknown.join("、") })}</div> : null}
      {m.actions?.map((a, j) =>
        a.type === "fill_form" && a.fields ? <button key={j} onClick={() => fillForm(a.fields!)} className="mt-2 rounded bg-navy px-2 py-1 text-xs text-white">{t("fillForm")}</button>
        : a.type === "navigate" ? <a key={j} href={a.href} className="mt-2 flex items-center gap-2 rounded-lg border border-blue/40 bg-white px-3 py-2 text-[13px] font-semibold text-blue hover:bg-blue hover:text-white"><span className="flex-1">{t("openPage")}</span><span>→</span></a>
        : a.type === "done" ? <a key={j} href={a.href ?? "#"} className="mt-2 flex items-center gap-2 rounded-lg border border-[#BFE3CB] bg-white px-3 py-2 text-[13px] text-navy hover:border-blue"><span className="font-bold text-[#1F8A4C]">✓</span><span className="flex-1">{a.summary}</span>{a.href && <span className="text-blue">→</span>}</a>
        : a.type === "confirm" ? (
          <div key={j} className="mt-2 rounded-lg border border-[#F2C36B] bg-[#FFF9EC] px-3 py-2 text-[13px] text-navy">
            <div className="font-semibold">{a.summary}</div>
            {!a.state && <div className="mt-2 flex gap-2"><button type="button" onClick={() => void decide(i, j, true)} className="rounded-lg bg-navy px-3 py-1.5 text-xs font-bold text-white">{t("confirm")}</button><button type="button" onClick={() => void decide(i, j, false)} className="rounded-lg border border-navy/40 bg-white px-3 py-1.5 text-xs font-semibold">{t("cancel")}</button></div>}
            {a.state === "done" && <a href={a.href ?? "#"} className="mt-1 block text-[#1F8A4C]">✓ {a.note}</a>}
            {a.state === "cancelled" && <div className="mt-1 text-navy/60">{t("cancelled")}</div>}
            {a.state === "failed" && <div className="mt-1 text-alert-ink">⚠ {a.note}</div>}
          </div>
        ) : null)}
    </div>
  );
  /** how many files wait behind this icon (朱总 2026-11-27: "上传完附件/图片后，在对应的图标边上加上一个数字") */
  const badge = (n: number) => n > 0 && <span className="absolute -right-1 -top-1 flex h-5 min-w-5 items-center justify-center rounded-full bg-blue px-1 text-[11px] font-bold leading-none text-white" aria-label={String(n)}>{n}</span>;
  const tools = (
    <>
      <button type="button" onClick={toggleVoice} title={t("voice")} className={`h-10 w-10 shrink-0 rounded-full ${listening ? "bg-alert/100 text-white" : "bg-blue/8"}`}><Icon name="mic" /></button>
      {scope === "staff" && <label className="relative flex h-10 w-10 shrink-0 cursor-pointer items-center justify-center rounded-full bg-blue/8" title={t("attach")}><Icon name="clip" />{badge(files.filter((f) => !shot.current.has(f)).length)}<input type="file" multiple accept="application/pdf,image/*,.txt,.csv,.eml" className="hidden" onChange={(e) => { const picked = Array.from(e.target.files ?? []); e.target.value = ""; setFiles((f) => [...f, ...picked].slice(0, MAX_FILES)); }} /></label>}
      {scope === "staff" && <label className="relative flex h-10 w-10 shrink-0 cursor-pointer items-center justify-center rounded-full bg-blue/8" title={t("photo")}><Icon name="camera" />{badge(files.filter((f) => shot.current.has(f)).length)}<input type="file" accept="image/*" capture="environment" className="hidden" onChange={(e) => { const f = e.target.files?.[0]; e.target.value = ""; if (!f) return; if (variant === "page") { shot.current.add(f); setFiles((x) => [...x, f].slice(0, MAX_FILES)); } else void attachPhoto(f); }} /></label>}
    </>
  );
  const chips = files.length > 0 && <div className="flex w-full flex-wrap gap-1.5 pb-1">{files.map((f, k) => <span key={k} className="flex items-center gap-1 rounded-full bg-blue/10 px-2.5 py-1 text-xs text-navy"><Icon name="clip" /> {f.name}<button type="button" onClick={() => setFiles((x) => x.filter((_, n) => n !== k))} className="text-navy/60">✕</button></span>)}</div>;
  const onKey = (e: React.KeyboardEvent<HTMLTextAreaElement>) => { if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) { e.preventDefault(); void send(input); } };
  const drop = { onDragOver: (e: React.DragEvent) => e.preventDefault(), onDrop: (e: React.DragEvent) => { if (scope !== "staff" || !e.dataTransfer.files.length) return; e.preventDefault(); const dropped = Array.from(e.dataTransfer.files); setFiles((f) => [...f, ...dropped].slice(0, MAX_FILES)); } };
  /** big = the home page: the text on top across the full width, the tools in one row under it (as in the Claude app) */
  const composer = (big: boolean) => big ? (
    <form onSubmit={(e) => { e.preventDefault(); void send(input); }} {...drop} className="rounded-3xl border border-navy/20 bg-white px-3 pb-2.5 pt-3 shadow-sm focus-within:border-blue">
      {chips}
      <textarea ref={inputRef} value={input} onChange={(e) => setInput(e.target.value)} onKeyDown={onKey} rows={2} placeholder={t(voiceHint ? "voiceKeyboard" : voice.state === "transcribing" ? "voiceTranscribing" : "placeholder")} className="block max-h-48 w-full resize-none border-0 px-2 text-[16px] leading-relaxed outline-none placeholder:not-italic placeholder:text-navy/40" />
      <div className="mt-1 flex items-center gap-2">{tools}<button disabled={busy} aria-label="send" className="ml-auto h-10 w-10 shrink-0 rounded-full bg-blue text-lg font-bold text-white disabled:opacity-50">↑</button></div>
    </form>
  ) : (
    <form onSubmit={(e) => { e.preventDefault(); void send(input); }} {...drop} className="border-t p-2">
      {chips}
      {/* the text across the full width so the hint is read whole; the tools in one row under it */}
      <textarea ref={inputRef} value={input} onChange={(e) => setInput(e.target.value)} onKeyDown={onKey} rows={2} placeholder={t(voiceHint ? "voiceKeyboard" : voice.state === "transcribing" ? "voiceTranscribing" : "placeholder")} className="block max-h-32 w-full resize-none rounded-lg border px-3 py-2 text-sm placeholder:not-italic" />
      <div className="mt-1.5 flex items-center gap-1.5">{tools}<button disabled={busy} aria-label="send" className="ml-auto h-10 shrink-0 rounded-full bg-blue px-4 font-bold text-white disabled:opacity-50">↑</button></div>
    </form>
  );

  if (variant === "page") {
    const empty = msgs.length === 0;
    // 朱总 2026-11-10: nothing may jump when the first message is sent. The box is fixed to the bottom edge from the
    // first screen on (phone and desk); only what is above it changes — greeting and suggestions, then the messages.
    return (
      <div className="mx-auto flex w-full max-w-3xl flex-col pb-44">
        {empty ? (
          <div className="flex min-h-[calc(100dvh-20rem)] flex-col justify-center">
            {/* 芒果 (朱总 2026-11-30): the assistant has a name and a face — the company's dog */}
            {scope === "staff" && <MangoFace state={face} size={96} className="mx-auto mb-3 !block border-2 border-white shadow" />}
            {greeting && <h1 className="mb-5 text-center text-[22px] font-bold leading-snug text-navy md:mb-6 md:text-[28px]">{greeting}</h1>}
            {brief}
            {suggestions.length > 0 && <div className="flex flex-wrap justify-center gap-2">{suggestions.map((sg) => <button key={sg} type="button" onClick={() => void send(sg)} className="rounded-full border border-navy/20 bg-white px-3.5 py-1.5 text-[13px] text-navy hover:border-blue hover:text-blue">{sg}</button>)}</div>}
          </div>
        ) : (
          <div className="flex flex-col gap-3 text-[14.5px]">
            {msgs.map(bubble)}{busy && <div className="mr-auto rounded-2xl bg-[#F4F7FB] px-3 py-2 text-navy/70">{t("working")}</div>}<div ref={bottom} />
            <button type="button" onClick={() => { setMsgs([]); kept.current = []; }} className="mx-auto mt-2 text-xs text-navy/50 hover:text-blue">{t("newChat")}</button>
          </div>
        )}
        <div className="fixed inset-x-0 bottom-0 z-20 bg-gradient-to-t from-[#F4F7FB] from-75% px-4 pt-4 md:left-56 md:px-6" style={{ paddingBottom: "max(12px, env(safe-area-inset-bottom, 0px))" }}>
          <div className="mx-auto max-w-3xl">{composer(true)}</div>
        </div>
      </div>
    );
  }
  if (path === "/home") return null; // the home page is the conversation itself
  return (
    <>
      <button onClick={() => setOpen((o) => !o)} aria-label={scope === "staff" ? "Mango" : "AI"} className="ai-fab fixed bottom-3 right-3 z-40 h-10 w-10 opacity-90 md:bottom-4 md:right-4 md:h-14 md:w-14 md:opacity-100">
        {/* the "i" of DCiT: white stem, blue square dot — the dot is the live part */}
        {scope === "staff" ? <MangoFace state={face} className="relative !block h-full w-full border-2 border-white shadow" />
          : <svg viewBox="0 0 48 48" aria-hidden className="relative h-full w-full"><rect x="20.5" y="20" width="7" height="16" fill="#fff" /><rect x="20.5" y="10.5" width="7" height="7" className="ai-fab-dot" /></svg>}
      </button>
      {open && (
        <div className="fixed inset-x-0 bottom-0 z-40 flex h-[70vh] flex-col rounded-t-2xl border bg-white shadow-2xl md:inset-x-auto md:bottom-20 md:right-4 md:h-[32rem] md:w-96 md:rounded-2xl">
          <div className="flex items-center justify-between border-b px-4 py-2"><b className="flex min-w-0 items-center gap-2 truncate text-navy">{scope === "staff" && <MangoFace state={face} size={32} />}<span className="min-w-0 truncate">{formInfo ? t("formTitle", { name: formInfo.title }) : scope === "staff" ? t("titleStaff") : t("title")}</span></b><button onClick={() => setOpen(false)} className="text-navy/70">✕</button></div>
          <div className="flex flex-1 flex-col gap-3 overflow-y-auto p-3 text-sm">
            {msgs.length === 0 && !formInfo && <p className="text-navy/70">{scope === "portal" ? t("hintPortal") : t("hintStaff")}</p>}
            {msgs.length === 0 && formInfo && <>
              <p className="text-navy/80">{t("formHint")}</p>
              <div className="flex flex-wrap gap-2">{(["formAskFill", "formAskCheck", "formAskThai"] as const).map((k) => <button key={k} type="button" onClick={() => (k === "formAskFill" ? toggleVoice() : void send(t(k)))} className="rounded-full border border-blue/40 bg-white px-3 py-1.5 text-[13px] font-semibold text-blue hover:bg-blue hover:text-white">{k === "formAskFill" ? <><Icon name="mic" /> {t(k)}</> : t(k)}</button>)}</div>
            </>}
            {msgs.map(bubble)}
            {busy && <div className="mr-auto rounded-2xl bg-[#F4F7FB] px-3 py-2 text-navy/70">…</div>}
            <div ref={bottom} />
          </div>
          {composer(false)}
        </div>
      )}
    </>
  );
}

/** Light Markdown for answers: tables, bullets, bold, and record numbers (QTTH…, ATH…) as links to the search. */
function Md({ text }: { text: string }) {
  const inline = (s: string, k: number) => s.split(/(\*\*[^*]+\*\*|\b[A-Z]{1,2}(?:TH|VN|ID|CN)\d{6,}\b)/g).map((p, i) =>
    /^\*\*.+\*\*$/.test(p) ? <b key={`${k}-${i}`}>{p.slice(2, -2)}</b> : /^[A-Z]{1,2}(?:TH|VN|ID|CN)\d{6,}$/.test(p) ? <a key={`${k}-${i}`} href={`/search?q=${p}`} className="font-mono text-blue hover:underline">{p}</a> : p);
  const blocks: React.ReactNode[] = [];
  const lines = text.split("\n");
  for (let i = 0; i < lines.length; i++) {
    const l = lines[i];
    if (/^\s*\|.*\|\s*$/.test(l)) {
      const rows: string[][] = [];
      while (i < lines.length && /^\s*\|.*\|\s*$/.test(lines[i])) { if (!/^\s*\|[\s:|-]+\|\s*$/.test(lines[i])) rows.push(lines[i].trim().slice(1, -1).split("|").map((c) => c.trim())); i++; }
      i--;
      blocks.push(<div key={i} className="my-1 overflow-x-auto"><table className="w-full border-collapse text-[13px]"><thead><tr>{rows[0]?.map((c, j) => <th key={j} className="border-b border-navy/20 px-2 py-1 text-left font-semibold">{inline(c, j)}</th>)}</tr></thead><tbody>{rows.slice(1).map((r, a) => <tr key={a}>{r.map((c, j) => <td key={j} className="border-b border-hair px-2 py-1 align-top">{inline(c, j)}</td>)}</tr>)}</tbody></table></div>);
    } else if (/^\s*[-*•]\s+/.test(l)) blocks.push(<div key={i} className="flex gap-2 pl-1"><span className="text-navy/50">•</span><span>{inline(l.replace(/^\s*[-*•]\s+/, ""), i)}</span></div>);
    else if (/^#{1,4}\s+/.test(l)) blocks.push(<div key={i} className="mt-1 font-bold text-navy">{inline(l.replace(/^#{1,4}\s+/, ""), i)}</div>);
    else if (!l.trim()) blocks.push(<div key={i} className="h-2" />);
    else blocks.push(<div key={i}>{inline(l, i)}</div>);
  }
  return <div className="space-y-0.5 leading-relaxed">{blocks}</div>;
}

