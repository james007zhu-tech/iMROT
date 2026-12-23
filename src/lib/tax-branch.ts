/**
 * สถานประกอบการ — how a tax paper names the place of business of a VAT registrant (ประมวลรัษฎากร มาตรา 86/4 (8),
 * ประกาศอธิบดีกรมสรรพากร เกี่ยวกับภาษีมูลค่าเพิ่ม ฉบับที่ 199): the head office is said in words, a branch by its
 * five-digit number. 朱总 2026-12-23: a customer sent a tax invoice back because theirs read "สาขาที่ 00000" —
 * "税务发票上的格式，需要按照泰国的法律来": Head Office (00000) / Branch No. 00001. Dates stay as they were ("日期格式按照原来的，不改").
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
/** 默认是 Head office (00000) (朱总 2026-12-23 "不要拦，但是默认是Head office (00000)"): a tax paper whose buyer has no place of business on file, and for which nobody chose one, is the head office's. "-" (chosen: print nothing) stays "-". */
export const branchOrHead = (code?: string | null): string => (code ?? "").trim() || "00000";
/** "-" on a tax invoice = the person who issued it chose to print no place of business (a buyer who is not a VAT registrant). */
export const NO_BRANCH = "-";
/**
 * 开票的时候要可选 (朱总 2026-12-23): what the person chose on the invoice form → the value the tax invoice keeps.
 * HEAD → "00000"; BRANCH → its five digits (typed short is filled; all zeros is refused — that is the head office);
 * NONE → "-"; nothing chosen → undefined (the customer's own file decides, as before).
 */
export function chosenBranch(kind: string | null | undefined, no: string | null | undefined): string | undefined {
  if (kind === "HEAD") return "00000";
  if (kind === "NONE") return NO_BRANCH;
  if (kind === "BRANCH") { const c = (no ?? "").replace(/\D/g, ""); if (!c || c.length > 5 || /^0+$/.test(c)) throw new Error("BRANCH_NO_REQUIRED"); return c.padStart(5, "0"); }
  return undefined;
}
