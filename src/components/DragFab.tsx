"use client";
/**
 * 芒果的按钮：大一点，能拖到任何地方 (朱总 2026-12-19: "小狗太小了，不好点，最好可以全局拉动位置，随意放").
 * A round button that floats over every page: a tap opens the assistant, a drag moves it; where it was left is kept on
 * this device (localStorage) and it always stays inside the screen — also after the phone is turned or the window resized.
 */
import { useCallback, useEffect, useRef, useState } from "react";

const KEY = "dcit-fab-pos", EDGE = 8;
type Pos = { x: number; y: number };

export function DragFab({ onTap, label, size, children }: { onTap: () => void; label: string; size: number; children: React.ReactNode }) {
  const [pos, setPos] = useState<Pos | null>(null); // null = the default corner (bottom right), until moved
  const drag = useRef<{ dx: number; dy: number; x0: number; y0: number; moved: boolean } | null>(null);
  const clamp = useCallback((p: Pos): Pos => ({ x: Math.min(Math.max(p.x, EDGE), window.innerWidth - size - EDGE), y: Math.min(Math.max(p.y, EDGE), window.innerHeight - size - EDGE) }), [size]);

  useEffect(() => {
    try { const s = JSON.parse(localStorage.getItem(KEY) ?? "null") as { fx: number; fy: number } | null; if (s && isFinite(s.fx) && isFinite(s.fy)) setPos(clamp({ x: s.fx * window.innerWidth, y: s.fy * window.innerHeight })); } catch { /* no storage: the default corner */ }
    const fit = () => setPos((p) => (p ? clamp(p) : p));
    window.addEventListener("resize", fit);
    return () => window.removeEventListener("resize", fit);
  }, [clamp]);

  const down = (e: React.PointerEvent<HTMLButtonElement>) => {
    const r = e.currentTarget.getBoundingClientRect();
    drag.current = { dx: e.clientX - r.left, dy: e.clientY - r.top, x0: e.clientX, y0: e.clientY, moved: false };
    e.currentTarget.setPointerCapture(e.pointerId);
  };
  const move = (e: React.PointerEvent<HTMLButtonElement>) => {
    const d = drag.current; if (!d) return;
    if (!d.moved && Math.hypot(e.clientX - d.x0, e.clientY - d.y0) < 8) return; // a tap that wobbles is still a tap
    d.moved = true;
    setPos(clamp({ x: e.clientX - d.dx, y: e.clientY - d.dy }));
  };
  const up = (e: React.PointerEvent<HTMLButtonElement>) => {
    const d = drag.current; drag.current = null;
    if (!d) return;
    if (!d.moved) { onTap(); return; }
    const p = clamp({ x: e.clientX - d.dx, y: e.clientY - d.dy });
    setPos(p);
    try { localStorage.setItem(KEY, JSON.stringify({ fx: p.x / window.innerWidth, fy: p.y / window.innerHeight })); } catch { /* not kept */ }
  };
  return (
    <button type="button" aria-label={label} onPointerDown={down} onPointerMove={move} onPointerUp={up} onPointerCancel={() => { drag.current = null; }}
      onKeyDown={(e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); onTap(); } }}
      className="ai-fab fixed z-40 touch-none select-none"
      style={{ width: size, height: size, ...(pos ? { left: pos.x, top: pos.y } : { right: 12, bottom: "max(12px, env(safe-area-inset-bottom, 0px))" }) }}>
      {children}
    </button>
  );
}
