"use client";
import { useEffect, useState } from "react";
import { useTranslations } from "next-intl";

/**
 * 手机上分享单据 (朱总 2026-12-16 10:43: "这个页面搞完之后，应该有一个按钮可以分享的。否则我们还需要让同事们自己截图，再做成
 * PDF，再发送给客户。分享的时候可以直接用 PDF 分享，也可以导出图片分享。"). On a phone, a link to a paper (导出 PDF, 签章版 PDF,
 * a report) no longer leaves the app for a bare PDF with no way back: the file is made, its pages are shown, and two
 * buttons hand it to the phone's own share sheet — the PDF, or one image per page — for LINE, WeChat, mail, Files or print.
 * On a computer the links behave as before.
 */
const FILE_LINK = /^\/api\/documents\/[^/?#]+\/(render|sealed|pdf)(\?|$)/;
const MAX_PAGES = 10;
type Ready = { pdf: File; images: File[] };

const nameOf = (res: Response, fallback: string) => {
  const cd = res.headers.get("content-disposition") ?? "";
  const star = /filename\*=UTF-8''([^;]+)/i.exec(cd);
  if (star) try { return decodeURIComponent(star[1]); } catch { /* the plain name below */ }
  return /filename="([^"]+)"/i.exec(cd)?.[1] ?? fallback;
};
const withParams = (href: string, add: Record<string, string>) => { const u = new URL(href, location.origin); for (const [k, v] of Object.entries(add)) u.searchParams.set(k, v); return u.pathname + u.search; };
const reason = async (r: Response) => { const j = (await r.json().catch(() => null)) as { error?: string } | null; return j?.error ?? `HTTP ${r.status}`; };

export function FileShare() {
  const t = useTranslations("ui");
  const [href, setHref] = useState<string | null>(null);
  const [ready, setReady] = useState<Ready | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [urls, setUrls] = useState<string[]>([]);

  useEffect(() => {
    const onClick = (e: MouseEvent) => {
      if (e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey) return;
      if (!matchMedia("(pointer: coarse)").matches) return; // a computer downloads as before
      const a = (e.target as Element | null)?.closest?.("a[href]") as HTMLAnchorElement | null;
      const h = a?.getAttribute("href") ?? "";
      if (!a || !FILE_LINK.test(h) || /format=docx/.test(h)) return;
      e.preventDefault();
      a.closest("details")?.removeAttribute("open");
      setHref(h);
    };
    document.addEventListener("click", onClick, true);
    return () => document.removeEventListener("click", onClick, true);
  }, []);

  useEffect(() => {
    if (!href) return;
    let gone = false;
    setReady(null); setErr(null);
    (async () => {
      const pdfHref = /\/render/.test(href) && !/[?&]format=/.test(href) ? withParams(href, { format: "pdf" }) : href;
      const r = await fetch(pdfHref, { cache: "no-store" });
      if (!r.ok) throw new Error(await reason(r));
      const pdf = new File([await r.blob()], nameOf(r, "document.pdf"), { type: "application/pdf" });
      const images: File[] = [];
      for (let p = 1, n = 1; p <= Math.min(n, MAX_PAGES); p++) {
        const x = await fetch(withParams(pdfHref, { format: "png", page: String(p) }), { cache: "no-store" });
        if (!x.ok) break;
        n = Number(x.headers.get("x-page-count") ?? 1);
        images.push(new File([await x.blob()], nameOf(x, `page-${p}.png`), { type: "image/png" }));
      }
      if (!gone) setReady({ pdf, images });
    })().catch((e: Error) => { if (!gone) setErr(e.message); });
    return () => { gone = true; };
  }, [href]);

  useEffect(() => {
    if (!ready) return;
    const u = ready.images.map((f) => URL.createObjectURL(f));
    setUrls(u);
    return () => u.forEach((x) => URL.revokeObjectURL(x));
  }, [ready]);

  if (!href) return null;
  const canShare = (files: File[]) => typeof navigator !== "undefined" && typeof navigator.canShare === "function" && navigator.canShare({ files });
  const share = async (files: File[]) => {
    try { await navigator.share({ files }); }
    catch (e) { if ((e as Error).name !== "AbortError") setErr((e as Error).message); }
  };
  const save = (f: File) => { const u = URL.createObjectURL(f); const a = document.createElement("a"); a.href = u; a.download = f.name; document.body.append(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(u), 60_000); };
  const close = () => { setHref(null); setReady(null); setErr(null); setUrls([]); };
  const btn = "flex-1 min-h-12 rounded-xl px-4 text-base font-semibold";

  return (
    <div className="fixed inset-0 z-[90] flex items-end justify-center bg-black/40" role="dialog" aria-modal="true" onClick={(e) => { if (e.target === e.currentTarget) close(); }}>
      <div data-file-share className="max-h-[88vh] w-full max-w-lg overflow-y-auto rounded-t-2xl bg-white p-4 pb-[max(1rem,env(safe-area-inset-bottom))] shadow-xl">
        <div className="mb-3 flex items-start gap-2">
          <p className="min-w-0 flex-1 break-all text-sm font-semibold text-navy">{ready?.pdf.name ?? t("fsMaking")}</p>
          <button type="button" onClick={close} className="shrink-0 rounded-lg border border-navy/30 px-3 py-1 text-sm text-navy">{t("fsClose")}</button>
        </div>
        {err && <p className="rounded-lg border border-alert bg-alert/10 px-3 py-2 text-sm text-alert-ink">⚠ {t("fsFailed", { why: err })}</p>}
        {!ready && !err && <p className="py-10 text-center text-sm text-navy/70">{t("fsMaking")}</p>}
        {ready && <>
          <div className="flex gap-2">
            {canShare([ready.pdf])
              ? <button type="button" data-share-pdf onClick={() => share([ready.pdf])} className={`${btn} bg-navy text-white`}>{t("fsSharePdf")}</button>
              : <button type="button" data-save-pdf onClick={() => save(ready.pdf)} className={`${btn} bg-navy text-white`}>{t("fsSavePdf")}</button>}
            {ready.images.length > 0 && (canShare(ready.images)
              ? <button type="button" data-share-img onClick={() => share(ready.images)} className={`${btn} border border-navy text-navy`}>{t("fsShareImg", { n: ready.images.length })}</button>
              : <button type="button" data-save-img onClick={() => ready.images.forEach(save)} className={`${btn} border border-navy text-navy`}>{t("fsSaveImg", { n: ready.images.length })}</button>)}
          </div>
          <p className="mt-2 text-xs text-navy/60">{t("fsHint")}</p>
          <div className="mt-3 space-y-2">{urls.map((u, i) => <img key={u} src={u} alt={`${i + 1}`} className="w-full rounded border border-hair" />)}</div>
        </>}
      </div>
    </div>
  );
}
