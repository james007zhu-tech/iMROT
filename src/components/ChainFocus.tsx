"use client";
import { useEffect, useRef } from "react";

/** The chain scrolls sideways on a narrow screen: bring "this page" (or else the next step) into view, without moving the page itself. */
export function ChainFocus() {
  const mark = useRef<HTMLSpanElement>(null);
  useEffect(() => {
    const list = mark.current?.parentElement?.querySelector("ol");
    const el = list?.querySelector<HTMLElement>('[aria-current="step"]') ?? list?.querySelector<HTMLElement>("[data-next]");
    if (list && el) list.scrollLeft = Math.max(0, el.offsetLeft - list.offsetLeft - (list.clientWidth - el.offsetWidth) / 2);
  }, []);
  return <span ref={mark} hidden />;
}
