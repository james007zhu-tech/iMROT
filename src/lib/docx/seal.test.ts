import { describe, expect, it } from "vitest";
import { deflateSync } from "node:zlib";
import { fit, pngSize, sealDocx, signatureCells } from "./seal";
import { readZip, writeZip } from "./zip";

/** the smallest PNG that says how large it is */
function png(w: number, h: number): Buffer {
  const chunk = (type: string, data: Buffer) => { const len = Buffer.alloc(4); len.writeUInt32BE(data.length); return Buffer.concat([len, Buffer.from(type, "ascii"), data, Buffer.alloc(4)]); };
  const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(w, 0); ihdr.writeUInt32BE(h, 4); ihdr[8] = 8; ihdr[9] = 6;
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk("IHDR", ihdr), chunk("IDAT", deflateSync(Buffer.alloc((w * 4 + 1) * h))), chunk("IEND", Buffer.alloc(0))]);
}
const cell = (key: string) => `<w:tc><w:p><w:r><w:t>signature or e-signature + stamp</w:t></w:r></w:p><w:p><w:r><w:t>[[${key}]]</w:t></w:r></w:p></w:tc>`;
const docx = (cells: string) => writeZip([
  { name: "[Content_Types].xml", data: Buffer.from('<Types xmlns="x"><Default Extension="xml" ContentType="application/xml"/></Types>'), method: 8 },
  { name: "word/document.xml", data: Buffer.from(`<w:document><w:body><w:tbl><w:tr><w:tc><w:p><w:r><w:t>[[L_DESC]]</w:t></w:r></w:p></w:tc></w:tr></w:tbl><w:tbl><w:tr>${cells}</w:tr></w:tbl></w:body></w:document>`), method: 8 },
  { name: "word/_rels/document.xml.rels", data: Buffer.from('<Relationships xmlns="x"></Relationships>'), method: 8 },
  { name: "word/footer1.xml", data: Buffer.from("<w:ftr><w:p><w:r><w:t>DCiT</w:t></w:r></w:p></w:ftr>"), method: 8 },
]);
const part = (b: Buffer, name: string) => readZip(b).find((e) => e.name === name)?.data.toString("utf8") ?? "";

describe("signatures, stamp and verification mark in a template (朱总 2026-12-12)", () => {
  const img = (w: number, h: number) => ({ png: png(w, h), width: w, height: h });
  it("reads a PNG's size and refuses what is not a PNG", () => {
    expect(pngSize(png(520, 170))).toEqual({ width: 520, height: 170 });
    expect(pngSize(Buffer.from("%PDF-1.7 not a picture at all, however long it is"))).toBeNull();
    expect(pngSize(Buffer.alloc(3))).toBeNull();
  });
  it("fits a picture into its box without stretching it", () => {
    expect(fit({ width: 520, height: 170 }, 40, 13)).toEqual({ w: 39.76, h: 13 });
    expect(fit({ width: 100, height: 100 }, 30, 26)).toEqual({ w: 26, h: 26 });
  });
  it("finds the signature slots, and which one is the authorised signatory's", () => {
    const xml = part(docx(cell("PREPARED_BY") + cell("AUTHORISED_BY") + cell("CUSTOMER_SIGNATORY")), "word/document.xml");
    expect(signatureCells(xml).map((c) => c.authorised)).toEqual([false, true, false]);
  });
  it("puts the maker's signature in the first slot, the MD's and the stamp in the authorised slot, the QR in the footer", () => {
    const out = sealDocx(docx(cell("PREPARED_BY") + cell("AUTHORISED_BY") + cell("CUSTOMER_SIGNATORY")), { preparer: img(520, 170), authoriser: img(500, 160), stamp: img(420, 420), verify: { qr: img(150, 150), lines: ["Verify: https://example.test/verify/ABC <x>"] } });
    const xml = part(out, "word/document.xml"), cells = signatureCells(xml).map((c) => xml.slice(c.at, c.end));
    expect(cells[0]).toContain('name="signature-prepared"'); expect(cells[0]).not.toContain("company-stamp");
    expect(cells[1]).toContain('name="signature-authorised"'); expect(cells[1]).toContain('name="company-stamp"');
    expect(cells[2]).not.toContain("<wp:anchor"); // the customer's slot stays empty for the customer
    expect(cells[0]).toContain("[[PREPARED_BY]]"); // the names are still filled afterwards
    expect(part(out, "word/_rels/document.xml.rels").match(/rIdSeal/g)).toHaveLength(3);
    expect(part(out, "word/footer1.xml")).toContain("Verify: https://example.test/verify/ABC &lt;x&gt;");
    expect(part(out, "word/_rels/footer1.xml.rels")).toContain("media/seal_qr.png");
    expect(part(out, "[Content_Types].xml")).toContain('Extension="png"');
    expect(readZip(out).filter((e) => e.name.startsWith("word/media/seal_")).map((e) => e.name).sort()).toEqual(["word/media/seal_auth.png", "word/media/seal_prep.png", "word/media/seal_qr.png", "word/media/seal_stamp.png"]);
  });
  it("a paper without an authorised slot carries the stamp with its maker; with nothing to put, the template is untouched", () => {
    const tpl = docx(cell("ISSUED_BY") + cell("DRIVER_NAME") + cell("RECEIVED_BY"));
    const xml = part(sealDocx(tpl, { preparer: img(520, 170), authoriser: img(500, 160), stamp: img(420, 420) }), "word/document.xml");
    const cells = signatureCells(xml).map((c) => xml.slice(c.at, c.end));
    expect(cells[0]).toContain("signature-prepared"); expect(cells[0]).toContain("company-stamp"); expect(xml).not.toContain("signature-authorised");
    expect(sealDocx(tpl, {})).toBe(tpl);
  });
});
