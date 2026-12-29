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
  /** 做了动平衡 */ balanced?: boolean; /** older records: the figures as one line of words (asked this way until 2026-12-29) */ balance?: string;
  /** 动平衡是一组数据 (朱总 2026-12-29) */ bal?: Balance;
};
/**
 * 动平衡报告的一组数据 (朱总 2026-12-29: "动平衡不是只有 1 个数，而是一组数据，模版要改专业"), as a balancing machine prints
 * it and ISO 21940-11 (the former ISO 1940-1) reads it: the balance quality grade G, the rotor and its speeds, and for
 * each correction plane the unbalance before and after (g·mm) with its angle. What is permitted is not typed — it
 * follows from G, the rotor's mass and its service speed: U_per = 9549 · G · m / n (g·mm), shared by the planes.
 */
export type Balance = {
  /** 平衡品质等级 G (mm/s): 1, 2.5, 6.3, 16 … */ grade?: number;
  /** 转子重量 kg */ mass?: number;
  /** 额定（工作）转速 r/min — what the permitted unbalance is worked out at */ ratedSpeed?: number;
  /** 平衡转速 r/min — the speed it was balanced at */ speed?: number;
  /** 校正面数: 1 (a narrow rotor — a fan, a pulley) or 2 */ planes?: 1 | 2;
  /** 校正面 1（驱动端）: 初始 / 剩余不平衡量 g·mm, 相位角 ° */ p1Initial?: number; p1Residual?: number; p1Angle?: number;
  /** 校正面 2（非驱动端） */ p2Initial?: number; p2Residual?: number; p2Angle?: number;
};
export const BALANCE_GRADES = [1, 2.5, 6.3, 16, 40] as const;
/** Form field → key of `Balance` (the same names on the partner's form, on our acceptance and in a tool's `measures`). */
export const BALANCE_FIELDS = { balGrade: "grade", balMass: "mass", balRated: "ratedSpeed", balSpeed: "speed", balP1i: "p1Initial", balP1r: "p1Residual", balP1a: "p1Angle", balP2i: "p2Initial", balP2r: "p2Residual", balP2a: "p2Angle" } as const;
const round1 = (n: number) => Math.round(n * 10) / 10;
/** Permitted residual unbalance, g·mm: the whole rotor and each correction plane — null until G, mass and service speed are known. */
export function balancePermitted(b: Balance | null | undefined): { total: number; perPlane: number } | null {
  const g = Number(b?.grade), m = Number(b?.mass), n = Number(b?.ratedSpeed);
  if (!(g > 0 && m > 0 && n > 0)) return null;
  const total = (9549 * g * m) / n;
  return { total: round1(total), perPlane: round1(total / (b?.planes === 1 ? 1 : 2)) };
}
/** Within what is permitted? Each plane's residual against its share — null until the figures are complete. */
export function balanceVerdict(b: Balance | null | undefined): { ok: boolean; planes: { plane: 1 | 2; residual: number; permitted: number; ok: boolean }[] } | null {
  const per = balancePermitted(b);
  if (!per || balanceGaps(b).length) return null;
  const planes = ([1, 2] as const).filter((p) => p === 1 || b?.planes !== 1).map((p) => { const residual = Number(p === 1 ? b!.p1Residual : b!.p2Residual); return { plane: p, residual, permitted: per.perPlane, ok: residual <= per.perPlane + 1e-9 }; });
  return { ok: planes.every((p) => p.ok), planes };
}
/** The record on one line, in signs every language reads: grade, rotor, speeds, what is permitted a plane, each plane before → after with its angle and ✓ / ✗. */
export function balanceSummary(b: Balance | null | undefined): string {
  if (!b) return "";
  const per = balancePermitted(b), v = balanceVerdict(b);
  const plane = (p: 1 | 2) => { const i = p === 1 ? b.p1Initial : b.p2Initial, r = p === 1 ? b.p1Residual : b.p2Residual, a = p === 1 ? b.p1Angle : b.p2Angle;
    if (r == null && i == null) return "";
    const ok = v?.planes.find((x) => x.plane === p)?.ok;
    return `P${p} ${i != null ? `${i} → ` : ""}${r ?? "?"} g·mm${a != null ? ` ∠${a}°` : ""}${ok == null ? "" : ok ? " ✓" : " ✗"}`; };
  return [b.grade ? `G ${b.grade}` : "", b.mass ? `${b.mass} kg` : "", b.ratedSpeed ? `n ${b.ratedSpeed} r/min` : "", b.speed ? `bal. ${b.speed} r/min` : "", per ? `U ≤ ${per.perPlane} g·mm${b.planes === 1 ? "" : " / plane"}` : "", plane(1), b.planes === 1 ? "" : plane(2)].filter(Boolean).join(" · ");
}
/** What a balancing record still lacks, by form field: the grade, the rotor, both speeds and the residual of every plane. Before / angle may be left out. */
export function balanceGaps(b: Balance | null | undefined): string[] {
  const x = b ?? {}, out: string[] = [];
  const need: [string, unknown][] = [["balGrade", x.grade], ["balMass", x.mass], ["balRated", x.ratedSpeed], ["balSpeed", x.speed], ["balP1r", x.p1Residual], ...(x.planes === 1 ? [] : [["balP2r", x.p2Residual] as [string, unknown]])];
  for (const [k, v] of need) if (!(Number(v) > 0) && !(/^balP\dr$/.test(k) && v === 0)) out.push(k);
  return out;
}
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
  if (out.balanced) {
    // a residual or an angle of exactly 0 is a figure; everything else must be above 0; an angle is 0–360
    const zeroOk = (k: string) => { const v = t(k).replace(/,/g, ""), n = Number(v); return v !== "" && Number.isFinite(n) && n >= 0 ? n : undefined; };
    const bal: Balance = {};
    for (const [field, key] of Object.entries(BALANCE_FIELDS)) {
      const n = /Residual$|Angle$/.test(key) ? zeroOk(field) : num(get(field));
      if (n != null && !(key.endsWith("Angle") && n > 360)) (bal as Record<string, number>)[key] = n;
    }
    if (t("balPlanes") === "1") bal.planes = 1; else if (Object.keys(bal).length || t("balPlanes") === "2") bal.planes = 2;
    if (Object.keys(bal).length) out.bal = bal;
  }
  return JSON.parse(JSON.stringify(out));
}
/** What is still missing, by field. `who`: the partner reporting 完成, or our own acceptance (which also looks at the outside). */
export function measureGaps(assetType: string | null | undefined, m: Measures | null | undefined, who: "PARTNER" | "US"): string[] {
  const x = m ?? {}, out: string[] = [];
  if (who === "US" && !x.appearance) out.push("appearance");
  if (who === "US" && x.appearance === "NG" && !x.appearanceNote) out.push("appearanceNote");
  if (needsWinding(assetType)) { for (const k of ["insulation", "rUV", "rVW", "rWU"] as const) if (!(Number(x[k]) > 0)) out.push(k); }
  // 动平衡是一组数据 (朱总 2026-12-29): one line of words no longer does — the grade, the rotor, the speeds and each plane's residual
  if (x.balanced) out.push(...balanceGaps(x.bal));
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
