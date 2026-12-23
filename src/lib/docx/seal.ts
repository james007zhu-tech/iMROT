/**
 * 文件带签名和章导出 (朱总 2026-12-12): put signature images, the company stamp and the verification mark into a DCiT
 * Word template before it is filled. Nothing in the templates changes: every template's signature block is the same
 * table (scripts/templates → `signature_block`), each slot a cell that starts with the caption line, so the images are
 * anchored to that line. The first slot is the person who made the paper; the slot named AUTHORISED_BY / APPROVED_BY is
 * the authorised signatory, and the stamp sits over it (a paper without such a slot carries the stamp on the first).
 * The verification mark — a QR code and one line — goes into the page footer, so every page of the paper carries it.
 *
 * Pure: buffers in, buffer out. Who may sign what, and when, is decided in src/server/seal.ts.
 */
import { readZip, writeZip } from "./zip";

export type SealImage = { png: Buffer; width: number; height: number };
export type SealArt = { preparer?: SealImage | null; authoriser?: SealImage | null; stamp?: SealImage | null; verify?: { qr: SealImage; lines: string[] } | null };

const MM = 36000; // EMU per millimetre
const CAPTION = "signature or e-signature";
/** 公司章印在纸上的大小 (朱总 2026-12-23 "电子章你确保在文件上的尺寸是对的，不能过大和过小。我们的章是椭圆的，35*50的外框"): the real stamp is an oval 50 mm wide, 35 mm high — the picture is printed into exactly that frame, whatever its pixels. */
export const STAMP_W = 50, STAMP_H = 35;
const AUTH_KEYS = /\[\[(AUTHORISED_BY|APPROVED_BY)\]\]/;

/** Width and height of a PNG from its header; null when the bytes are not a PNG. */
export function pngSize(b: Buffer): { width: number; height: number } | null {
  if (b.length < 24 || b.readUInt32BE(0) !== 0x89504e47 || b.readUInt32BE(4) !== 0x0d0a1a0a || b.toString("ascii", 12, 16) !== "IHDR") return null;
  return { width: b.readUInt32BE(16), height: b.readUInt32BE(20) };
}
/** Fit an image into a box (mm), keeping its proportions. */
export function fit(img: { width: number; height: number }, maxW: number, maxH: number): { w: number; h: number } {
  const k = Math.min(maxW / img.width, maxH / img.height);
  return { w: Math.round(img.width * k * 100) / 100, h: Math.round(img.height * k * 100) / 100 };
}

function anchor(rid: string, id: number, name: string, wMm: number, hMm: number, xMm: number, yMm: number, from: "column" | "margin" = "column", free = false): string {
  const cx = Math.round(wMm * MM), cy = Math.round(hMm * MM);
  return `<w:r><w:drawing><wp:anchor xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing" distT="0" distB="0" distL="0" distR="0" simplePos="0" relativeHeight="${251659264 + id}" behindDoc="0" locked="0" layoutInCell="${free ? 0 : 1}" allowOverlap="1">`
    + `<wp:simplePos x="0" y="0"/><wp:positionH relativeFrom="${from}"><wp:posOffset>${Math.round(xMm * MM)}</wp:posOffset></wp:positionH><wp:positionV relativeFrom="paragraph"><wp:posOffset>${Math.round(yMm * MM)}</wp:posOffset></wp:positionV>`
    + `<wp:extent cx="${cx}" cy="${cy}"/><wp:effectExtent l="0" t="0" r="0" b="0"/><wp:wrapNone/><wp:docPr id="${9000 + id}" name="${name}"/><wp:cNvGraphicFramePr/>`
    + `<a:graphic xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/picture"><pic:pic xmlns:pic="http://schemas.openxmlformats.org/drawingml/2006/picture">`
    + `<pic:nvPicPr><pic:cNvPr id="${9000 + id}" name="${name}"/><pic:cNvPicPr/></pic:nvPicPr><pic:blipFill><a:blip xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" r:embed="${rid}"/><a:stretch><a:fillRect/></a:stretch></pic:blipFill>`
    + `<pic:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="${cx}" cy="${cy}"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom></pic:spPr></pic:pic></a:graphicData></a:graphic></wp:anchor></w:drawing></w:r>`;
}
const REL_IMG = "http://schemas.openxmlformats.org/officeDocument/2006/relationships/image";
const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

/** The signature cells of a document, in order: where each starts and ends in the XML. */
export function signatureCells(xml: string): { at: number; end: number; authorised: boolean }[] {
  const out: { at: number; end: number; authorised: boolean }[] = [];
  for (const m of xml.matchAll(/<w:tc>[\s\S]*?<\/w:tc>/g)) if (m[0].includes(CAPTION)) out.push({ at: m.index, end: m.index + m[0].length, authorised: AUTH_KEYS.test(m[0]) });
  return out;
}

