import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { fillDocx, fillXml, listPlaceholders } from "./fill";
import { readZip } from "./zip";

describe("docx fill", () => {
  it("replaces scalars, consumes arrays in order, escapes XML, breaks lines", () => {
    const xml = `<w:t>[[A]]</w:t><w:t>[[B]]</w:t><w:t>[[B]]</w:t><w:t>[[C]]</w:t>`;
    const r = fillXml(xml, { A: "x<y", B: ["1", "2"], C: "l1\nl2" });
    expect(r.xml).toBe(`<w:t>x&lt;y</w:t><w:t>1</w:t><w:t>2</w:t><w:t>l1</w:t><w:br/><w:t xml:space="preserve">l2</w:t>`);
    expect(r.unfilled).toEqual([]);
  });
  it("turns a web address into a real link, so that a long one still opens when the PDF wraps it (朱总 2026-11-30)", () => {
    const url = "https://drive.google.com/file/d/1nhy6XlhtxZsuU6nNC-OKQFt-4sicm8mi/view?usp=drivesdk&x=1", shown = url.replace("&", "&amp;");
    const rPr = `<w:rPr><w:rFonts w:ascii="Helvetica"/><w:color w:val="111111"/><w:sz w:val="16"/><w:lang w:val="en-US"/></w:rPr>`;
    const r = fillXml(`<w:p><w:r>${rPr}<w:t>[[C]]</w:t></w:r></w:p>`, { C: `Runs at rated load.\nFinal test video: ${url}.` });
    expect(r.xml).toContain(`<w:r>${rPr}<w:instrText xml:space="preserve"> HYPERLINK "${shown}" </w:instrText></w:r>`);
    // the address itself: the run's own font and size, blue and underlined, each at its place in the order Word expects
    expect(r.xml).toContain(`<w:r><w:rPr><w:rFonts w:ascii="Helvetica"/><w:color w:val="1F6FD6"/><w:sz w:val="16"/><w:u w:val="single"/><w:lang w:val="en-US"/></w:rPr><w:t xml:space="preserve">${shown}</w:t></w:r>`);
    expect(r.xml.endsWith(`<w:r>${rPr}<w:t xml:space="preserve">.</w:t></w:r></w:p>`)).toBe(true); // the full stop stays outside the link
    for (const tag of ["w:t", "w:r", "w:rPr"]) expect(r.xml.match(new RegExp(`<${tag}[ >]`, "g"))!.length).toBe(r.xml.match(new RegExp(`</${tag}>`, "g"))!.length);
    // a placeholder that is not inside a run: the field stays within the text run
    expect(fillXml(`<w:t>[[C]]</w:t>`, { C: url }).xml).toContain(`<w:fldChar w:fldCharType="separate"/><w:t xml:space="preserve">${shown}</w:t><w:fldChar w:fldCharType="end"/>`);
    expect(fillXml(`<w:r><w:t>[[C]]</w:t></w:r>`, { C: "see LINE group, http://x" }).xml).toBe("<w:r><w:t>see LINE group, http://x</w:t></w:r>"); // not an address: left as text
  });
  it("reports unfilled placeholders and blanks them", () => {
    const r = fillXml(`<w:t>[[Z]]</w:t>`, {});
    expect(r.xml).toBe("<w:t></w:t>");
    expect(r.unfilled).toEqual(["Z"]);
  });
  it("round-trips the real 08 template", () => {
    const tpl = readFileSync("templates/word/08_Diagnostic_Report.docx");
    const keys = listPlaceholders(tpl);
    expect(keys).toContain("PROBABLE_CAUSE");
    const values = Object.fromEntries(keys.map((k) => [k, k]));
    const { docx, unfilled } = fillDocx(tpl, values);
    expect(unfilled).toEqual([]);
    const doc = readZip(docx).find((e) => e.name === "word/document.xml")!.data.toString();
    expect(doc).not.toContain("[[");
    expect(doc).toContain("PROBABLE_CAUSE");
  });

  it("repeats a row per line for L_ keys and drops the row when there are no lines", () => {
    const row = '<w:tr><w:tc><w:p><w:r><w:t>[[L_NO]]</w:t></w:r></w:p></w:tc><w:tc><w:p><w:r><w:t>[[L_DESC]]</w:t></w:r></w:p></w:tc></w:tr>';
    const xml = `<w:tbl><w:tr><w:tc><w:p><w:r><w:t>#</w:t></w:r></w:p></w:tc></w:tr>${row}</w:tbl><w:p><w:r><w:t>[[TOTAL]]</w:t></w:r></w:p>`;
    const r = fillXml(xml, { L_NO: [1, 2], L_DESC: ["Module", "Labour"], TOTAL: "9" });
    expect(r.xml.match(/<w:tr>/g)!.length).toBe(3);
    expect(r.xml).toContain("<w:t>1</w:t>"); expect(r.xml).toContain("<w:t>Labour</w:t>"); expect(r.xml).toContain("<w:t>9</w:t>");
    expect(r.unfilled).toEqual([]);
    const none = fillXml(xml, { L_NO: [], L_DESC: [], TOTAL: "0" });
    expect(none.xml.match(/<w:tr>/g)!.length).toBe(1);
    expect(fillXml(xml, { TOTAL: "0" }).unfilled.sort()).toEqual(["L_DESC", "L_NO"]);
  });
});

// 朱总 2026-12-22: 所有导出的文档的页码放右下角，写成 1/3、2/3
describe("page numbers: bottom right, page/pages", () => {
  const dir = "templates/word";
  const names = (require("node:fs") as typeof import("node:fs")).readdirSync(dir).filter((f: string) => f.endsWith(".docx"));
  // 朱总 2026-12-29: 原件和副本不是同一份文件 — 税务发票、收据不印页码
  it("an original + copy file (tax invoice, receipt) carries no page number at all", () => {
    for (const n of ["20_Tax_Invoice.docx", "22_Receipt.docx"]) {
      const { docx } = fillDocx(readFileSync(`${dir}/${n}`), {}, { pageNumbers: false });
      for (const f of readZip(docx).filter((e) => /^word\/footer\d*\.xml$/.test(e.name)).map((e) => e.data.toString("utf8"))) {
        expect(f, n).not.toMatch(/PAGE/);
        expect(f, n).toMatch(/FIN-/); // the form code of the footer stays
      }
    }
  });
  it("every template comes out with PAGE/NUMPAGES after a right tab at the text edge", () => {
    expect(names.length).toBeGreaterThan(30);
    for (const n of names) {
      const { docx } = fillDocx(readFileSync(`${dir}/${n}`), {});
      const footers = readZip(docx).filter((e) => /^word\/footer\d*\.xml$/.test(e.name)).map((e) => e.data.toString("utf8"));
      expect(footers.length, n).toBeGreaterThan(0);
      for (const f of footers) {
        expect(f, n).toMatch(/<w:tab w:val="right" w:pos="\d+"\/>/);
        expect(f, n).toMatch(/<w:tab\/><\/w:r><w:fldSimple w:instr=" PAGE ">[\s\S]*?<w:t>\/<\/w:t><\/w:r><w:fldSimple w:instr=" NUMPAGES ">/);
        expect(f, n).not.toMatch(/<w:fldSimple w:instr="PAGE"\/>/);
      }
    }
  });
});
