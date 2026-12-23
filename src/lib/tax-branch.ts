/**
 * สถานประกอบการ — how a tax paper names the place of business of a VAT registrant (ประมวลรัษฎากร มาตรา 86/4 (8),
 * ประกาศอธิบดีกรมสรรพากร เกี่ยวกับภาษีมูลค่าเพิ่ม ฉบับที่ 199): the head office is said in words, a branch by its
 * five-digit number. 朱总 2026-12-23: a customer sent a tax invoice back because theirs read "สาขาที่ 00000" —
 * "税务发票上的格式，需要按照泰国的法律来": Head Office (00000) / Branch No. 00001.
 */
export function taxBranch(code?: string | null): string {
  const c = (code ?? "").replace(/\D/g, "");
  if (!c) return "";
  const five = c.padStart(5, "0").slice(-5);
  return five === "00000" ? "สำนักงานใหญ่  Head Office (00000)" : `สาขาที่ ${five}  Branch No. ${five}`;
}
/** The same in English only — for the invoice (21), whose customer block is English. */
export function taxBranchEn(code?: string | null): string {
  const c = (code ?? "").replace(/\D/g, "");
  if (!c) return "";
  const five = c.padStart(5, "0").slice(-5);
  return five === "00000" ? "Head Office (00000)" : `Branch No. ${five}`;
}
/** A date on a Thai tax paper: day/month/year (23/12/2026) — every ISO date inside a value, wherever it stands. */
export const dmyDates = <T,>(v: T): T => (typeof v === "string" ? (v.replace(/\b(\d{4})-(\d{2})-(\d{2})\b/g, "$3/$2/$1") as unknown as T) : Array.isArray(v) ? (v.map(dmyDates) as unknown as T) : v);
