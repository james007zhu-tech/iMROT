/**
 * 客户地图 (开发说明 §13): where a site is. Pure helpers — reading a pasted map link, the centre of a province named in an
 * address (the fallback when nobody has set the point: drawn hollow), and the Web-Mercator arithmetic of the tile map.
 */
export type LatLng = { lat: number; lng: number };
const ok = (lat: number, lng: number): LatLng | null => (Number.isFinite(lat) && Number.isFinite(lng) && Math.abs(lat) <= 85 && Math.abs(lng) <= 180 && !(lat === 0 && lng === 0) ? { lat: Math.round(lat * 1e6) / 1e6, lng: Math.round(lng * 1e6) / 1e6 } : null);

/**
 * The point in a pasted Google-Maps link or a typed "lat, lng". The pin of a place (`!3d…!4d…`) wins over the centre of
 * the view (`@…`). A short link (maps.app.goo.gl) carries no coordinates: null — the caller follows it first.
 */
export function parseMapLink(text: string | null | undefined): LatLng | null {
  const t = (text ?? "").trim();
  if (!t) return null;
  const n = "(-?\\d{1,3}(?:\\.\\d+)?)";
  for (const re of [new RegExp(`!3d${n}!4d${n}`), new RegExp(`[?&](?:q|query|ll|destination|center)=(?:loc:)?${n}(?:,|%2C)\\s*${n}`, "i"), new RegExp(`@${n},${n}`), new RegExp(`/(?:place|search)/${n},\\s*\\+?${n}`), new RegExp(`^${n}\\s*[,，\\s]\\s*${n}$`)]) {
    const m = re.exec(t);
    if (m) { const p = ok(Number(m[1]), Number(m[2])); if (p) return p; }
  }
  return null;
}
export const isShortMapLink = (t: string) => /^https?:\/\/(maps\.app\.goo\.gl|goo\.gl\/maps|g\.co\/kgs|maps\.google\.[a-z.]+\/\?cid=)/i.test(t.trim());

/** Province centres (the capital district) for the provinces our customers sit in — matched in English, Thai or Chinese address text. */
const PROVINCES: { names: string[]; lat: number; lng: number }[] = [
  { names: ["rayong", "ระยอง", "罗勇"], lat: 12.6814, lng: 101.2816 },
  { names: ["chonburi", "chon buri", "ชลบุรี", "春武里"], lat: 13.3611, lng: 100.9847 },
  { names: ["chachoengsao", "ฉะเชิงเทรา", "北柳"], lat: 13.6904, lng: 101.0779 },
  { names: ["samut prakan", "samutprakan", "สมุทรปราการ", "北榄"], lat: 13.5991, lng: 100.5998 },
  { names: ["samut sakhon", "samutsakhon", "สมุทรสาคร", "龙仔厝"], lat: 13.5475, lng: 100.2744 },
  { names: ["pathum thani", "pathumthani", "ปทุมธานี", "巴吞他尼"], lat: 14.0208, lng: 100.5250 },
  { names: ["nonthaburi", "นนทบุรี", "暖武里"], lat: 13.8591, lng: 100.5217 },
  { names: ["ayutthaya", "อยุธยา", "大城"], lat: 14.3532, lng: 100.5689 },
  { names: ["prachinburi", "prachin buri", "ปราจีนบุรี", "巴真"], lat: 14.0509, lng: 101.3717 },
  { names: ["saraburi", "สระบุรี", "北标"], lat: 14.5289, lng: 100.9101 },
  { names: ["nakhon ratchasima", "korat", "นครราชสีมา", "呵叻"], lat: 14.9799, lng: 102.0978 },
  { names: ["nakhon pathom", "นครปฐม", "佛统"], lat: 13.8199, lng: 100.0622 },
  { names: ["ratchaburi", "ราชบุรี", "叻丕"], lat: 13.5283, lng: 99.8134 },
  { names: ["songkhla", "สงขลา", "宋卡"], lat: 7.1898, lng: 100.5951 },
  { names: ["lamphun", "ลำพูน", "南奔"], lat: 18.5745, lng: 99.0087 },
  { names: ["chiang mai", "เชียงใหม่", "清迈"], lat: 18.7883, lng: 98.9853 },
  { names: ["bangkok", "กรุงเทพ", "曼谷"], lat: 13.7563, lng: 100.5018 },
];
export function provinceCentre(address: string | null | undefined): (LatLng & { province: string }) | null {
  const t = (address ?? "").toLowerCase();
  if (!t.trim()) return null;
  // the province stands at the end of an address: the last one named wins over a road or district that carries another's name
  let best: { at: number; p: (typeof PROVINCES)[number] } | null = null;
  for (const p of PROVINCES) for (const n of p.names) { const at = t.lastIndexOf(n); if (at >= 0 && (!best || at > best.at)) best = { at, p }; }
  return best ? { lat: best.p.lat, lng: best.p.lng, province: best.p.names[0] } : null;
}

