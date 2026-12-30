/**
 * 对外单据导出前的拦截 (朱总 2026-12-30, from the 硅基员工's list: "导出前拦截 … 内部「合作维修」字样", "导出前拦截占位符").
 * A paper that goes to a customer must not say how we get the work done (合作维修、外协、委外 … — 供应商不接触客户, and the
 * customer is not told a partner does the repair), and must not carry a placeholder somebody meant to fill in later
 * (TBD、待补 …). The filled values are read just before the paper is made; the first finding stops the export and says
 * which field. Pure: no I/O.
 */
/** The papers a customer receives (template codes of templates/word). Partner- and supplier-facing papers (24, 25, 28, 29) and internal ones are not read. */
export const CUSTOMER_PAPERS = new Set(["04", "06", "07", "08", "09", "10", "11", "12", "13", "19", "20", "21", "22", "23", "30", "31", "33", "34", "35", "35A"]);

const INTERNAL = /合作维修|外协|外送维修|委外|转包|partner[\s-]?repair|sub-?contract(ed|or|ing)?|outsourc(ed|ing|e)/i;
const PLACEHOLDER = /^\s*(tbd|tba|to be (confirmed|advised|determined)|待补|待定|待确认|待填|占位|placeholder|x{3,}|\?{2,}|？{2,})\s*$/i;

export interface ExportFinding { kind: "INTERNAL_WORDING" | "PLACEHOLDER"; field: string; word: string }

/** The first thing in a customer paper's values that must not go out, or null. `skip` names fields that are ours to word (fixed company texts). */
export function exportFinding(code: string, values: Record<string, unknown>, skip: ReadonlySet<string> = new Set()): ExportFinding | null {
  if (!CUSTOMER_PAPERS.has(code)) return null;
  for (const [field, v] of Object.entries(values)) {
    if (skip.has(field) || typeof v !== "string" || !v) continue;
    for (const line of v.split("\n")) {
      const p = PLACEHOLDER.exec(line);
      if (p) return { kind: "PLACEHOLDER", field, word: p[1] };
    }
    const m = INTERNAL.exec(v);
    if (m) return { kind: "INTERNAL_WORDING", field, word: m[0] };
  }
  return null;
}
