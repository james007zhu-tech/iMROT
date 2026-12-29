/**
 * Fill [[FIELD]] placeholders in a DCiT Word template (document, headers, footers).
 * A field may appear several times (e.g. [[APPROVED_CRITERION]] once per test row): pass an array and
 * occurrences are consumed in document order; a string is used for every occurrence.
 * Unfilled placeholders are replaced by an empty string — a template must never reach a customer with [[…]] showing.
 * Line breaks in a value become <w:br/>.
 */
import { readZip, writeZip } from "./zip";

export type FieldValues = Record<string, string | number | null | undefined | (string | number | null | undefined)[]>;

const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

/**
 * A web address in a value becomes a real link (朱总 2026-11-30: "维修报告中的测试视频链接打不开 … 链接换行不完整"): written as
 * plain text, a long address wraps over several lines in the PDF and the reader takes only the first line for the link.
 * As a HYPERLINK field the whole address is the target, however it wraps. The field is written the way Word writes it
 * — runs of its own, each with the formatting of the run the placeholder stands in — and the address is shown blue and
 * underlined so that it reads as a link. A placeholder that is not inside a run keeps the field inside its text run.
 */
const URL_RE = /https?:\/\/[^\s<>"'\u3000-\u303f\uff00-\uffef]+/g;
const TEXT = "<w:t xml:space=\"preserve\">";
/** the run's formatting with link colour and underline, each at its place in the order Word expects */
function linkLook(rPr: string): string {
  const inner = rPr.replace(/^<w:rPr>|<\/w:rPr>$/g, "").replace(/<w:(color|u)\b[^>]*\/>/g, "");
  const before = (xml: string, tags: string[], add: string) => { const at = Math.min(...tags.map((t) => { const k = xml.search(new RegExp(`<w:${t}[ />]`)); return k < 0 ? Infinity : k; })); return at === Infinity ? xml + add : xml.slice(0, at) + add + xml.slice(at); };
  const late = ["effect", "bdr", "shd", "fitText", "vertAlign", "rtl", "cs", "em", "lang", "eastAsianLayout", "specVanish", "oMath"];
  const withColor = before(inner, ["spacing", "w", "kern", "position", "sz", "szCs", "highlight", ...late], '<w:color w:val="1F6FD6"/>');
  return `<w:rPr>${before(withColor, late, '<w:u w:val="single"/>')}</w:rPr>`;
}
function linked(line: string, rPr: string | null): string {
  let out = "", at = 0;
  for (const m of line.matchAll(URL_RE)) {
    const url = m[0].replace(/[.,;:!?)\]]+$/, ""); // the full stop that ends the sentence is not part of the address
    if (!/^https?:\/\/[^/]+\.[^/]/.test(url)) continue;
    const field = ` HYPERLINK "${esc(url)}" `;
    out += esc(line.slice(at, m.index)) + (rPr == null
      ? `</w:t><w:fldChar w:fldCharType="begin"/><w:instrText xml:space="preserve">${field}</w:instrText><w:fldChar w:fldCharType="separate"/>${TEXT}${esc(url)}</w:t><w:fldChar w:fldCharType="end"/>${TEXT}`
      : `</w:t></w:r><w:r>${rPr}<w:fldChar w:fldCharType="begin"/></w:r><w:r>${rPr}<w:instrText xml:space="preserve">${field}</w:instrText></w:r><w:r>${rPr}<w:fldChar w:fldCharType="separate"/></w:r><w:r>${linkLook(rPr)}${TEXT}${esc(url)}</w:t></w:r><w:r>${rPr}<w:fldChar w:fldCharType="end"/></w:r><w:r>${rPr}${TEXT}`);
    at = m.index + url.length;
  }
  return out + esc(line.slice(at));
}

/**
 * Turn a value into the XML that goes inside <w:t>…</w:t>, closing/reopening the run text for line breaks.
 * `rPr` is the formatting of the run the value lands in ("" when it has none, null when it is not inside a run).
 */
function toXml(v: string | number | null | undefined, rPr: string | null = null): string {
  if (v == null) return "";
  return String(v).split(/\r?\n/).map((l) => linked(l, rPr)).join(`</w:t><w:br/>${TEXT}`);
}
/** the formatting of the run that is open at `at` in `xml` — null when no run is open there */
function runLook(xml: string, at: number): string | null {
  const open = Math.max(xml.lastIndexOf("<w:r>", at), xml.lastIndexOf("<w:r ", at));
  if (open < 0 || xml.lastIndexOf("</w:r>", at) > open) return null;
  const head = xml.slice(open, at);
  return head.match(/<w:rPr>[\s\S]*?<\/w:rPr>/)?.[0] ?? "";
}

