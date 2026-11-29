"use client";
/**
 * 左上角统一是一个回退按钮，从哪里来就到哪里去 (朱总 2026-11-29). Every page's top-left button goes back to the page the
 * person came from — not to a fixed place. The trail of pages walked in this tab is kept by <NavTrail/> (in the layout);
 * saving a form reloads the same page, so "back" skips every step that stayed on this page. Opened directly (a link from
 * LINE, a new tab) there is nowhere to go back to: then the button leads to `href`, the page's natural parent.
 */
import Link from "next/link";
import { usePathname, useSearchParams } from "next/navigation";
import { useEffect } from "react";

const KEY = "dcit.trail";
const read = (): string[] => { try { return JSON.parse(sessionStorage.getItem(KEY) || "[]"); } catch { return []; } };
const write = (t: string[]) => { try { sessionStorage.setItem(KEY, JSON.stringify(t.slice(-40))); } catch { /* private window: the button falls back to href */ } };
const pathOf = (u: string) => u.split("?")[0];

/** Mounted once in the layout: records each page of this tab, and takes one off again when the person steps back. */
export function NavTrail() {
  const path = usePathname(), search = useSearchParams(); // both: a save comes back to the same path with ?ok=…
  useEffect(() => {
    const url = window.location.pathname + window.location.search;
    const t = read();
    if (t[t.length - 1] === url) return;
    if (t.length >= 2 && t[t.length - 2] === url) t.pop(); // the browser's own back button
    else t.push(url);
    write(t);
  });
  void path; void search;
  return null;
}

export function BackLink({ href, label, className }: { href: string; label: React.ReactNode; className?: string }) {
  return (
    <Link href={href} className={className} onClick={(e) => {
      if (e.metaKey || e.ctrlKey || e.shiftKey || e.button !== 0) return;
      const t = read(), here = pathOf(window.location.pathname);
      let k = 0;
      while (t.length - 1 - k >= 0 && pathOf(t[t.length - 1 - k]) === here) k++; // the steps that stayed on this page (saves, sorting, paging)
      if (k === 0 || t.length - k < 1) return; // nothing before this page in this tab → follow href
      e.preventDefault();
      write(t.slice(0, t.length - k));
      window.history.go(-k);
    }}>{label}</Link>
  );
}
