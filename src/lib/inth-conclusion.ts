/**
 * 检测单的结论由系统先写好 (朱总 2026-12-28: "检测单的结论是需要的，但是应该由系统生成，而不是由工程师完全填写；他可以修改，
 * 但是你要为他先写好一段"). The conclusion is put together from what the engineer has already written on the same form —
 * findings, cause, what is to be done, the parts needed — so nothing is asked twice. Pure: the form writes it while the
 * engineer has not touched the field, the server writes it when an issued report arrives without one.
 */
export type ConclusionParts = { findings?: string | null; cause?: string | null; plan?: string | null; parts?: string[] };
type Lang = "zh" | "en" | "th";
const W: Record<Lang, { found: string; cause: string; plan: string; parts: string; stop: string; join: string }> = {
  zh: { found: "检测结论：", cause: "原因判断：", plan: "处理：", parts: "需要备件：", stop: "。", join: "、" },
  en: { found: "Conclusion: ", cause: "Probable cause: ", plan: "Action: ", parts: "Parts needed: ", stop: ". ", join: ", " },
  th: { found: "สรุปผลการตรวจ: ", cause: "สาเหตุที่เป็นไปได้: ", plan: "การดำเนินการ: ", parts: "อะไหล่ที่ต้องใช้: ", stop: " ", join: ", " },
};
/** one sentence of the person's own words: lines joined, the closing full stop of any script taken off */
const tidy = (s?: string | null) => (s ?? "").split(/\r?\n/).map((x) => x.trim()).filter(Boolean).join("；").replace(/[\s。.；;，,]+$/u, "");

export function draftConclusion(p: ConclusionParts, lang: Lang = "zh"): string {
  const w = W[lang] ?? W.zh, out: string[] = [];
  const f = tidy(p.findings), c = tidy(p.cause), a = tidy(p.plan), parts = (p.parts ?? []).map((x) => x.trim()).filter(Boolean);
  if (f) out.push(w.found + f);
  if (c) out.push(w.cause + c);
  if (a) out.push(w.plan + a);
  if (parts.length) out.push(w.parts + [...new Set(parts)].slice(0, 8).join(w.join));
  return out.map((x) => x + w.stop).join("").trim().slice(0, 900);
}

/** the language a person wrote in, by its script: Thai letters → th, Chinese characters → zh, else en */
export const langOf = (text: string): Lang => (/[\u0E00-\u0E7F]/.test(text) ? "th" : /[\u4E00-\u9FFF]/.test(text) ? "zh" : "en");
