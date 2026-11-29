/**
 * Download file names: document number + the report's name in the reader's language, e.g. QTTH261108004_报价建议书.pdf.
 * Menu labels may carry the number prefix and a note ("税务发票 TITH（正本 + 副本）"); the file name keeps only the name.
 */
export function reportFileLabel(label: string): string {
  return label.replace(/[（(][^）)]*[）)]/g, "").replace(/\s+[A-Z]{4}\s*$/, "").trim();
}

export function reportFileName(no: string, label: string, ext: ".pdf" | ".docx"): string {
  const name = reportFileLabel(label);
  return `${no}${name ? `_${name}` : ""}${ext}`.replace(/[\\/:*?"<>|]/g, "-");
}

/**
 * 下载文件命名 (朱总 2026-11-29): 表单名_客户简称（英文）_设备/项目简称 — QTTH261128001_Zhongce_G120C.pdf.
 * The form's name is its number; where one number carries several reports (the QTTH: quotation, order confirmation,
 * completion, acceptance) every report after the first adds its own name to the number so they do not overwrite each other.
 * Papers that go to a supplier (PRTH, POTH) never carry the customer: their middle part is the supplier.
 */
const LEGAL = /\b(public\s+company\s+limited|company\s+limited|co\.?\s*,?\s*ltd\.?|limited|ltd\.?|plc\.?|pcl\.?|inc\.?|corp(?:oration)?\.?|llc|gmbh|sdn\.?\s*bhd\.?|pte\.?|co\.?)(?=[\s,.)]|$)/gi;
/** "Zhongce Rubber (Thailand) Co., Ltd." → "Zhongce-Rubber": brackets and the legal form dropped, the first two words kept. Empty for a name with no Latin letters. */
export function shortName(name: string | null | undefined): string {
  const words = (name ?? "").replace(/[（(][^）)]*[）)]/g, " ").replace(LEGAL, " ").replace(/[^A-Za-z0-9&\s-]/g, " ").split(/\s+/).filter((w) => /[A-Za-z0-9]/.test(w));
  return words.slice(0, 2).join("-").slice(0, 24).replace(/-+$/, "");
}
/** One part of a file name: no path characters, no underscore (it separates the parts), no spaces. */
export function fileSeg(s: string | null | undefined, max = 28): string {
  return (s ?? "").normalize("NFC").replace(/[\\/:*?"<>|_\r\n\t]+/g, "-").replace(/\s+/g, "-").replace(/-{2,}/g, "-").slice(0, max).replace(/^-+|-+$/g, "");
}
export function downloadFileName(p: { no: string; report?: string; party?: string | null; subject?: string | null }, ext: string): string {
  const head = `${fileSeg(p.no, 40)}${p.report ? `-${fileSeg(reportFileLabel(p.report))}` : ""}`.replace(/-$/, "");
  return [head, fileSeg(p.party), fileSeg(p.subject)].filter(Boolean).join("_") + ext;
}
/** The same name for the old `filename=` header field, which carries ASCII only; a part with nothing left is dropped. */
export function asciiFileName(name: string): string {
  const dot = name.lastIndexOf("."), ext = dot > 0 ? name.slice(dot) : "", base = dot > 0 ? name.slice(0, dot) : name;
  return base.split("_").map((seg) => seg.replace(/[^\x20-\x7E]/g, "").replace(/-{2,}/g, "-").replace(/^-+|-+$/g, "")).filter(Boolean).join("_") + ext;
}
/** "first +2" for several machines or lines. */
export const firstPlus = (items: (string | null | undefined)[]): string => { const all = items.filter((x): x is string => !!x && !!x.trim()); const uniq = [...new Set(all)]; return uniq.length ? `${uniq[0]}${all.length > 1 ? `+${all.length - 1}` : ""}` : ""; };
