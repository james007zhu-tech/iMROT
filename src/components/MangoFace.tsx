"use client";
import { createElement, useEffect } from "react";

/**
 * 芒果的脸 (朱总 2026-12-19: "把系统里小狗的图标换成这个 — 一个有灵性的 mango"). The avatar is the web component the MD supplied
 * (public/mango-assistant.js: draws an SVG, follows the pointer, no network, no microphone). The host says what 芒果 is doing:
 * idle · listening (voice) · thinking (waiting for the answer) · speaking · success · error.
 */
export type MangoState = "idle" | "listening" | "thinking" | "speaking" | "success" | "error";
let loading: Promise<void> | null = null;
function load() {
  if (typeof window === "undefined" || customElements.get("mango-assistant")) return Promise.resolve();
  loading ??= new Promise<void>((done) => { const s = document.createElement("script"); s.src = "/mango-assistant.js"; s.async = true; s.onload = s.onerror = () => done(); document.head.appendChild(s); });
  return loading;
}
export function MangoFace({ state = "idle", size, className = "" }: { state?: MangoState; size?: number; className?: string }) {
  useEffect(() => { void load(); }, []);
  return <span className={`inline-block shrink-0 overflow-hidden rounded-full bg-white ${className}`} style={size ? { width: size, height: size } : undefined} aria-hidden>
    {createElement("mango-assistant", { state, style: { width: "100%", display: "block" } })}
  </span>;
}
