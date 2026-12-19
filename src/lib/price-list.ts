/**
 * 合作伙伴价目表 (开发说明 §12, 朱总 2026-12-19: "电机表价做成我们的成本表格…通过多选勾选来直接选择维修内容").
 * Pure rules shared by the server, the portal form and the tests:
 *   · a price is taken only where the list has that exact specification — never the nearest one. A power, a frame
 *     size, a series (YE2, YE3 …) or a bearing the list does not carry is "not in the list": that item is priced by hand;
 *   · 重绕: by rated power and poles. 2-pole and 4-pole machines use the list's 4P column (its heading reads
 *     1450–2800 RPM), 6-pole its 6P column; more than 6 poles, DC, high-voltage and special machines are quoted by hand;
 *   · 轴承: by its type as printed; 风叶 / 接线柱 / 接线盒 / 风罩 / 端盖: by frame size and series (Y / Y2);
 *   · 运费: per trip, once for the whole PRTH, shared equally by its machines.
 */
export type PriceItem = { group: string; name: string; keyType: string; keyValue: string; poles?: string | null; frameSeries?: string | null; /** the rating in HP as the list writes it ("10HP"), for a plate that reads in HP */ hp?: string | null; unit: string; price: number; note?: string | null };
export const ITEM_GROUPS = ["rewind", "bearing", "fan", "terminal_post", "terminal_box", "fan_cover", "end_cover", "freight"] as const;
export type ItemGroup = (typeof ITEM_GROUPS)[number];
/** What a partner may tick for one machine. The two bearings and the two end covers are ticked each on their own. */
export const REPAIR_CHOICES = ["rewind", "bearing_de", "bearing_nde", "fan", "terminal_post", "terminal_box", "fan_cover", "end_cover_de", "end_cover_nde"] as const;
export type RepairChoice = (typeof REPAIR_CHOICES)[number];
export const groupOf = (c: RepairChoice): ItemGroup => (c.startsWith("bearing") ? "bearing" : c.startsWith("end_cover") ? "end_cover" : (c as ItemGroup));
/** What the customer's quotation says for each choice — never the partner, the list or a price. */
export const CHOICE_TEXT: Record<RepairChoice, { en: string; th: string }> = {
  rewind: { en: "stator rewinding", th: "พันขดลวดใหม่" }, bearing_de: { en: "drive-end bearing replacement", th: "เปลี่ยนลูกปืนด้านขับ" }, bearing_nde: { en: "non-drive-end bearing replacement", th: "เปลี่ยนลูกปืนด้านท้าย" },
  fan: { en: "cooling fan replacement", th: "เปลี่ยนใบพัดระบายความร้อน" }, terminal_post: { en: "terminal posts replacement", th: "เปลี่ยนเสาต่อสาย" }, terminal_box: { en: "terminal box replacement", th: "เปลี่ยนกล่องต่อสาย" },
  fan_cover: { en: "fan cover replacement", th: "เปลี่ยนฝาครอบใบพัด" }, end_cover_de: { en: "drive-end cover replacement", th: "เปลี่ยนฝาครอบด้านขับ" }, end_cover_nde: { en: "non-drive-end cover replacement", th: "เปลี่ยนฝาครอบด้านท้าย" },
};

export type MotorSpec = { powerKw?: number | null; /** the plate's HP, when it was read in HP */ hp?: number | null; rpm?: number | null; frame?: string | null; bearingDe?: string | null; bearingNde?: string | null; /** DC, high-voltage, submersible, geared, crane … — the list's own exclusions */ special?: boolean };