/** HIGH / MEDIUM / CONFIRMED are drawn solid; LOW and a province centre hollow; NONE not at all. */
export const CONFIDENCES = ["HIGH", "MEDIUM", "LOW", "NONE", "CONFIRMED"] as const;
export const confidenceOf = (v: string | null | undefined): (typeof CONFIDENCES)[number] | null => { const t = (v ?? "").trim().toUpperCase(); const map: Record<string, (typeof CONFIDENCES)[number]> = { 高: "HIGH", HIGH: "HIGH", 中: "MEDIUM", MEDIUM: "MEDIUM", 低: "LOW", LOW: "LOW", 无: "NONE", NONE: "NONE", 人工确认: "CONFIRMED", CONFIRMED: "CONFIRMED" }; return map[t] ?? null; };
export const isHollow = (confidence: string | null | undefined) => confidence === "LOW" || confidence === "PROVINCE";

/** Web Mercator: a point in "world pixels" at a zoom (256-pixel tiles). */
export function project(p: LatLng, zoom: number): { x: number; y: number } {
  const n = 256 * 2 ** zoom, s = Math.sin((p.lat * Math.PI) / 180);
  return { x: ((p.lng + 180) / 360) * n, y: (0.5 - Math.log((1 + s) / (1 - s)) / (4 * Math.PI)) * n };
}
export function unproject(x: number, y: number, zoom: number): LatLng {
  const n = 256 * 2 ** zoom;
  return { lng: (x / n) * 360 - 180, lat: (Math.atan(Math.sinh(Math.PI * (1 - (2 * y) / n))) * 180) / Math.PI };
}
/** The view that shows every point in a box of w × h pixels (with a margin), never closer than `max`. */
export function fitView(points: LatLng[], w: number, h: number, max = 13): { centre: LatLng; zoom: number } {
  if (!points.length) return { centre: { lat: 13.2, lng: 101.1 }, zoom: 8 }; // the Eastern Seaboard
  const lats = points.map((p) => p.lat), lngs = points.map((p) => p.lng);
  const box = { n: Math.max(...lats), s: Math.min(...lats), e: Math.max(...lngs), w: Math.min(...lngs) };
  const centre = { lat: (box.n + box.s) / 2, lng: (box.e + box.w) / 2 };
  for (let z = max; z >= 3; z--) { const a = project({ lat: box.n, lng: box.w }, z), b = project({ lat: box.s, lng: box.e }, z); if (b.x - a.x <= w - 80 && b.y - a.y <= h - 80) return { centre, zoom: z }; }
  return { centre, zoom: 3 };
}

/** The rows of the coordinates table (cth, lat, lng, source, confidence, note …), read from CSV text. */
export function parseCoordsCsv(text: string): { rows: { cth: string; lat: number | null; lng: number | null; source: string | null; confidence: (typeof CONFIDENCES)[number] }[]; bad: number[] } {
  const lines = text.replace(/^\uFEFF/, "").split(/\r?\n/).filter((l) => l.trim());
  const cells = (l: string) => { const out: string[] = []; let cur = "", q = false; for (let i = 0; i < l.length; i++) { const ch = l[i]; if (q) { if (ch === '"' && l[i + 1] === '"') { cur += '"'; i++; } else if (ch === '"') q = false; else cur += ch; } else if (ch === '"') q = true; else if (ch === ",") { out.push(cur.trim()); cur = ""; } else cur += ch; } out.push(cur.trim()); return out; };
  if (!lines.length) return { rows: [], bad: [] };
  const head = cells(lines[0]).map((h) => h.toLowerCase()), at = (n: string) => head.indexOf(n);
  const c = { cth: at("cth"), lat: at("lat"), lng: at("lng"), source: at("source"), confidence: at("confidence"), note: at("note") };
  if (c.cth < 0 || c.lat < 0 || c.lng < 0) return { rows: [], bad: [1] };
  const rows: ReturnType<typeof parseCoordsCsv>["rows"] = [], bad: number[] = [];
  lines.slice(1).forEach((l, i) => {
    const v = cells(l), cth = v[c.cth], conf = c.confidence >= 0 ? confidenceOf(v[c.confidence]) : "MEDIUM";
    const has = v[c.lat] !== "" && v[c.lng] !== "", p = has ? ok(Number(v[c.lat]), Number(v[c.lng])) : null;
    if (!cth || !conf || (has && !p) || (!has && conf !== "NONE")) { bad.push(i + 2); return; }
    rows.push({ cth, lat: conf === "NONE" ? null : p!.lat, lng: conf === "NONE" ? null : p!.lng, source: [c.source >= 0 ? v[c.source] : "", c.note >= 0 ? v[c.note] : ""].filter(Boolean).join(" · ").slice(0, 300) || null, confidence: conf });
  });
  return { rows, bad };
}
