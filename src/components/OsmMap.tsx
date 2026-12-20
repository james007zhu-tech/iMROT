"use client";
/**
 * A small slippy map on OpenStreetMap tiles (开发说明 §13.2: free, no key). The tile server is asked for map squares only —
 * nothing about a customer leaves the page. Drag to move, wheel / pinch buttons to zoom, tap a point to choose it.
 */
import { useEffect, useMemo, useRef, useState } from "react";
import { fitView, project, unproject, type LatLng } from "@/lib/geo";

export type MapPoint = { key: string; lat: number; lng: number; r: number; color: string; hollow?: boolean; square?: boolean; /** a star with this number in it (the ten largest customers) */ star?: number; title: string; sub?: string; /** the card shown under the pointer: one line each */ lines?: string[]; badge?: string };
const TILE = 256;

export function OsmMap({ points, selected, onSelect, onPick, height = 520, className = "" }: { points: MapPoint[]; selected?: string | null; onSelect?: (key: string | null) => void; /** click on the map itself: where (for setting a location) */ onPick?: (p: LatLng) => void; height?: number; className?: string }) {
  const box = useRef<HTMLDivElement>(null);
  const [w, setW] = useState(800);
  const [view, setView] = useState<{ centre: LatLng; zoom: number } | null>(null);
  const [hover, setHover] = useState<string | null>(null);
  const drag = useRef<{ x: number; y: number; cx: number; cy: number; moved: boolean; target: HTMLElement } | null>(null);
  useEffect(() => { const el = box.current; if (!el) return; const ro = new ResizeObserver(() => setW(el.clientWidth)); ro.observe(el); setW(el.clientWidth); return () => ro.disconnect(); }, []);
  // the first view fits every point; later the person's own moves are kept
  const fit = useMemo(() => fitView(points.map((p) => ({ lat: p.lat, lng: p.lng })), w, height), [points, w, height]);
  const v = view ?? fit, c = project(v.centre, v.zoom);
  const left = c.x - w / 2, top = c.y - height / 2;
  const tiles: { x: number; y: number; key: string }[] = [];
  const n = 2 ** v.zoom;
  for (let tx = Math.floor(left / TILE); tx <= Math.floor((left + w) / TILE); tx++) for (let ty = Math.floor(top / TILE); ty <= Math.floor((top + height) / TILE); ty++) if (ty >= 0 && ty < n) tiles.push({ x: tx, y: ty, key: `${v.zoom}/${((tx % n) + n) % n}/${ty}` });
  const zoomBy = (d: number, at?: { x: number; y: number }) => setView(() => {
    const z = Math.max(4, Math.min(17, v.zoom + d)); if (z === v.zoom) return v;
    const ax = at?.x ?? w / 2, ay = at?.y ?? height / 2, anchor = unproject(left + ax, top + ay, v.zoom), a2 = project(anchor, z);
    return { zoom: z, centre: unproject(a2.x - ax + w / 2, a2.y - ay + height / 2, z) };
  });
  const sorted = [...points].sort((a, b) => b.r - a.r); // small points on top of big ones
  // several sites on one spot (the plants of a customer that share its point): fanned out a little so each can be touched
  const fan = new Map<string, { i: number; n: number }>();
  { const groups = new Map<string, string[]>(); for (const p of sorted) { const k = `${p.lat},${p.lng}`; groups.set(k, [...(groups.get(k) ?? []), p.key]); }
    for (const keys of groups.values()) if (keys.length > 1) keys.forEach((k, i) => fan.set(k, { i, n: keys.length })); }
  const shift = (key: string) => { const f = fan.get(key); if (!f) return { dx: 0, dy: 0 }; const a = (2 * Math.PI * f.i) / f.n - Math.PI / 2, r = Math.min(40, 12 + f.n * 2.5); return { dx: Math.cos(a) * r, dy: Math.sin(a) * r }; };
  return (
    <div ref={box} className={`relative touch-none select-none overflow-hidden rounded-xl border bg-[#E8EEF4] ${className}`} style={{ height }} data-osm-map data-zoom={v.zoom}
      onWheel={(e) => { const r = e.currentTarget.getBoundingClientRect(); zoomBy(e.deltaY < 0 ? 1 : -1, { x: e.clientX - r.left, y: e.clientY - r.top }); }}
      onPointerDown={(e) => { if ((e.target as HTMLElement).closest("[data-map-ui]")) return; /* the buttons and the credit are not the map */ drag.current = { x: e.clientX, y: e.clientY, cx: c.x, cy: c.y, moved: false, target: e.target as HTMLElement }; }}
      onPointerMove={(e) => { const d = drag.current; if (!d) return; const dx = e.clientX - d.x, dy = e.clientY - d.y; if (!d.moved && Math.abs(dx) + Math.abs(dy) > 4) { d.moved = true; (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId); /* captured only once it is a drag: a tap still reaches the point under it */ } if (d.moved) setView({ zoom: v.zoom, centre: unproject(d.cx - dx, d.cy - dy, v.zoom) }); }}
      onPointerCancel={() => { drag.current = null; }}
      onPointerUp={(e) => { const d = drag.current; drag.current = null; if (!d || d.moved) return; const el = d.target.closest("[data-point]") as HTMLElement | null;
        if (el) { onSelect?.(el.dataset.point!); return; }
        const r = e.currentTarget.getBoundingClientRect(); if (onPick) onPick(unproject(left + e.clientX - r.left, top + e.clientY - r.top, v.zoom)); else onSelect?.(null); }}>
      {tiles.map((t) => <img key={t.key} alt="" draggable={false} src={`https://tile.openstreetmap.org/${t.key}.png`} width={TILE} height={TILE} className="pointer-events-none absolute max-w-none" style={{ left: Math.round(t.x * TILE - left), top: Math.round(t.y * TILE - top) }} />)}
      {sorted.map((p) => { const q = project(p, v.zoom), sh = shift(p.key), x = q.x - left + sh.dx, y = q.y - top + sh.dy, on = selected === p.key; if (x < -40 || y < -40 || x > w + 40 || y > height + 40) return null; return (
        <button key={p.key} type="button" data-point={p.key} data-hollow={p.hollow ? "1" : "0"} data-color={p.color} data-star={p.star ?? ""} aria-label={p.title} onMouseEnter={() => setHover(p.key)} onMouseLeave={() => setHover((h) => (h === p.key ? null : h))}
          className={`absolute -translate-x-1/2 -translate-y-1/2 ${p.star ? "" : p.square ? "rounded-[3px]" : "rounded-full"} ${on ? (p.star ? "drop-shadow-[0_0_6px_rgba(11,31,58,.9)]" : "ring-4 ring-navy/40") : ""}`}
          style={p.star ? { left: x, top: y, width: p.r * 2 + 10, height: p.r * 2 + 10, zIndex: on ? 6 : 3 } : { left: x, top: y, width: p.r * 2, height: p.r * 2, background: p.hollow ? "rgba(255,255,255,.55)" : p.color, border: `${p.hollow ? 3 : 2}px solid ${p.hollow ? p.color : "#fff"}`, boxShadow: "0 1px 4px rgba(0,0,0,.35)", zIndex: on ? 5 : 1 }}>
          {p.star ? <svg viewBox="0 0 48 48" className="pointer-events-none h-full w-full" style={{ filter: "drop-shadow(0 1px 2px rgba(0,0,0,.45))" }}><polygon points="24,2 30.5,16.5 46,18.2 34.3,28.8 37.8,44.5 24,36.4 10.2,44.5 13.7,28.8 2,18.2 17.5,16.5" fill={p.hollow ? "rgba(255,255,255,.75)" : p.color} stroke={p.hollow ? p.color : "#fff"} strokeWidth={p.hollow ? 4 : 3} strokeLinejoin="round" /><text x="24" y="30" textAnchor="middle" fontSize="15" fontWeight="700" fill={p.hollow ? p.color : "#fff"}>{p.star}</text></svg> : null}
          {p.badge ? <span className="pointer-events-none absolute -right-2 -top-2 rounded-full bg-navy px-1.5 text-[11px] font-bold leading-4 text-white">{p.badge}</span> : null}
        </button>); })}
      {(() => { const p = points.find((x) => x.key === hover); if (!p) return null; const q0 = project(p, v.zoom), sh = shift(p.key), q = { x: q0.x + sh.dx, y: q0.y + sh.dy }; return (
        <div className={`pointer-events-none absolute z-10 w-72 -translate-x-1/2 rounded-lg bg-navy px-3 py-2 text-xs leading-5 text-white shadow-lg ${q.y - top > height * 0.55 ? "-translate-y-full" : ""}`} style={{ left: Math.min(w - 150, Math.max(150, q.x - left)), top: q.y - top > height * 0.55 ? q.y - top - p.r - 10 : q.y - top + p.r + 10 }} data-map-tip><b>{p.title}</b>{p.lines ? p.lines.map((l, i) => <div key={i} className="mt-0.5 text-white/90">{l}</div>) : p.sub ? <div className="mt-0.5 text-white/85">{p.sub}</div> : null}</div>); })()}
      <div data-map-ui className="absolute right-2 top-2 z-10 flex flex-col overflow-hidden rounded-lg border bg-white shadow">
        <button type="button" aria-label="+" onClick={() => zoomBy(1)} className="h-10 w-10 text-xl font-bold">+</button><button type="button" aria-label="−" onClick={() => zoomBy(-1)} className="h-10 w-10 border-t text-xl font-bold">−</button>
        <button type="button" aria-label="fit" onClick={() => setView(null)} className="h-10 w-10 border-t text-sm">⤢</button>
      </div>
      <a data-map-ui href="https://www.openstreetmap.org/copyright" target="_blank" rel="noreferrer" className="absolute bottom-0 right-0 z-10 bg-white/80 px-1.5 py-0.5 text-[10px] text-navy/80">© OpenStreetMap</a>
    </div>
  );
}
