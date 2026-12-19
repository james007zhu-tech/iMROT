"use client";
/** 位置 (开发说明 §13.6-3): paste a Google-Maps link, type "lat, lng", or open the small map and tap the spot. */
import { useState } from "react";
import { OsmMap } from "@/components/OsmMap";
import { parseMapLink } from "@/lib/geo";

export function LocationPicker({ name = "link", lat, lng, labels }: { name?: string; lat?: number | null; lng?: number | null; labels: { ph: string; onMap: string; tap: string } }) {
  const [v, setV] = useState("");
  const [open, setOpen] = useState(false);
  const typed = parseMapLink(v), at = typed ?? (lat != null && lng != null ? { lat, lng } : null);
  return (
    <div className="min-w-0 flex-1">
      <div className="flex gap-2"><input name={name} value={v} onChange={(e) => setV(e.target.value)} placeholder={labels.ph} className="min-w-0 flex-1 rounded-md border px-2.5 py-2 text-sm" /><button type="button" onClick={() => setOpen((o) => !o)} className="shrink-0 rounded-md border px-2.5 text-sm">{labels.onMap}</button></div>
      {open && <div className="mt-2"><p className="mb-1 text-xs text-navy/65">{labels.tap}</p><OsmMap height={260} points={at ? [{ key: "here", lat: at.lat, lng: at.lng, r: 9, color: "#1F6FEB", title: `${at.lat}, ${at.lng}` }] : []} onPick={(p) => setV(`${p.lat.toFixed(6)}, ${p.lng.toFixed(6)}`)} /></div>}
    </div>
  );
}
