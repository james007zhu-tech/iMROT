/**
 * 验收 5a 的识别部分 (流程简化 第 1 步): a made-up customer inquiry sheet (fixtures/inquiry-sheet.jpg — request No., inquiry
 * No., three lines with customer part numbers, one with a serial number) read the way the ERTH's upload box reads it.
 * Needs the model key in the environment; reads only, writes nothing.
 *   npx tsx scripts/dev/read-inquiry-sheet.ts
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { recognizeDocuments } from "../../src/server/recognize";

const assert = (ok: unknown, what: string) => { if (!ok) throw new Error(`READ FAIL: ${what}`); console.log(`  ok  ${what}`); };
const loose = (s: string) => s.replace(/[\s\-_.:/]/g, "").toUpperCase();

async function main() {
  if (!process.env.ANTHROPIC_API_KEY) { console.log("no model key here: skipped"); return; }
  const bytes = readFileSync(join(__dirname, "fixtures", "inquiry-sheet.jpg"));
  const r = await recognizeDocuments("receive", [{ name: "inquiry-sheet.jpg", url: "", mediaType: "image/jpeg", bytes }]);
  console.log(JSON.stringify({ docKind: r.docKind, fields: r.fields, lines: r.lines, uncertain: r.uncertain }));
  assert(String(r.docKind).toUpperCase() === "INQUIRY", "认出这是客户询价单（归到询价文件）");
  assert(loose(r.fields.customerRequestNo ?? "") === "SQ202612180457", "客户申请单号");
  assert(loose(r.fields.customerInquiryNo ?? "") === "XJ26120083", "客户询价单号");
  const lines = r.lines ?? [];
  const pn = (x: string) => lines.find((l) => loose(l.customerPartNo ?? "") === loose(x));
  assert(lines.length === 3 && pn("ZC-BL-300-017") && pn("ZC-PM-040-112") && pn("ZC-MT-075-009"), "三行的客户料号");
  assert(loose(pn("ZC-BL-300-017")!.serialNumber ?? "") === "RTEX3002504010" && !pn("ZC-PM-040-112")!.serialNumber, "有序列号的那行读出序列号；没有的不编");
  assert(/CHLF2/i.test(pn("ZC-PM-040-112")!.modelCode ?? pn("ZC-PM-040-112")!.description ?? ""), "没有序列号的那行带着型号，可以按型号对设备");
  console.log("INQUIRY SHEET READ PASSED");
}
main().catch((e) => { console.error(e); process.exit(1); });
