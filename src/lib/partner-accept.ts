/**
 * 合作维修的完工数据和我方验收 (朱总 2026-12-28: "不要指望供应商写进度，他们只需要知道订单生效和提交维修完成就可以了，维修完成必须要有
 * 验收报告里对应的几项数据，否则不能完成。电机维修必须要有接线柱之间的阻值，做了动平衡则必须要有数据，电机必须带电运行有视频" ·
 * "我方要验收，验收表单上要有基本技术参数的数据，例如外观、绝缘、电阻等；也要同样有物流信息和验收人员的签字，记录好时间").
 * Pure: which figures a machine of a kind needs, read from a form, and what is still missing. The same figures are asked
 * of the partner when it reports 完成 and of our own acceptance — ours start from the partner's.
 */
export type Measures = {
  /** 外观 — ours only */ appearance?: "OK" | "NG"; appearanceNote?: string;
  /** 绝缘电阻, MΩ */ insulation?: number;
  /** 接线柱之间的阻值, Ω: U–V, V–W, W–U */ rUV?: number; rVW?: number; rWU?: number;
  /** 做了动平衡 */ balanced?: boolean; /** its figures as measured (grade, residual unbalance, speed) */ balance?: string;
};
export type Logistics = { carrier?: string; by?: string; at?: string };
/** Machines whose repair is proved by winding figures: motors. */
export const needsWinding = (assetType: string | null | undefined) => assetType === "MOTOR";

const num = (v: unknown) => { const n = typeof v === "number" ? v : Number(String(v ?? "").replace(/,/g, "").trim()); return String(v ?? "").trim() !== "" && Number.isFinite(n) && n > 0 ? n : undefined; };
/** Read the figures from a form (`get` returns the field's text) — field names are the keys of `Measures`. */
export function readMeasures(get: (k: string) => string | undefined | null): Measures {
  const t = (k: string) => (get(k) ?? "").trim(), ap = t("appearance").toUpperCase();
  const out: Measures = { insulation: num(get("insulation")), rUV: num(get("rUV")), rVW: num(get("rVW")), rWU: num(get("rWU")) };
  if (ap === "OK" || ap === "NG") out.appearance = ap;
  if (t("appearanceNote")) out.appearanceNote = t("appearanceNote").slice(0, 200);
  if (["1", "on", "true", "yes"].includes(t("balanced").toLowerCase())) out.balanced = true;
  if (t("balance")) out.balance = t("balance").slice(0, 200);
  return JSON.parse(JSON.stringify(out));
}
/** What is still missing, by field. `who`: the partner reporting 完成, or our own acceptance (which also looks at the outside). */
export function measureGaps(assetType: string | null | undefined, m: Measures | null | undefined, who: "PARTNER" | "US"): string[] {
  const x = m ?? {}, out: string[] = [];
  if (who === "US" && !x.appearance) out.push("appearance");
  if (who === "US" && x.appearance === "NG" && !x.appearanceNote) out.push("appearanceNote");
  if (needsWinding(assetType)) { for (const k of ["insulation", "rUV", "rVW", "rWU"] as const) if (!(Number(x[k]) > 0)) out.push(k); }
  if (x.balanced && !x.balance?.trim()) out.push("balance");
  return out;
}
/** How far the three winding resistances lie apart, in percent of their mean — null until all three are there. */
export function windingSpread(m: Measures | null | undefined): number | null {
  const v = [m?.rUV, m?.rVW, m?.rWU].map(Number);
  if (!v.every((n) => n > 0)) return null;
  const mean = (v[0] + v[1] + v[2]) / 3;
  return Math.round(((Math.max(...v) - Math.min(...v)) / mean) * 1000) / 10;
}
/** What our acceptance still lacks about the trip back: how it came, who brought it, when. */
export function logisticsGaps(l: Logistics | null | undefined): string[] {
  const out: string[] = [];
  if (!l?.carrier?.trim()) out.push("carrier");
  if (!l?.by?.trim()) out.push("by");
  if (!l?.at || Number.isNaN(new Date(l.at).getTime())) out.push("at");
  return out;
}
/** 换下来的旧件: one a line, as typed. */
export const oldPartsOf = (text: string | null | undefined) => (text ?? "").split(/\r?\n/).map((x) => x.trim()).filter(Boolean).slice(0, 20).map((x) => x.slice(0, 120));