/**
 * Repeating rows: a table row whose placeholders start with `L_` (line fields, e.g. [[L_DESC]] [[L_QTY]]) is a
 * template row. It is copied once per line — the longest array among its `L_` keys decides the count — and each
 * copy's placeholders are bound to that line's index; with no lines the row disappears. Rows without `L_` keys are
 * untouched, so the older fixed-row templates (APPROVED_CRITERION × 4) keep their behaviour.
 */
export function expandRows(xml: string, values: FieldValues): string {
  return xml.replace(/<w:tr\b[^>]*>[\s\S]*?<\/w:tr>/g, (row) => {
    const keys = [...new Set([...row.matchAll(/\[\[(L_[A-Z0-9_]+)\]\]/g)].map((m) => m[1]))];
    if (!keys.length) return row;
    const n = Math.max(0, ...keys.map((k) => { const v = values[k]; return Array.isArray(v) ? v.length : v == null ? 0 : 1; }));
    return Array.from({ length: n }, (_, i) => row.replace(/\[\[(L_[A-Z0-9_]+)\]\]/g, (_, k: string) => `[[${k}@${i}]]`)).join("");
  });
}

export function fillXml(xml: string, values: FieldValues): { xml: string; unfilled: string[] } {
  const counters = new Map<string, number>();
  const unfilled = new Set<string>();
  for (const m of xml.matchAll(/\[\[(L_[A-Z0-9_]+)\]\]/g)) if (values[m[1]] === undefined) unfilled.add(m[1]); // rows without lines vanish, but the missing keys are still reported
  const out = expandRows(xml, values).replace(/\[\[([A-Z0-9_]+)(?:@(\d+))?\]\]/g, (_, key: string, idx: string | undefined, at: number, whole: string) => {
    const v = values[key];
    if (v === undefined) { unfilled.add(key); return ""; }
    const one = idx !== undefined ? (Array.isArray(v) ? v[Number(idx)] : v) : Array.isArray(v) ? (() => { const i = counters.get(key) ?? 0; counters.set(key, i + 1); return v[i]; })() : v;
    return toXml(one, typeof one === "string" && one.includes("http") ? runLook(whole, at) : null);
  });
  return { xml: out, unfilled: [...unfilled] };
}

/**
 * 页码放右下角，写成 1/3、2/3 (朱总 2026-12-22: "所有导出的文档的页码全部放到右下角，用1/3，2/3的方式来确保每一页都不丢").
 * Every DCiT template ends its footer line with a bare PAGE field after the form code. Here that field becomes
 * "page/pages", pushed to the right edge of the text area by a right tab stop set on the footer paragraph itself
 * (the Footer style's own centre and right stops are cleared, so the number sits at the margin whatever the style says).
 * `textWidth` = page width − left − right margin of the document, in twentieths of a point.
 */
