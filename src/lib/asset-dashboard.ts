/**
 * 电气设备仪表盘 (朱总 2026-12-25: "做一个详细的中策的电气设备仪表盘，放入门户中") — the arithmetic, nothing of the database.
 * One fact per machine of the customer (`AssetFact`); `summarize` turns the facts and the filters of the address into
 * every figure of the page, so the tiles, the bars and the list behind a bar can never disagree.
 *
 *   · category = what the equipment ledger calls the machine (SV servo, LV drive, MV drive, SS soft starter, DC drive,
 *     CTRL control units / panels / readers), else our own type;
 *   · rated power counts only where it is believable for its category (a servo written as 45 000 is watts, not kW):
 *     the rest are counted as "to check" and stay out of the totals and the bands;
 *   · lifecycle = the maker's stage as the ledger records it (active → growth → decline → end of sale);
 *   · a machine "in service with us" = it is on an order of ours that is not closed.
 */
export type AssetFact = { id: string; plant: string | null; loc: string | null; cat: string; kw: number | null; volt: string | null; stage: Stage; prio: 0 | 1 | 2 | 3; brand: string | null; series: string | null; plate: boolean; photo: boolean; load: string | null; open: boolean };
export type Stage = "ACTIVE" | "GROWTH" | "DECLINE" | "EOL" | "NONE";
export type DashFilter = { plant?: string; cat?: string; brand?: string; series?: string; stage?: string; loc?: string; kw?: string; volt?: string; prio?: string; open?: string; check?: string };
export const FILTER_KEYS = ["plant", "cat", "brand", "series", "stage", "loc", "kw", "volt", "prio", "open", "check"] as const;

export const LEDGER_CATS = ["SV", "LV", "MV", "SS", "DC"] as const;
/** What the ledger's own type code (or, without one, our type) is called on the board. */
export function categoryOf(ledgerType: string | null | undefined, ourType: string): string {
  const t = (ledgerType ?? "").trim().toUpperCase();
  if ((LEDGER_CATS as readonly string[]).includes(t)) return t;
  return t ? "CTRL" : ourType;
}
/** The highest rated power that is believable for a category, kW. Above it the figure is a typing slip (W for kW, a serial number in the wrong box). */
export const maxKw = (cat: string) => (cat === "SV" ? 400 : cat === "MV" ? 10_000 : cat === "DC" ? 3_000 : 1_000);
export function stageOf(text: string | null | undefined): Stage {
  const s = (text ?? "").trim();
  return s.startsWith("活跃") ? "ACTIVE" : s.startsWith("成长") ? "GROWTH" : s.startsWith("衰退") ? "DECLINE" : s.startsWith("退市") ? "EOL" : "NONE";
}
export const prioOf = (text: string | null | undefined): 0 | 1 | 2 | 3 => { const s = (text ?? "").trim(); return s.startsWith("一类") ? 1 : s.startsWith("二类") ? 2 : s.startsWith("三类") ? 3 : 0; };

/** Power bands as a drive shop speaks of them: the upper edge belongs to the band. */
export const KW_BANDS = [0.75, 3.7, 15, 55, 160, 400] as const;
export const bandOf = (kw: number) => { const i = KW_BANDS.findIndex((e) => kw <= e); return i < 0 ? KW_BANDS.length : i; };
export const bandLabel = (i: number) => (i === 0 ? `≤ ${KW_BANDS[0]}` : i === KW_BANDS.length ? `> ${KW_BANDS[i - 1]}` : `${KW_BANDS[i - 1]} – ${KW_BANDS[i]}`);
const believable = (f: AssetFact) => f.kw != null && f.kw > 0 && f.kw <= maxKw(f.cat);
const toCheck = (f: AssetFact) => f.kw != null && f.kw > maxKw(f.cat);