export const HP_TO_KW = 0.7457;
/** the usual rated powers of AC motors, kW */
const STANDARD_KW = [0.18, 0.25, 0.37, 0.55, 0.75, 1.1, 1.5, 2.2, 3, 3.7, 4, 5.5, 7.5, 11, 15, 18.5, 22, 30, 37, 45, 55, 75, 90, 110, 132, 160, 200, 250, 315, 355, 400];
/** "10HP" / "10 hp" → kW rounded to the usual plate figure (two decimals); a number is taken as kW. */
/** The HP figure of a rating typed in HP ("10HP" → 10); null when it was typed in kW. */
export const hpOf = (v: string | null | undefined): number | null => { const m = /^\s*([\d.,]+)\s*hp\s*$/i.exec(v ?? ""); const n = m ? Number(m[1].replace(",", ".")) : NaN; return n > 0 ? n : null; };
export function powerKw(v: string | number | null | undefined): number | null {
  if (v == null || v === "") return null;
  if (typeof v === "number") return Number.isFinite(v) && v > 0 ? v : null;
  const m = /^\s*([\d.,]+)\s*(hp|kw)?\s*$/i.exec(v);
  if (!m) return null;
  const n = Number(m[1].replace(",", "."));
  if (!Number.isFinite(n) || n <= 0) return null;
  if (m[2]?.toLowerCase() !== "hp") return n;
  // a plate in HP names a standard rating: 10 HP is the 7.5 kW motor, 25 HP the 18.5 kW one — within 3 % it is that rating
  const kw = n * HP_TO_KW, std = STANDARD_KW.find((x) => Math.abs(x - kw) / x <= 0.03);
  return std ?? Math.round(kw * 100) / 100;
}
/** Poles from the rated speed (50 Hz): ≈2800–3000 → 2, ≈1400–1500 → 4, ≈900–1000 → 6, slower → 8 and more. */
export function polesOf(rpm: number | null | undefined): 2 | 4 | 6 | 8 | null {
  if (!rpm || !Number.isFinite(rpm) || rpm <= 0) return null;
  if (rpm >= 2600) return 2;
  if (rpm >= 1300) return 4;
  if (rpm >= 850) return 6;
  return 8;
}
/** The column of the list a machine's rewinding is read from, or null when the list does not price it. */
export const rewindColumn = (poles: number | null): "4P" | "6P" | null => (poles === 2 || poles === 4 ? "4P" : poles === 6 ? "6P" : null);
/** "Y2-132M" → { series: "Y2", size: "132" }; "Y160L-4" → Y / 160; "YE3-132S" → YE3 / 132 (a series the list may not carry). */
export function frameOf(v: string | null | undefined): { series: string; size: string } | null {
  // the digit of a series (Y2, YE3) is told from the frame size by the dash after it: "Y2-132M" is Y2 / 132, "Y132S-4" is Y / 132
  const m = /^(Y[A-Z]*(?:\d(?=-))?)-?(\d{2,3})/i.exec((v ?? "").replace(/\s+/g, ""));
  return m ? { series: m[1].toUpperCase(), size: m[2] } : null;
}
const norm = (s: string) => s.toUpperCase().replace(/[\s\-_/.]/g, "");

export type Priced = { choice: RepairChoice; group: ItemGroup; key: string; price: number | null; /** why the list gives no price: the specification is missing on the form, or not in the list */ why?: "NO_SPEC" | "NOT_LISTED" | "SPECIAL" };

