"use client";
/**
 * 录签名 / 上传公司章 (朱总 2026-12-12 文件带签名和章导出). A signature is written with a finger or the mouse, or taken
 * from a photo of a signature on white paper; the company stamp is a photo or scan of its print. Either way the picture
 * A vector file (SVG) is taken as well (朱总 2026-12-23 "你也要容许大家上传svg文件"): the browser draws it as a picture — nothing
 * inside it runs — at print resolution, and what is kept is still only a PNG. The picture
 * is made here, in the browser, into a PNG with a clear background (paper becomes transparent, ink stays) and trimmed to
 * the ink, then sent to its own address — never through the ordinary uploads, never into a form field.
 */
import { useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { useTranslations } from "next-intl";

const INK = [18, 33, 92]; // signature ink: one dark blue, whatever the pen was

/** Paper → transparent. `ink` set: every mark becomes that colour (a signature); unset: the marks keep their own colour (a stamp). Returns the trimmed canvas, or null when nothing is drawn. */
function clean(src: HTMLCanvasElement, ink: number[] | null): HTMLCanvasElement | null {
  const w = src.width, h = src.height, ctx = src.getContext("2d")!;
  const img = ctx.getImageData(0, 0, w, h), d = img.data;
  let x0 = w, y0 = h, x1 = -1, y1 = -1;
  for (let i = 0, p = 0; i < d.length; i += 4, p++) {
    if (d[i + 3] === 0) continue;
    const lum = 0.299 * d[i] + 0.587 * d[i + 1] + 0.114 * d[i + 2];
    const sat = Math.max(d[i], d[i + 1], d[i + 2]) - Math.min(d[i], d[i + 1], d[i + 2]);
    // how much ink: dark, or clearly coloured (a red or blue stamp on white paper is light but saturated)
    const a = Math.max(0, Math.min(1, Math.max((205 - lum) / 90, ink ? 0 : (sat - 40) / 70))) * (d[i + 3] / 255);
    if (a < 0.08) { d[i + 3] = 0; continue; }
    if (ink) { d[i] = ink[0]; d[i + 1] = ink[1]; d[i + 2] = ink[2]; }
    d[i + 3] = Math.round(a * 255);
    const x = p % w, y = (p - x) / w;
    if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y;
  }
  if (x1 < 0) return null;
  ctx.putImageData(img, 0, 0);
  const pad = 6, cw = Math.min(w, x1 - x0 + 1 + pad * 2), ch = Math.min(h, y1 - y0 + 1 + pad * 2);
  const out = document.createElement("canvas"); out.width = cw; out.height = ch;
  out.getContext("2d")!.drawImage(src, Math.max(0, x0 - pad), Math.max(0, y0 - pad), cw, ch, 0, 0, cw, ch);
  return out;
}

export function SealPad({ kind, has }: { kind: "signature" | "stamp"; has: boolean }) {
  const t = useTranslations("ui"), router = useRouter();
  const pad = useRef<HTMLCanvasElement>(null);
  const [drawn, setDrawn] = useState(false), [busy, setBusy] = useState(false), [note, setNote] = useState<{ ok?: string; error?: string }>({}), [stamp, setStamp] = useState(0);
  const url = kind === "signature" ? "/api/seal/signature" : "/api/seal/stamp";
  const last = useRef<{ x: number; y: number } | null>(null);
  const fine = useRef<HTMLCanvasElement | null>(null); // a chosen picture at print resolution; the pad only shows it

  useEffect(() => { const c = pad.current; if (!c) return; const r = c.getBoundingClientRect(), k = Math.min(3, window.devicePixelRatio || 1); c.width = Math.round(r.width * k); c.height = Math.round(r.height * k); }, []);
  const at = (e: React.PointerEvent) => { const c = pad.current!, r = c.getBoundingClientRect(); return { x: ((e.clientX - r.left) / r.width) * c.width, y: ((e.clientY - r.top) / r.height) * c.height }; };
  const down = (e: React.PointerEvent) => { if (kind !== "signature") return; fine.current = null; e.currentTarget.setPointerCapture(e.pointerId); last.current = at(e); };
  const move = (e: React.PointerEvent) => {
    if (!last.current) return;
    const c = pad.current!, g = c.getContext("2d")!, p = at(e);
    g.strokeStyle = `rgb(${INK.join(",")})`; g.lineWidth = Math.max(2, c.width / 260); g.lineCap = "round"; g.lineJoin = "round";
    g.beginPath(); g.moveTo(last.current.x, last.current.y); g.lineTo(p.x, p.y); g.stroke();
    last.current = p; setDrawn(true);
  };
  const up = () => { last.current = null; };
  const wipe = () => { fine.current = null; const c = pad.current!; c.getContext("2d")!.clearRect(0, 0, c.width, c.height); setDrawn(false); setNote({}); };
  const pick = async (f: File | undefined) => {
    if (!f) return;
    try {
      // an SVG has no pixels of its own and createImageBitmap refuses it in most browsers: an <img> draws it (as a picture — scripts in it never run)
      const svg = f.type === "image/svg+xml" || /\.svg$/i.test(f.name);
      let bmp: CanvasImageSource, bw: number, bh: number;
      if (svg) {
        const src = URL.createObjectURL(new Blob([await f.arrayBuffer()], { type: "image/svg+xml" }));
        try { const im = new Image(); im.decoding = "sync"; await new Promise<void>((res, rej) => { im.onload = () => res(); im.onerror = () => rej(new Error("svg")); im.src = src; }); bmp = im; bw = im.naturalWidth || 1000; bh = im.naturalHeight || Math.round(bw * 0.4); }
        finally { setTimeout(() => URL.revokeObjectURL(src), 1000); }
      } else { const b = await createImageBitmap(f); bmp = b; bw = b.width; bh = b.height; }
      const c = pad.current!, g = c.getContext("2d")!, k = Math.min(c.width / bw, c.height / bh);
      g.clearRect(0, 0, c.width, c.height); g.fillStyle = "#fff"; g.fillRect(0, 0, c.width, c.height);
      g.drawImage(bmp, (c.width - bw * k) / 2, (c.height - bh * k) / 2, bw * k, bh * k);
      // what is saved: the same picture, long side 1400 px (a 50 mm stamp at ~700 dpi) — a vector is drawn that large, a photo is never blown up
      const kk = (svg ? 1400 : Math.min(1400, Math.max(bw, bh))) / Math.max(bw, bh);
      const hi = document.createElement("canvas"); hi.width = Math.max(1, Math.round(bw * kk)); hi.height = Math.max(1, Math.round(bh * kk));
      const hg = hi.getContext("2d")!; hg.fillStyle = "#fff"; hg.fillRect(0, 0, hi.width, hi.height); hg.drawImage(bmp, 0, 0, hi.width, hi.height);
      fine.current = hi;
      setDrawn(true); setNote({});
    } catch { setNote({ error: t("sealBadPicture") }); }
  };
  const save = async () => {
    const c = fine.current ?? pad.current!; const work = document.createElement("canvas"); work.width = c.width; work.height = c.height; work.getContext("2d")!.drawImage(c, 0, 0);
    const out = clean(work, kind === "signature" ? INK : null);
    if (!out || out.width < 120 || out.height < 40) { setNote({ error: t("sealTooLittle") }); return; }
    setBusy(true);
    try {
      const blob: Blob = await new Promise((res, rej) => out.toBlob((b) => (b ? res(b) : rej(new Error("no picture"))), "image/png"));
      const r = await fetch(url, { method: "POST", body: blob, headers: { "content-type": "image/png" } });
      if (!r.ok) { const j = (await r.json().catch(() => ({}))) as { error?: string }; setNote({ error: t.has(`sealErr_${j.error}`) ? t(`sealErr_${j.error}`) : j.error ?? String(r.status) }); return; }
      setNote({ ok: t(kind === "signature" ? "sigSaved" : "stampSaved") }); setStamp(Date.now()); wipe(); setNote({ ok: t(kind === "signature" ? "sigSaved" : "stampSaved") }); router.refresh();
    } finally { setBusy(false); }
  };
  const remove = async () => { setBusy(true); try { await fetch(url, { method: "DELETE" }); setStamp(Date.now()); setNote({ ok: t("sigRemoved") }); router.refresh(); } finally { setBusy(false); } };
  const btn = "whitespace-nowrap inline-flex min-h-10 items-center justify-center rounded-lg border border-navy/45 bg-white px-4 text-sm font-semibold text-navy hover:bg-tint disabled:opacity-50";
  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center gap-4">
        <div className="text-xs text-slate">{t(kind === "signature" ? "sigCurrent" : "stampCurrent")}</div>
        {/* shown to its owner only: the address answers nobody else */}
        {has || stamp ? <img key={stamp} src={`${url}?v=${stamp}`} alt="" className={`${kind === "signature" ? "h-14" : "h-24"} rounded border border-navy/15 bg-white p-1`} onError={(e) => { e.currentTarget.style.display = "none"; }} /> : <span className="text-sm text-navy/60">{t("sigNone")}</span>}
      </div>
      <canvas ref={pad} data-seal-pad={kind} onPointerDown={down} onPointerMove={move} onPointerUp={up} onPointerCancel={up}
        className={`block w-full max-w-xl touch-none rounded-lg border border-dashed border-navy/40 bg-white ${kind === "signature" ? "h-40 cursor-crosshair" : "h-56"}`} />
      <div className="flex flex-wrap items-center gap-2">
        <label className={`${btn} cursor-pointer`}>{t(kind === "signature" ? "sigPhoto" : "stampPhoto")}<input type="file" accept="image/*,.svg" className="sr-only" onChange={(e) => { void pick(e.target.files?.[0]); e.target.value = ""; }} /></label>
        <button type="button" className={btn} onClick={wipe} disabled={!drawn || busy}>{t("sigClear")}</button>
        <button type="button" data-seal-save={kind} className="whitespace-nowrap inline-flex min-h-10 items-center justify-center rounded-lg bg-navy px-4 text-sm font-semibold text-white hover:bg-navy/90 disabled:opacity-50" onClick={() => void save()} disabled={!drawn || busy}>{t(kind === "signature" ? "sigSave" : "stampSave")}</button>
        {kind === "signature" && has ? <button type="button" className={btn} onClick={() => void remove()} disabled={busy}>{t("sigRemove")}</button> : null}
      </div>
      {note.ok ? <p className="text-sm text-green-700" data-seal-ok>{note.ok}</p> : null}
      {note.error ? <p className="text-sm text-red-700" data-seal-error>{note.error}</p> : null}
    </div>
  );
}