export function matches(f: AssetFact, q: DashFilter): boolean {
  return (!q.plant || (f.plant ?? "-") === q.plant) && (!q.cat || f.cat === q.cat) && (!q.brand || (f.brand ?? "-") === q.brand) && (!q.series || (f.series ?? "-") === q.series)
    && (!q.stage || f.stage === q.stage) && (!q.loc || (f.loc ?? "-") === q.loc) && (!q.volt || (f.volt ?? "-") === q.volt) && (!q.prio || String(f.prio) === q.prio)
    && (!q.kw || (believable(f) && String(bandOf(f.kw!)) === q.kw)) && (!q.open || f.open) && (!q.check || toCheck(f));
}
export type Row = { key: string; n: number; kw: number };
function tally(facts: AssetFact[], key: (f: AssetFact) => string | null, top?: number): Row[] {
  const m = new Map<string, Row>();
  for (const f of facts) { const k = key(f) ?? "-"; const r = m.get(k) ?? { key: k, n: 0, kw: 0 }; r.n++; if (believable(f)) r.kw += f.kw!; m.set(k, r); }
  const rows = [...m.values()].sort((a, b) => b.n - a.n || a.key.localeCompare(b.key));
  return top ? rows.slice(0, top) : rows;
}
export function summarize(all: AssetFact[], q: DashFilter) {
  const facts = all.filter((f) => matches(f, q));
  const withKw = facts.filter(believable);
  const bands = Array.from({ length: KW_BANDS.length + 1 }, (_, i) => ({ key: String(i), n: 0, kw: 0 }));
  for (const f of withKw) { const b = bands[bandOf(f.kw!)]; b.n++; b.kw += f.kw!; }
  const stages = (["ACTIVE", "GROWTH", "DECLINE", "EOL", "NONE"] as const).map((s) => ({ key: s as string, n: facts.filter((f) => f.stage === s).length, kw: 0 }));
  const aging = facts.filter((f) => f.stage === "EOL" || f.stage === "DECLINE");
  return {
    total: facts.length, all: all.length,
    kw: withKw.reduce((s, f) => s + f.kw!, 0), kwKnown: withKw.length, kwToCheck: facts.filter(toCheck).length,
    plants: new Set(facts.map((f) => f.plant).filter(Boolean)).size, lines: new Set(facts.map((f) => (f.loc ? `${f.plant}|${f.loc}` : null)).filter(Boolean)).size,
    open: facts.filter((f) => f.open).length, critical: facts.filter((f) => f.prio === 1).length, aging: aging.length,
    byPlant: tally(facts, (f) => f.plant), byCat: tally(facts, (f) => f.cat), byBrand: tally(facts, (f) => f.brand, 12), bySeries: tally(facts, (f) => f.series, 12),
    byVolt: tally(facts.filter((f) => f.volt), (f) => f.volt, 8), byLine: tally(facts.filter((f) => f.loc), (f) => f.loc, 15), byLoad: tally(facts.filter((f) => f.load), (f) => f.load, 10),
    bands, stages, agingSeries: tally(aging, (f) => f.series, 10), criticalByPlant: tally(facts.filter((f) => f.prio === 1), (f) => f.plant),
    // 台账完整度: how much of the ledger is confirmed against the machine itself
    plate: facts.filter((f) => f.plate).length, photo: facts.filter((f) => f.photo).length, staged: facts.filter((f) => f.stage !== "NONE").length, placed: facts.filter((f) => f.loc).length,
    ids: facts.map((f) => f.id),
  };
}
export type Summary = ReturnType<typeof summarize>;

/**
 * 看比例用饼图，看对比用柱状图 (朱总 2026-12-25: "不要一种图形走到底，要用最合适的。例如按品牌分布，那肯定用饼图").
 * The dimensions that split the whole — plant, category, maker, lifecycle, voltage — are read as shares.
 * A share chart keeps its own filter off (`facet`), so choosing a slice marks it among the others instead of leaving a
 * one-slice pie; the biggest parts are named, "not recorded" stays its own grey slice and the tail is folded into one
 * "other" (`shares`); and a colour belongs to the part, not to its rank in the present view (`slotsOf`), so narrowing
 * the board does not repaint the parts that remain.
 */
