"use client";
/**
 * 照片、视频和附件 (朱总 2026-12-03: "表单上应该有记录附件和图片的地方" · "图片、视频要在每个表单上有自己的存在感").
 * One box, the same on every form: what is already kept is shown — photos as pictures, videos playable, papers by
 * name — and more can be added from the camera or from files. Each file goes up by itself the moment it is chosen
 * (a video does not fit a form post) and travels with the form as JSON in a hidden field named `name`: only what was
 * added on this visit, so a saved record is added to, never rewritten. Nothing kept is removed here (表单允许修改，
 * 不允许删除); a file added just now can be taken off again until the form is saved.
 */
import { useEffect, useRef, useState } from "react";
import { useTranslations } from "next-intl";
import { mediaKindOf, type Att } from "@/lib/media";

export function MediaBox({ name, form, kept = [], title, hint, prefix = "m", readOnly, required, via = "/api/uploads" }: {
  name: string; /** the form's id when the box stands outside its <form> */ form?: string; kept?: Att[]; title?: string; hint?: string; prefix?: string; readOnly?: boolean;
  /** the form cannot be saved without at least one file here */ required?: boolean; /** where kept files are read from (the partner portal reads through its own address) */ via?: string;
}) {
  const t = useTranslations("media");
  const [added, setAdded] = useState<Att[]>([]);
  const [busy, setBusy] = useState<{ name: string; pct: number }[]>([]);
  const [err, setErr] = useState("");
  const hidden = useRef<HTMLInputElement>(null), pick = useRef<HTMLInputElement>(null), cam = useRef<HTMLInputElement>(null);
  // a draft that is put back (DraftKeeper writes the hidden field and fires `input`) brings its files with it
  useEffect(() => {
    const el = hidden.current; if (!el) return;
    const on = () => { try { const v = JSON.parse(el.value || "[]") as Att[]; if (Array.isArray(v)) setAdded((a) => (JSON.stringify(a) === JSON.stringify(v) ? a : v)); } catch { /* not ours */ } };
    el.addEventListener("input", on); return () => el.removeEventListener("input", on);
  }, []);
  const tell = () => setTimeout(() => hidden.current?.dispatchEvent(new Event("change", { bubbles: true })), 0); // the draft keeper notices the new files

  function send(files: File[]) {
    setErr("");
    for (const f of files) {
      const kind = mediaKindOf(f.name), cap = kind === "video" ? 100 : 25;
      if (f.size > cap * 1024 * 1024) { setErr(t(kind === "video" ? "tooLargeVideo" : "tooLarge", { name: f.name })); continue; }
      const id = `${f.name}-${f.size}-${f.lastModified}`;
      setBusy((b) => [...b, { name: id, pct: 0 }]);
      const x = new XMLHttpRequest();
      x.open("POST", `/api/uploads?prefix=${encodeURIComponent(prefix)}`);
      x.setRequestHeader("x-file-name", encodeURIComponent(f.name));
      x.upload.onprogress = (e) => { if (e.lengthComputable) setBusy((b) => b.map((y) => (y.name === id ? { ...y, pct: Math.round((e.loaded / e.total) * 100) } : y))); };
      const done = () => setBusy((b) => b.filter((y) => y.name !== id));
      x.onload = () => {
        done();
        try {
          const j = JSON.parse(x.responseText) as { url?: string; name?: string; error?: string };
          if (x.status === 200 && j.url) { setAdded((a) => [...a, { name: j.name ?? f.name, url: j.url! }]); tell(); }
          else setErr(t(j.error === "UPLOAD_TYPE" ? "badType" : j.error === "UPLOAD_TOO_LARGE" ? (kind === "video" ? "tooLargeVideo" : "tooLarge") : "failed", { name: f.name }));
        } catch { setErr(t("failed", { name: f.name })); }
      };
      x.onerror = () => { done(); setErr(t("failed", { name: f.name })); };
      x.send(f);
    }
  }
  const all = [...kept, ...added], shown = all.filter((a) => mediaKindOf(a.url) !== "file"), papers = all.filter((a) => mediaKindOf(a.url) === "file");
  const src = (u: string) => (via === "/api/uploads" ? u : u.replace("/api/uploads", via));
  const isNew = (a: Att) => added.some((x) => x.url === a.url);
  const off = (a: Att) => { setAdded((x) => x.filter((y) => y.url !== a.url)); tell(); };
  if (readOnly && !all.length) return null;
  return (
    <div className="rounded-lg border border-hair bg-tint/40 p-3 xl:px-3 xl:py-2" data-media-box>
      <div className="mb-2 flex flex-wrap items-center gap-2 xl:mb-0.5">
        <span className="text-sm font-semibold text-navy">{title ?? t("title")}{required && !readOnly ? " *" : ""}</span>
        <span className="rounded-full bg-white px-2 py-0.5 text-xs text-navy/70">{t("count", { photos: all.filter((a) => mediaKindOf(a.url) === "image").length, videos: all.filter((a) => mediaKindOf(a.url) === "video").length, files: papers.length })}</span>
        {!readOnly && <span className="ml-auto flex gap-2">
          <button type="button" onClick={() => cam.current?.click()} className="min-h-10 whitespace-nowrap rounded-lg border border-navy/45 bg-white px-3 text-sm font-semibold md:hidden">{t("camera")}</button>
          <button type="button" onClick={() => pick.current?.click()} className="min-h-10 whitespace-nowrap rounded-lg border border-navy/45 bg-white px-3 text-sm font-semibold">{t("add")}</button>
        </span>}
      </div>
      {shown.length > 0 && <div className="grid grid-cols-2 gap-2 sm:grid-cols-4 lg:grid-cols-6">
        {shown.map((a) => (
          <div key={a.url} className="relative overflow-hidden rounded-lg border bg-white">
            {mediaKindOf(a.url) === "video"
              ? <video src={src(a.url)} controls preload="metadata" playsInline className="h-28 w-full bg-black object-contain" />
              : /* eslint-disable-next-line @next/next/no-img-element */ <a href={src(a.url)} target="_blank" rel="noreferrer"><img src={src(a.url)} alt={a.name} loading="lazy" className="h-28 w-full object-cover" /></a>}
            {isNew(a) && <button type="button" onClick={() => off(a)} aria-label={t("takeOff")} title={t("takeOff")} className="absolute right-1 top-1 h-7 w-7 rounded-full bg-navy/80 text-sm font-bold text-white">×</button>}
          </div>))}
      </div>}
      {papers.length > 0 && <ul className="mt-2 flex flex-wrap gap-2 text-xs">{papers.map((a) => <li key={a.url} className="flex items-center gap-1 rounded-lg border bg-white px-2 py-1"><a href={src(a.url)} target="_blank" rel="noreferrer" className="max-w-[14rem] truncate text-blue hover:underline">{a.name || a.url.split("/").pop()}</a>{isNew(a) && <button type="button" onClick={() => off(a)} aria-label={t("takeOff")} className="font-bold text-navy/70">×</button>}</li>)}</ul>}
      {busy.map((b) => <p key={b.name} className="mt-2 text-xs text-navy/70" role="status">{t("sending", { pct: b.pct })}<span className="ml-2 inline-block h-1.5 w-24 overflow-hidden rounded bg-white align-middle"><span className="block h-full bg-blue" style={{ width: `${b.pct}%` }} /></span></p>)}
      {!all.length && !busy.length && <p className="text-xs text-navy/65">{hint ?? t("empty")}</p>}
      {all.length > 0 && hint && !readOnly && <p className="mt-2 text-xs text-navy/65">{hint}</p>}
      {err && <p className="mt-2 text-xs font-semibold text-fault" role="alert">{err}</p>}
      {!readOnly && <>
        <input ref={hidden} type="hidden" name={name} form={form} value={JSON.stringify(added)} readOnly />
        {/* a form that needs a photo is held back by the browser itself, in words, until one is there */}
        {required && !all.length && <input tabIndex={-1} aria-hidden required form={form} value="" onChange={() => undefined} onInvalid={(e) => (e.target as HTMLInputElement).setCustomValidity(t("needOne"))} className="pointer-events-none absolute h-px w-px opacity-0" />}
        <input ref={pick} type="file" multiple hidden accept="image/*,video/mp4,video/quicktime,.mov,.m4v,application/pdf,.docx,.xlsx,.txt,.csv" onChange={(e) => { send(Array.from(e.target.files ?? [])); e.target.value = ""; }} />
        <input ref={cam} type="file" hidden accept="image/*" capture="environment" onChange={(e) => { send(Array.from(e.target.files ?? [])); e.target.value = ""; }} />
      </>}
      {busy.length > 0 && <input tabIndex={-1} aria-hidden required form={form} value="" onChange={() => undefined} onInvalid={(e) => (e.target as HTMLInputElement).setCustomValidity(t("wait"))} className="pointer-events-none absolute h-px w-px opacity-0" />}
    </div>
  );
}