/** The list's price for one ticked item of one machine — or why there is none. */
export function priceOf(list: PriceItem[], spec: MotorSpec, choice: RepairChoice): Priced {
  const group = groupOf(choice);
  const none = (key: string, why: Priced["why"]): Priced => ({ choice, group, key, price: null, why });
  if (group === "rewind") {
    if (spec.special) return none("", "SPECIAL");
    const kw = spec.powerKw ?? null, poles = polesOf(spec.rpm);
    if (!kw || !poles) return none(kw ? `${kw} kW` : "", "NO_SPEC");
    const col = rewindColumn(poles);
    if (!col) return none(`${kw} kW · ${poles}P`, "SPECIAL");
    // a plate in HP is looked up by the list's own HP column first (125 HP is the list's 90 kW row); two rows with the same HP → by kW
    const byHp = spec.hp ? list.filter((i) => i.group === "rewind" && (i.poles ?? "").toUpperCase() === col && parseFloat(i.hp ?? "") === spec.hp) : [];
    const hit = byHp.length === 1 ? byHp[0] : list.find((i) => i.group === "rewind" && Math.abs(Number(i.keyValue) - kw) < 1e-6 && (i.poles ?? "").toUpperCase() === col);
    if (hit && byHp.length === 1) return { choice, group, key: `${hit.keyValue} kW · ${poles}P`, price: hit.price };
    return hit ? { choice, group, key: `${kw} kW · ${poles}P`, price: hit.price } : none(`${kw} kW · ${poles}P`, "NOT_LISTED");
  }
  if (group === "bearing") {
    const model = (choice === "bearing_de" ? spec.bearingDe : spec.bearingNde)?.trim();
    if (!model) return none("", "NO_SPEC");
    // "6308 ZZ" and "ZZ6308" are the same bearing; a different seal or clearance (2RS, C3 …) is not
    const forms = new Set([norm(model), norm(model.replace(/^(\d{4})\s*-?\s*(ZZ)$/i, "$2$1"))]);
    const hit = list.find((i) => i.group === "bearing" && forms.has(norm(i.keyValue)));
    return hit ? { choice, group, key: hit.keyValue, price: hit.price } : none(model, "NOT_LISTED");
  }
  const f = frameOf(spec.frame);
  if (!f) return none("", "NO_SPEC");
  const hit = list.find((i) => i.group === group && i.keyValue === f.size && (i.frameSeries ?? "").toUpperCase() === f.series);
  return hit ? { choice, group, key: `${f.series}-${f.size}`, price: hit.price } : none(`${f.series}-${f.size}`, "NOT_LISTED");
}

export type TickedItem = { choice: RepairChoice | "other"; key?: string; label?: string; price: number; /** priced by hand: an item of 其他, or one the list does not carry — one of ours confirms it before it reaches the customer's quote */ manual: boolean };
/**
 * One machine's items as they are kept: every ticked choice at the list's price where the list has one, at the typed
 * price where it has none (then `manual`), plus the free "其他" rows (always `manual`, each with its wording).
 * Throws the name of the first thing missing — a tick with neither a list price nor a typed one, an 其他 row without words.
 */
export function tickedItems(list: PriceItem[], spec: MotorSpec, ticks: { choice: RepairChoice; typed?: number | null }[], others: { label?: string; price?: number | null }[] = []): TickedItem[] {
  const out: TickedItem[] = [];
  for (const t of ticks) {
    const p = priceOf(list, spec, t.choice);
    if (p.price != null) { out.push({ choice: t.choice, key: p.key, price: p.price, manual: false }); continue; }
    const typed = Number(t.typed);
    if (!(typed > 0)) throw new Error(`ITEM_NEEDS_PRICE:${t.choice}`);
    out.push({ choice: t.choice, key: p.key || undefined, price: Math.round(typed * 100) / 100, manual: true });
  }
  for (const o of others) {
    const label = o.label?.trim(), price = Number(o.price);
    if (!label && !(price > 0)) continue;
    if (!label) throw new Error("OTHER_NEEDS_WORDS");
    if (!(price > 0)) throw new Error("OTHER_NEEDS_PRICE");
    out.push({ choice: "other", label: label.slice(0, 120), price: Math.round(price * 100) / 100, manual: true });
  }
  return out;
}
export const itemsTotal = (items: TickedItem[]) => Math.round(items.reduce((s, i) => s + i.price, 0) * 100) / 100;
/** The trip's freight shared equally by the machines that are repaired; the last one takes the rounding. */
export function freightShares(freight: number, machines: number): number[] {
  if (!(freight > 0) || machines < 1) return Array.from({ length: Math.max(0, machines) }, () => 0);
  const each = Math.floor((freight / machines) * 100) / 100;
  return Array.from({ length: machines }, (_, i) => (i === machines - 1 ? Math.round((freight - each * (machines - 1)) * 100) / 100 : each));
}
/** The customer's wording for one machine: what will be done, nothing of who does it or what it costs us. */
export function scopeText(items: TickedItem[]): { en: string; th: string } {
  const en: string[] = [], th: string[] = [];
  for (const i of items) { if (i.choice === "other") { if (i.label) { en.push(i.label); th.push(i.label); } } else { en.push(CHOICE_TEXT[i.choice].en); th.push(CHOICE_TEXT[i.choice].th); } }
  return { en: en.length ? `Repair: ${en.join("; ")}` : "Repair", th: th.length ? `ซ่อม: ${th.join("; ")}` : "ค่าซ่อม" };
}