export const FACETS = { plant: (f: AssetFact) => f.plant, cat: (f: AssetFact) => f.cat, brand: (f: AssetFact) => f.brand, stage: (f: AssetFact) => f.stage as string, volt: (f: AssetFact) => f.volt } as const;
export type FacetKey = keyof typeof FACETS;
export const facet = (all: AssetFact[], q: DashFilter, key: FacetKey): Row[] => tally(all.filter((f) => matches(f, { ...q, [key]: undefined })), FACETS[key]);
export const OTHER = "__other";
export type Part = Row & { share: number; from: number; to: number };
/** The parts of one whole in drawing order: named parts largest first (at most `top`), then "not recorded" (key "-"), then the folded tail. `from`/`to` are fractions of the turn. */
export function shares(rows: Row[], top = 7): Part[] {
  const total = rows.reduce((s, r) => s + r.n, 0);
  if (!total) return [];
  const named = rows.filter((r) => r.key !== "-"), none = rows.find((r) => r.key === "-"), tail = named.slice(top);
  const list = [...named.slice(0, top), ...(none ? [none] : []), ...(tail.length ? [{ key: OTHER, n: tail.reduce((s, r) => s + r.n, 0), kw: tail.reduce((s, r) => s + r.kw, 0) }] : [])];
  let at = 0;
  return list.map((r) => { const share = r.n / total, part = { ...r, share, from: at, to: at + share }; at += share; return part; });
}
/** Which colour slot each shown part wears: its place in the whole ledger's ranking if that is one of the `slots`, else the first slot nobody shown is using. "-" and the tail get none (grey). */
export function slotsOf(ranking: Row[], shown: string[], slots = 8): Map<string, number> {
  const home = new Map(ranking.filter((r) => r.key !== "-").slice(0, slots).map((r, i) => [r.key, i]));
  const out = new Map<string, number>(), named = shown.filter((k) => k !== "-" && k !== OTHER);
  for (const k of named) if (home.has(k)) out.set(k, home.get(k)!);
  const free = Array.from({ length: slots }, (_, i) => i).filter((i) => ![...out.values()].includes(i));
  for (const k of named) if (!out.has(k) && free.length) out.set(k, free.shift()!);
  return out;
}
/** A ring segment between two fractions of the turn (0 = twelve o'clock, clockwise), as an SVG path. A whole ring is drawn as two halves. */
export function ringPath(cx: number, cy: number, r0: number, r1: number, from: number, to: number): string {
  if (to - from >= 0.9999) return ringPath(cx, cy, r0, r1, from, from + 0.5) + " " + ringPath(cx, cy, r0, r1, from + 0.5, from + 1);
  const pt = (r: number, t: number) => { const a = 2 * Math.PI * t - Math.PI / 2; return `${(cx + r * Math.cos(a)).toFixed(2)} ${(cy + r * Math.sin(a)).toFixed(2)}`; };
  const big = to - from > 0.5 ? 1 : 0;
  return `M${pt(r1, from)} A${r1} ${r1} 0 ${big} 1 ${pt(r1, to)} L${pt(r0, to)} A${r0} ${r0} 0 ${big} 0 ${pt(r0, from)} Z`;
}
/** The address of the board (or of the list) with one filter set, changed or taken off. */
export function withFilter(base: string, q: DashFilter, patch: DashFilter): string {
  const next: Record<string, string> = {};
  for (const k of FILTER_KEYS) { const v = k in patch ? patch[k] : q[k]; if (v) next[k] = v; }
  const s = new URLSearchParams(next).toString();
  return s ? `${base}?${s}` : base;
}
export const readFilter = (sp: Record<string, string | string[] | undefined>): DashFilter => Object.fromEntries(FILTER_KEYS.map((k) => [k, typeof sp[k] === "string" ? (sp[k] as string).slice(0, 120) : undefined]).filter(([, v]) => v)) as DashFilter;