/** The template with the images in place; the same buffer when there is nothing to put. Run before `fillDocx`. */
export function sealDocx(template: Buffer, art: SealArt): Buffer {
  if (!art.preparer && !art.authoriser && !art.stamp && !art.verify) return template;
  const entries = readZip(template);
  const part = (name: string) => entries.find((e) => e.name === name);
  const doc = part("word/document.xml");
  if (!doc) return template;
  const media: { name: string; png: Buffer }[] = [];
  const rels: Record<string, { id: string; target: string }[]> = { document: [], footer: [] };
  const add = (owner: "document" | "footer", img: SealImage, label: string) => { const name = `seal_${label}.png`; media.push({ name, png: img.png }); const id = `rIdSeal${label}`; rels[owner].push({ id, target: `media/${name}` }); return id; };

  let xml = doc.data.toString("utf8");
  const cells = signatureCells(xml);
  if (cells.length) {
    const auth = cells.findIndex((c) => c.authorised);
    const put = new Map<number, string>(); // cell index → runs to insert
    const push = (i: number, s: string) => put.set(i, (put.get(i) ?? "") + s);
    // the signature stands on the line: most of it above, its foot just below
    if (art.preparer) { const s = fit(art.preparer, 40, 13); push(0, anchor(add("document", art.preparer, "prep"), 1, "signature-prepared", s.w, s.h, 3, -(s.h - 3.2))); }
    if (art.authoriser && auth >= 0) { const s = fit(art.authoriser, 40, 13); push(auth, anchor(add("document", art.authoriser, "auth"), 2, "signature-authorised", s.w, s.h, 3, -(s.h - 3.2))); }
    // the stamp over the authorised signature, as a hand puts it: at its real size it covers the slot, the signature showing through its open middle
    if (art.stamp) { const s = fit(art.stamp, STAMP_W, STAMP_H); push(auth >= 0 ? auth : 0, anchor(add("document", art.stamp, "stamp"), 3, "company-stamp", s.w, s.h, 6, -(s.h * 0.6), "column", true)); }
    for (const i of [...put.keys()].sort((a, b) => b - a)) { // from the last cell back, so earlier offsets stay true
      const c = cells[i]; const cell = xml.slice(c.at, c.end); const r = cell.indexOf("<w:r>");
      if (r < 0) continue;
      xml = xml.slice(0, c.at) + cell.slice(0, r) + put.get(i) + cell.slice(r) + xml.slice(c.end);
    }
    doc.data = Buffer.from(xml, "utf8");
  }

  const footer = entries.find((e) => /^word\/footer\d*\.xml$/.test(e.name));
  if (art.verify && footer) {
    const q = fit(art.verify.qr, 15, 15);
    const look = '<w:rPr><w:rFonts w:ascii="Sarabun" w:hAnsi="Sarabun" w:cs="Sarabun" w:eastAsia="Noto Sans SC"/><w:b w:val="0"/><w:color w:val="64748B"/><w:sz w:val="12"/><w:szCs w:val="12"/></w:rPr>';
    const text = art.verify.lines.map((l, i) => `${i ? "<w:br/>" : ""}<w:t xml:space="preserve">${esc(l)}</w:t>`).join("");
    // the QR code stands at the right margin, above the footer line; the words run under the page's own footer text
    const p = `<w:p><w:pPr><w:pStyle w:val="Footer"/><w:spacing w:before="40" w:after="0"/></w:pPr>${anchor(add("footer", art.verify.qr, "qr"), 4, "verify-qr", q.w, q.h, -q.w, -(q.h - 2.5), "margin").replace('relativeFrom="margin"><wp:posOffset>', 'relativeFrom="rightMargin"><wp:posOffset>')}<w:r>${look}${text}</w:r></w:p>`;
    footer.data = Buffer.from(footer.data.toString("utf8").replace(/<\/w:ftr>\s*$/, `${p}</w:ftr>`), "utf8");
  }

  for (const m of media) entries.push({ name: `word/media/${m.name}`, data: m.png, method: 0 });
  const relXml = (list: { id: string; target: string }[]) => list.map((r) => `<Relationship Id="${r.id}" Type="${REL_IMG}" Target="${r.target}"/>`).join("");
  if (rels.document.length) { const e = part("word/_rels/document.xml.rels")!; e.data = Buffer.from(e.data.toString("utf8").replace("</Relationships>", `${relXml(rels.document)}</Relationships>`), "utf8"); }
  if (rels.footer.length && footer) {
    const name = `word/_rels/${footer.name.split("/").pop()}.rels`;
    const e = part(name);
    if (e) e.data = Buffer.from(e.data.toString("utf8").replace("</Relationships>", `${relXml(rels.footer)}</Relationships>`), "utf8");
    else entries.push({ name, data: Buffer.from(`<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${relXml(rels.footer)}</Relationships>`, "utf8"), method: 8 });
  }
  const types = part("[Content_Types].xml");
  if (types && !/Extension="png"/i.test(types.data.toString("utf8"))) types.data = Buffer.from(types.data.toString("utf8").replace(/(<Types\b[^>]*>)/, '$1<Default Extension="png" ContentType="image/png"/>'), "utf8");
  return writeZip(entries);
}
