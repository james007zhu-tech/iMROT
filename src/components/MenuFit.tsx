"use client";
import { useEffect } from "react";

/**
 * 手机上的下拉菜单不出屏 (朱总 2026-12-16 10:27: "移动端的文档导出之后不能下载"). The menus that open from a button
 * (导出 PDF ▾, 签章版 PDF ▾, the reports of an order …) are a <details> whose list hangs from the button's right edge; on a
 * phone the button sits on the left, so the list ran off the left of the screen — half of every name cut away, nothing
 * sensible to tap. Whenever such a menu opens (and when the screen turns), its list is moved and narrowed to stay inside.
 */
export function MenuFit() {
  useEffect(() => {
    const fit = (d: HTMLDetailsElement) => {
      for (const m of Array.from(d.children)) {
        if (!(m instanceof HTMLElement) || m.tagName === "SUMMARY" || getComputedStyle(m).position !== "absolute") continue;
        const vw = document.documentElement.clientWidth, pad = 8;
        m.style.transform = "";
        m.style.maxWidth = `${vw - 2 * pad}px`;
        const r = m.getBoundingClientRect();
        const dx = r.left < pad ? pad - r.left : r.right > vw - pad ? vw - pad - r.right : 0;
        if (dx) m.style.transform = `translateX(${Math.round(dx)}px)`;
      }
    };
    const onToggle = (e: Event) => { const d = e.target; if (d instanceof HTMLDetailsElement && d.open) fit(d); };
    const onResize = () => document.querySelectorAll<HTMLDetailsElement>("details[open]").forEach(fit);
    document.addEventListener("toggle", onToggle, true); // toggle does not bubble: caught on the way down
    window.addEventListener("resize", onResize);
    return () => { document.removeEventListener("toggle", onToggle, true); window.removeEventListener("resize", onResize); };
  }, []);
  return null;
}