/** A price list as CSV (the columns of the hand-over file): rows that cannot be read are named, nothing is guessed. */
export function parsePriceCsv(text: string): { items: PriceItem[]; bad: number[] } {
  const rows = text.replace(/^\uFEFF/, "").split(/\r?\n/).filter((l) => l.trim());
  if (!rows.length) return { items: [], bad: [] };
  const cells = (l: string) => { const out: string[] = []; let cur = "", q = false; for (let i = 0; i < l.length; i++) { const ch = l[i]; if (q) { if (ch === '"' && l[i + 1] === '"') { cur += '"'; i++; } else if (ch === '"') q = false; else cur += ch; } else if (ch === '"') q = true; else if (ch === ",") { out.push(cur); cur = ""; } else cur += ch; } out.push(cur); return out.map((x) => x.trim()); };
  const head = cells(rows[0]).map((h) => h.toLowerCase());
  const at = (n: string) => head.indexOf(n);
  const col = { hp: at("hp"), group: at("item_group"), name: at("item_name_zh"), keyType: at("key_type"), keyValue: at("key_value"), poles: at("poles"), series: at("frame_series"), unit: at("unit"), price: at("price_thb_ex_vat") >= 0 ? at("price_thb_ex_vat") : at("price"), note: at("note") };
  if (col.group < 0 || col.keyValue < 0 || col.price < 0) return { items: [], bad: [1] };
  const items: PriceItem[] = [], bad: number[] = [];
  rows.slice(1).forEach((l, i) => {
    const c = cells(l), group = c[col.group], price = Number(c[col.price]);
    if (!(ITEM_GROUPS as readonly string[]).includes(group) || !c[col.keyValue] || !(price > 0)) { bad.push(i + 2); return; }
    items.push({ group, name: c[col.name] || group, keyType: c[col.keyType] || "", keyValue: c[col.keyValue], poles: c[col.poles] || null, frameSeries: c[col.series] || null, hp: col.hp >= 0 ? c[col.hp] || null : null, unit: c[col.unit] || "", price, note: col.note >= 0 ? c[col.note] || null : null });
  });
  return { items, bad };
}

/**
 * Rows of a list worth a second look with the partner (待核对) — never changed by us: the same specification twice, a
 * rewind price above the next size up in its column, two rewind sizes within 3 % of each other (one rating written twice).
 * Returns the indexes of those rows.
 */
export function oddRows(items: PriceItem[]): number[] {
  const odd = new Set<number>();
  const seen = new Map<string, number>();
  items.forEach((i, k) => { const key = [i.group, i.keyValue, i.poles ?? "", i.frameSeries ?? "", i.group === "freight" ? i.name : ""].join("|").toUpperCase(); const was = seen.get(key); if (was != null) { odd.add(was); odd.add(k); } else seen.set(key, k); });
  for (const col of new Set(items.filter((i) => i.group === "rewind").map((i) => (i.poles ?? "").toUpperCase()))) {
    const rows = items.map((i, k) => ({ i, k })).filter((x) => x.i.group === "rewind" && (x.i.poles ?? "").toUpperCase() === col).sort((a, b) => Number(a.i.keyValue) - Number(b.i.keyValue));
    rows.forEach((x, n) => { const next = rows[n + 1]; if (!next) return;
      if (x.i.price > next.i.price) odd.add(x.k);
      const a = Number(x.i.keyValue), b = Number(next.i.keyValue); if (a > 0 && (b - a) / a < 0.03) { odd.add(x.k); odd.add(next.k); } });
  }
  return [...odd].sort((a, b) => a - b);
}