export function pageOfPages(footerXml: string, textWidth: number, styleStops: number[] = []): string {
  if (!/<w:fldSimple w:instr="\s*PAGE\s*"\s*\/>/.test(footerXml) || /NUMPAGES/.test(footerXml)) return footerXml;
  // the number wears the footer's own font, a little larger and darker than the form code so it is read at a glance
  const look = (para: string) => { const m = [...para.matchAll(/<w:rPr>[\s\S]*?<\/w:rPr>/g)].pop()?.[0] ?? ""; return m.replace(/<w:sz w:val="\d+"\/>/, '<w:sz w:val="18"/>').replace(/<w:szCs w:val="\d+"\/>/, '<w:szCs w:val="18"/>').replace(/<w:color w:val="[0-9A-Fa-f]+"\/>/, '<w:color w:val="1F2937"/>'); };
  const field = (name: string, rPr: string) => `<w:fldSimple w:instr=" ${name} "><w:r>${rPr}<w:t>1</w:t></w:r></w:fldSimple>`;
  const tabs = `<w:tabs>${styleStops.filter((x) => x !== textWidth).map((x) => `<w:tab w:val="clear" w:pos="${x}"/>`).join("")}<w:tab w:val="right" w:pos="${textWidth}"/></w:tabs>`;
  return footerXml.replace(/<w:p\b[^>]*>(?:(?!<\/w:p>)[\s\S])*?<w:fldSimple w:instr="\s*PAGE\s*"\s*\/>[\s\S]*?<\/w:p>/g, (para) => {
    const rPr = look(para);
    let out = para.replace(/<w:fldSimple w:instr="\s*PAGE\s*"\s*\/>/, `<w:r>${rPr}<w:tab/></w:r>${field("PAGE", rPr)}<w:r>${rPr}<w:t>/</w:t></w:r>${field("NUMPAGES", rPr)}`);
    out = /<w:pPr>/.test(out) ? out.replace(/<w:tabs>[\s\S]*?<\/w:tabs>/, "").replace(/(<w:pPr>(?:<w:pStyle [^>]*\/>)?)/, `$1${tabs}`) : out.replace(/(<w:p\b[^>]*>)/, `$1<w:pPr>${tabs}</w:pPr>`);
    // the spaces that used to separate the form code from the page number are not needed before the tab
    return out.replace(/\s+(<\/w:t><\/w:r><w:r>(?:<w:rPr>[\s\S]*?<\/w:rPr>)?<w:tab\/>)/, "$1");
  });
}
/**
 * 原件和副本不是同一份文件，不印页码 (朱总 2026-12-29: "税务发票的页码：original 和 copy 的不是同一个文件，所以不应该是 1/2 和 2/2，而是没有页码").
 * A paper printed as original + copy in one file (the tax invoice, the receipt) is two papers of one page each: "1/2, 2/2"
 * would say they are two pages of one. The footer's PAGE field is taken out, with the spaces that led to it.
 */
export function noPageNumber(footerXml: string): string {
  return footerXml.replace(/<w:fldSimple w:instr="\s*PAGE\s*"\s*\/>/g, "").replace(/[ \u00a0]+(<\/w:t><\/w:r>\s*<\/w:p>)/g, "$1");
}
function footerGeometry(entries: { name: string; data: Buffer }[]) {
  const doc = entries.find((e) => e.name === "word/document.xml")?.data.toString("utf8") ?? "";
  const styles = entries.find((e) => e.name === "word/styles.xml")?.data.toString("utf8") ?? "";
  const num = (re: RegExp, src: string) => { const m = [...src.matchAll(re)].pop(); return m ? Number(m[1]) : NaN; };
  const sect = [...doc.matchAll(/<w:sectPr\b[\s\S]*?<\/w:sectPr>/g)].pop()?.[0] ?? "";
  const w = num(/<w:pgSz\b[^>]*w:w="(\d+)"/g, sect), l = num(/<w:pgMar\b[^>]*w:left="(\d+)"/g, sect), r = num(/<w:pgMar\b[^>]*w:right="(\d+)"/g, sect);
  const footer = /<w:style\b[^>]*w:styleId="Footer"[\s\S]*?<\/w:style>/.exec(styles)?.[0] ?? "";
  return { width: Number.isFinite(w - l - r) && w - l - r > 2000 ? w - l - r : 9026, stops: [...footer.matchAll(/<w:tab\b[^>]*w:pos="(\d+)"/g)].map((m) => Number(m[1])) };
}

/** Fill a .docx buffer. Returns the new buffer and the placeholders that had no value. */
export function fillDocx(template: Buffer, values: FieldValues, opts?: { /** false: an original + copy file — no page number at all */ pageNumbers?: boolean }): { docx: Buffer; unfilled: string[] } {
  const entries = readZip(template);
  const unfilled = new Set<string>();
  const geo = footerGeometry(entries);
  for (const e of entries) {
    if (/^word\/(document|header\d*|footer\d*)\.xml$/.test(e.name)) {
      const r = fillXml(e.data.toString("utf8"), values);
      r.unfilled.forEach((k) => unfilled.add(k));
      e.data = Buffer.from(/^word\/footer/.test(e.name) ? (opts?.pageNumbers === false ? noPageNumber(r.xml) : pageOfPages(r.xml, geo.width, geo.stops)) : r.xml, "utf8");
    }
  }
  return { docx: writeZip(entries), unfilled: [...unfilled] };
}

/** Every placeholder key a template uses, in order of first appearance (for building field maps). */
export function listPlaceholders(template: Buffer): string[] {
  const seen: string[] = [];
  for (const e of readZip(template)) {
    if (!/^word\/(document|header\d*|footer\d*)\.xml$/.test(e.name)) continue;
    for (const m of e.data.toString("utf8").matchAll(/\[\[([A-Z0-9_]+)\]\]/g)) if (!seen.includes(m[1])) seen.push(m[1]);
  }
  return seen;
}
