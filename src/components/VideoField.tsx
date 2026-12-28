"use client";
/**
 * 最终测试视频：直接上传 (朱总 2026-12-23 "请你把这个视频上传的链接搞好，而不是录入一个链接。直接可以上传"). The repair report's
 * final-test video is chosen (or filmed) right here and goes up by itself with a progress bar — the same store and
 * limits as every other file of a form (mp4 / mov / m4v, 100 MB; MediaBox, rule 52) — and is kept among the report's
 * attachments, where the work gate has always counted a video file as the final-test video. A link may still be given
 * instead (a video too long to upload), in the field beside it; it is no longer the only way and no longer required.
 *
 * 预览确认 (朱总 2026-12-28 "工程师需要在上传视频后点击一下，预览，确认是对的视频", rule 125): a video that has just gone up is
 * NOT part of the report yet. It waits (`<name>Pending`, kept by the draft keeper, never read by the server) until the
 * engineer opens it in the large player and says it is the right one; only then is it posted with the form. A wrong
 * one is taken away in the same place. Every video on the report can be opened in that player again.
 */
import { useEffect, useRef, useState } from "react";
import type { Att } from "@/lib/media";

const VIDEO = /\.(mp4|mov|m4v)$/i;

export function VideoField({ name, kept = [], prefix = "rp", labels }: { name: string; kept?: Att[]; prefix?: string; labels: { pick: string; film: string; more: string; uploading: string; tooLarge: string; badType: string; failed: string; remove: string; have: string; preview: string; previewConfirm: string; confirm: string; wrong: string; pendingHint: string; checked: string; cantPlay: string; close: string } }) {
  const [added, setAdded] = useState<Att[]>([]);
  const [pending, setPending] = useState<Att[]>([]);
  const [view, setView] = useState<Att | null>(null);
  const [broken, setBroken] = useState(false);
  const [busy, setBusy] = useState<{ name: string; pct: number } | null>(null);
  const [err, setErr] = useState("");
  const hidden = useRef<HTMLInputElement>(null), wait = useRef<HTMLInputElement>(null), pick = useRef<HTMLInputElement>(null), cam = useRef<HTMLInputElement>(null);
  // a draft that is put back brings its videos with it — the confirmed ones and the ones still waiting (the same contract as MediaBox)
  useEffect(() => {
    const bind = (el: HTMLInputElement | null, set: (f: (a: Att[]) => Att[]) => void) => {
      if (!el) return () => {};
      const on = () => { try { const v = JSON.parse(el.value || "[]") as Att[]; if (Array.isArray(v)) set((a) => (JSON.stringify(a) === JSON.stringify(v) ? a : v)); } catch { /* not ours */ } };
      el.addEventListener("input", on); return () => el.removeEventListener("input", on);
    };
    const a = bind(hidden.current, setAdded), b = bind(wait.current, setPending);
    return () => { a(); b(); };
  }, []);
  useEffect(() => { if (!view) return; const on = (e: KeyboardEvent) => { if (e.key === "Escape") setView(null); }; window.addEventListener("keydown", on); return () => window.removeEventListener("keydown", on); }, [view]);
  const tell = () => setTimeout(() => { hidden.current?.dispatchEvent(new Event("change", { bubbles: true })); wait.current?.dispatchEvent(new Event("change", { bubbles: true })); }, 0); // FinishCheck and the draft keeper notice
  const open = (a: Att) => { setBroken(false); setView(a); };
  const isPending = (a: Att | null) => !!a && pending.some((x) => x.url === a.url) && !added.some((x) => x.url === a.url) && !kept.some((x) => x.url === a.url);
  const confirm = (a: Att) => { setPending((p) => p.filter((x) => x.url !== a.url)); setAdded((x) => (x.some((y) => y.url === a.url) ? x : [...x, a])); setView(null); tell(); };
  const drop = (a: Att) => { setPending((p) => p.filter((x) => x.url !== a.url)); setAdded((x) => x.filter((y) => y.url !== a.url)); setView(null); tell(); };

  function send(f: File | undefined) {
    setErr("");
    if (!f) return;
    if (!VIDEO.test(f.name) && !f.type.startsWith("video/")) { setErr(labels.badType.replace("{name}", f.name)); return; }
    if (f.size > 100 * 1024 * 1024) { setErr(labels.tooLarge.replace("{name}", f.name)); return; }
    setBusy({ name: f.name, pct: 0 });
    const x = new XMLHttpRequest();
    x.open("POST", `/api/uploads?prefix=${encodeURIComponent(prefix)}`);
    x.setRequestHeader("x-file-name", encodeURIComponent(f.name));
    x.upload.onprogress = (e) => { if (e.lengthComputable) setBusy({ name: f.name, pct: Math.round((e.loaded / e.total) * 100) }); };
    x.onload = () => {
      setBusy(null);
      try {
        const j = JSON.parse(x.responseText) as { url?: string; name?: string; error?: string };
        if (x.status === 200 && j.url) { setPending((a) => [...a, { name: j.name ?? f.name, url: j.url!, kind: "VIDEO" } as Att]); tell(); }
        else setErr((j.error === "UPLOAD_TYPE" ? labels.badType : j.error === "UPLOAD_TOO_LARGE" ? labels.tooLarge : labels.failed).replace("{name}", f.name));
      } catch { setErr(labels.failed.replace("{name}", f.name)); }
    };
    x.onerror = () => { setBusy(null); setErr(labels.failed.replace("{name}", f.name)); };
    x.send(f);
  }
  // a draft put back after its form was saved may name a video the report already keeps: it is shown and posted once
  const fresh = added.filter((a) => !kept.some((k) => k.url === a.url));
  const waiting = pending.filter((a) => !kept.some((k) => k.url === a.url) && !fresh.some((k) => k.url === a.url));
  const all = [...kept, ...fresh];
  const btn = "inline-flex min-h-11 items-center gap-1.5 rounded-lg border border-navy bg-white px-3.5 text-sm font-semibold text-navy hover:bg-tint disabled:opacity-50";
  return (
    <div data-video-field className="space-y-2">
      <input ref={hidden} type="hidden" name={name} value={JSON.stringify(fresh)} readOnly />
      <input ref={wait} type="hidden" name={`${name}Pending`} value={JSON.stringify(waiting)} readOnly />
      <input ref={pick} type="file" accept="video/mp4,video/quicktime,.mp4,.mov,.m4v" className="hidden" onChange={(e) => { send(e.target.files?.[0]); e.target.value = ""; }} />
      <input ref={cam} type="file" accept="video/*" capture="environment" className="hidden" onChange={(e) => { send(e.target.files?.[0]); e.target.value = ""; }} />
      <div className="flex flex-wrap items-center gap-2">
        <button type="button" disabled={!!busy} onClick={() => pick.current?.click()} className={`${btn} ${all.length || waiting.length ? "" : "border-2"}`}>{all.length || waiting.length ? labels.more : labels.pick}</button>
        <button type="button" disabled={!!busy} onClick={() => cam.current?.click()} className={`${btn} md:hidden`}>{labels.film}</button>
        {all.length > 0 && !busy && <span data-video-have className="rounded-full bg-[#E8F5EC] px-2.5 py-1 text-xs font-semibold text-[#1E6B3A]">✓ {labels.have.replace("{n}", String(all.length))}</span>}
        {busy && <span className="flex min-w-[12rem] flex-1 items-center gap-2 text-xs text-navy/80"><span className="h-2 flex-1 overflow-hidden rounded-full bg-hair"><span className="block h-full bg-blue transition-[width]" style={{ width: `${busy.pct}%` }} /></span>{labels.uploading.replace("{pct}", String(busy.pct))}</span>}
      </div>
      {err && <p role="alert" className="text-xs font-semibold text-alert">{err}</p>}
      {waiting.map((a) => (
        <div key={a.url} data-video-pending className="flex flex-wrap items-center gap-3 rounded-lg border-2 border-[#E6A23C] bg-[#FFF4E5] p-2.5">
          <video src={`${a.url}#t=0.1`} preload="metadata" muted playsInline className="h-20 w-32 rounded-md border bg-black object-cover" />
          <div className="min-w-[12rem] flex-1 text-[13px] text-[#7A4A00]"><div className="break-all font-semibold">{a.name}</div><div>{labels.pendingHint}</div></div>
          <button type="button" data-video-preview onClick={() => open(a)} className="inline-flex min-h-11 items-center gap-1.5 rounded-lg bg-navy px-4 text-sm font-semibold text-white">▶ {labels.previewConfirm}</button>
          <button type="button" onClick={() => drop(a)} className={btn}>{labels.wrong}</button>
        </div>))}
      {all.length > 0 && <div className="flex flex-wrap gap-2">{all.map((a) => (
        <div key={a.url} data-video-ok className="relative">
          <button type="button" title={labels.preview} aria-label={`${labels.preview} ${a.name}`} onClick={() => open(a)} className="group relative block overflow-hidden rounded-md border bg-black">
            <video src={`${a.url}#t=0.1`} preload="metadata" muted playsInline className="h-28 w-44 object-cover" />
            <span className="absolute inset-0 flex items-center justify-center bg-black/25 text-2xl text-white group-hover:bg-black/10">▶</span>
            <span className="absolute bottom-1 left-1 rounded-full bg-[#E8F5EC] px-2 py-0.5 text-[11px] font-semibold text-[#1E6B3A]">✓ {labels.checked}</span>
          </button>
          {fresh.some((x) => x.url === a.url) && <button type="button" aria-label={labels.remove} title={labels.remove} onClick={() => drop(a)} className="absolute -right-1.5 -top-1.5 flex h-6 w-6 items-center justify-center rounded-full border bg-white text-sm leading-none text-navy shadow">×</button>}
        </div>))}</div>}
      {view && (
        <div data-video-player role="dialog" aria-modal="true" aria-label={labels.preview} className="fixed inset-0 z-[80] flex flex-col items-center justify-center gap-3 bg-black/85 p-3" onClick={(e) => { if (e.target === e.currentTarget) setView(null); }}>
          <div className="max-w-[92vw] break-all text-center text-sm font-semibold text-white">{view.name}</div>
          <video key={view.url} src={view.url} controls autoPlay playsInline onError={() => setBroken(true)} className="max-h-[70vh] w-[92vw] max-w-[1100px] rounded-lg bg-black object-contain" />
          {broken && <a href={view.url} target="_blank" rel="noreferrer" className="rounded-lg bg-[#FFF4E5] px-3 py-2 text-sm font-semibold text-[#7A4A00] underline">{labels.cantPlay}</a>}
          <div className="flex flex-wrap items-center justify-center gap-2">
            {isPending(view) && <button type="button" data-video-confirm onClick={() => confirm(view)} className="inline-flex min-h-12 items-center rounded-lg bg-[#1E6B3A] px-5 text-base font-semibold text-white">✓ {labels.confirm}</button>}
            {isPending(view) && <button type="button" data-video-wrong onClick={() => drop(view)} className="inline-flex min-h-12 items-center rounded-lg border border-white bg-transparent px-5 text-base font-semibold text-white">{labels.wrong}</button>}
            <button type="button" onClick={() => setView(null)} className="inline-flex min-h-12 items-center rounded-lg bg-white px-5 text-base font-semibold text-navy">{labels.close}</button>
          </div>
        </div>)}
    </div>
  );
}
