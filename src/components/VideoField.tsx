"use client";
/**
 * 最终测试视频：直接上传 (朱总 2026-12-23 "请你把这个视频上传的链接搞好，而不是录入一个链接。直接可以上传"). The repair report's
 * final-test video is chosen (or filmed) right here and goes up by itself with a progress bar — the same store and
 * limits as every other file of a form (mp4 / mov / m4v, 100 MB; MediaBox, rule 52) — and is kept among the report's
 * attachments, where the work gate has always counted a video file as the final-test video. A link may still be given
 * instead (a video too long to upload), in the field beside it; it is no longer the only way and no longer required.
 */
import { useEffect, useRef, useState } from "react";
import type { Att } from "@/lib/media";

const VIDEO = /\.(mp4|mov|m4v)$/i;

export function VideoField({ name, kept = [], prefix = "rp", labels }: { name: string; kept?: Att[]; prefix?: string; labels: { pick: string; film: string; more: string; uploading: string; tooLarge: string; badType: string; failed: string; remove: string; have: string } }) {
  const [added, setAdded] = useState<Att[]>([]);
  const [busy, setBusy] = useState<{ name: string; pct: number } | null>(null);
  const [err, setErr] = useState("");
  const hidden = useRef<HTMLInputElement>(null), pick = useRef<HTMLInputElement>(null), cam = useRef<HTMLInputElement>(null);
  // a draft that is put back brings its video with it (the same contract as MediaBox)
  useEffect(() => {
    const el = hidden.current; if (!el) return;
    const on = () => { try { const v = JSON.parse(el.value || "[]") as Att[]; if (Array.isArray(v)) setAdded((a) => (JSON.stringify(a) === JSON.stringify(v) ? a : v)); } catch { /* not ours */ } };
    el.addEventListener("input", on); return () => el.removeEventListener("input", on);
  }, []);
  const tell = () => setTimeout(() => hidden.current?.dispatchEvent(new Event("change", { bubbles: true })), 0); // FinishCheck and the draft keeper notice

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
        if (x.status === 200 && j.url) { setAdded((a) => [...a, { name: j.name ?? f.name, url: j.url!, kind: "VIDEO" } as Att]); tell(); }
        else setErr((j.error === "UPLOAD_TYPE" ? labels.badType : j.error === "UPLOAD_TOO_LARGE" ? labels.tooLarge : labels.failed).replace("{name}", f.name));
      } catch { setErr(labels.failed.replace("{name}", f.name)); }
    };
    x.onerror = () => { setBusy(null); setErr(labels.failed.replace("{name}", f.name)); };
    x.send(f);
  }
  const all = [...kept, ...added];
  const btn = "inline-flex min-h-11 items-center gap-1.5 rounded-lg border border-navy bg-white px-3.5 text-sm font-semibold text-navy hover:bg-tint disabled:opacity-50";
  return (
    <div data-video-field className="space-y-2">
      <input ref={hidden} type="hidden" name={name} value={JSON.stringify(added)} readOnly />
      <input ref={pick} type="file" accept="video/mp4,video/quicktime,.mp4,.mov,.m4v" className="hidden" onChange={(e) => { send(e.target.files?.[0]); e.target.value = ""; }} />
      <input ref={cam} type="file" accept="video/*" capture="environment" className="hidden" onChange={(e) => { send(e.target.files?.[0]); e.target.value = ""; }} />
      <div className="flex flex-wrap items-center gap-2">
        <button type="button" disabled={!!busy} onClick={() => pick.current?.click()} className={`${btn} ${all.length ? "" : "border-2"}`}>{all.length ? labels.more : labels.pick}</button>
        <button type="button" disabled={!!busy} onClick={() => cam.current?.click()} className={`${btn} md:hidden`}>{labels.film}</button>
        {all.length > 0 && !busy && <span data-video-have className="rounded-full bg-[#E8F5EC] px-2.5 py-1 text-xs font-semibold text-[#1E6B3A]">✓ {labels.have.replace("{n}", String(all.length))}</span>}
        {busy && <span className="flex min-w-[12rem] flex-1 items-center gap-2 text-xs text-navy/80"><span className="h-2 flex-1 overflow-hidden rounded-full bg-hair"><span className="block h-full bg-blue transition-[width]" style={{ width: `${busy.pct}%` }} /></span>{labels.uploading.replace("{pct}", String(busy.pct))}</span>}
      </div>
      {err && <p role="alert" className="text-xs font-semibold text-alert">{err}</p>}
      {all.length > 0 && <div className="flex flex-wrap gap-2">{all.map((a) => (
        <div key={a.url} className="relative">
          <video src={a.url} controls preload="metadata" className="h-28 max-w-[14rem] rounded-md border bg-black" />
          {added.some((x) => x.url === a.url) && <button type="button" aria-label={labels.remove} title={labels.remove} onClick={() => { setAdded((x) => x.filter((y) => y.url !== a.url)); tell(); }} className="absolute -right-1.5 -top-1.5 flex h-6 w-6 items-center justify-center rounded-full border bg-white text-sm leading-none text-navy shadow">×</button>}
        </div>))}</div>}
    </div>
  );
}
