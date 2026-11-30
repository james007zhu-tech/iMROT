import { describe, expect, it } from "vitest";
import { arithmetic, disagreements, nameKey, notInText, ourNumbers, parseReading, partMatch, taxIdCheck, thaiTaxIdOk, type Reading } from "./intake";

const doc = (r: Partial<Reading>): Reading => ({ files: [0], kind: "SUPPLIER_QUOTE", confidence: 0.9, summary: "", refs: [], lines: [], lowConfidence: [], ...r });

describe("intake — the checks a reading must pass on its own", () => {
  it("verifies the paper's arithmetic and names what does not add up", () => {
    const good = doc({ subtotal: 38000, vatAmount: 2660, total: 40660, lines: [{ qty: 2, unitPrice: 9000, amount: 18000 }, { qty: 5, unitPrice: 4000, amount: 20000 }].map((l) => ({ partNo: "X", ...l })) });
    expect(arithmetic(good).map((c) => `${c.level}:${c.code}`)).toEqual(["ok:LINE_MATH_OK", "ok:SUM_OK", "ok:VAT_OK", "ok:TOTAL_OK"]);
    const bad = doc({ ...good, lines: [{ partNo: "X", qty: 2, unitPrice: 9000, amount: 19000 }, good.lines[1]], total: 41000 });
    const codes = arithmetic(bad).map((c) => `${c.level}:${c.code}`);
    expect(codes).toContain("fail:LINE_MATH");
    expect(codes).toContain("fail:SUM_MISMATCH");
    expect(codes).toContain("fail:TOTAL_MISMATCH");
    expect(arithmetic(bad).find((c) => c.code === "LINE_MATH")?.p?.lines).toBe("1");
  });
  it("takes a discount off before comparing with the subtotal, and reports a VAT that is not 7 %", () => {
    expect(arithmetic(doc({ discount: 500, subtotal: 9500, vatAmount: 665, total: 10165, lines: [{ partNo: "A", qty: 1, unitPrice: 10000, amount: 10000 }] })).every((c) => c.level === "ok")).toBe(true);
    expect(arithmetic(doc({ subtotal: 1000, vatAmount: 0, total: 1000 })).map((c) => c.code)).toEqual(["VAT_ZERO", "TOTAL_OK"]);
    expect(arithmetic(doc({ subtotal: 1000, vatAmount: 100, total: 1100 })).find((c) => c.code === "VAT_RATE")?.p?.rate).toBe("10");
    // a big total that is 20 off is off: no tolerance that grows with the amount
    expect(arithmetic(doc({ subtotal: 3137388, vatAmount: 219617.16, total: 3357025.16 })).find((c) => c.code === "TOTAL_MISMATCH")).toBeTruthy();
    // 1,000 pieces at a unit price printed to the satang
    expect(arithmetic(doc({ lines: [{ partNo: "A", qty: 1000, unitPrice: 3.33, amount: 3333.33 }] })).map((c) => c.code)).toEqual(["LINE_MATH_OK"]);
  });
  it("checks the check digit of a Thai tax ID", () => {
    expect(thaiTaxIdOk("0105556000019")).toBe(false);
    const base = "010555600001"; let s = 0; for (let i = 0; i < 12; i++) s += Number(base[i]) * (13 - i);
    const ok = base + String((11 - (s % 11)) % 10);
    expect(thaiTaxIdOk(ok)).toBe(true);
    expect(taxIdCheck({ taxId: ok }, true)?.code).toBe("TAX_ID_OK");
    expect(taxIdCheck({ taxId: "12345" }, true)?.level).toBe("fail");
    expect(taxIdCheck({ taxId: "91310000MA1K" }, false)).toBeNull(); // a foreign number is not judged by the Thai rule
  });
  it("matches part numbers the way people copy them", () => {
    expect(partMatch("6SL3210-1PE23-8UL0", "6sl3210 1pe23 8ul0")).toBe("exact");
    expect(partMatch("6SL3210-1PE23-8UL0", "6SL3210-1PE23-8UL")).toBe("near");
    expect(partMatch("6SL3210-1PE23-8UL0", "6SL3210-1PE23-8UL1")).toBe("near");
    expect(partMatch("6SL3210-1PE23-8UL0", "6SL3210-1PE21-8UL1")).toBeNull();
    expect(partMatch("AB12", "AB13")).toBeNull(); // too short to call near
    expect(partMatch(undefined, "X")).toBeNull();
  });
  it("compares company names without their legal form", () => {
    expect(nameKey("Siam Drive Supply Co., Ltd.")).toBe(nameKey("SIAM DRIVE SUPPLY CO.,LTD"));
    expect(nameKey("บริษัท สยามไดรฟ์ จำกัด")).toBe("สยามไดรฟ์");
    expect(nameKey("杜成实业（泰国）有限公司")).toBe("杜成实业泰国");
  });
  it("finds the values two readings of a scan do not agree on", () => {
    const a = doc({ docNo: "SQ-1001", total: 40660, lines: [{ partNo: "6SL3244-0BB13-1PA1", qty: 2, unitPrice: 9000 }] });
    expect(disagreements(a, { ...a, docNo: "sq 1001" })).toEqual([]);
    expect(disagreements(a, { ...a, docNo: "SQ-1007", lines: [{ partNo: "6SL3244-0BB13-1PA7", qty: 2, unitPrice: 9000 }] })).toEqual(["docNo", "lines.0.partNo"]);
    expect(disagreements(a, { ...a, kind: "CUSTOMER_PO", total: 40680 })).toEqual(["kind", "total"]);
  });
  it("finds the values that are not in the PDF's own text", () => {
    const text = "Quotation SQ-1001   Tax ID 0105556000019 ...... 6SL3244-0BB13-1PA1   2   9,000.00   18,000.00   Total 19,260.00 THB and some more words to make it long enough";
    const a = doc({ docNo: "SQ-1001", subtotal: 18000, total: 19260, lines: [{ partNo: "6SL3244 0BB13 1PA1", qty: 2, unitPrice: 9000 }] });
    expect(notInText(a, text)).toEqual([]);
    expect(notInText({ ...a, docNo: "SQ-1007", total: 19280 }, text)).toEqual(["docNo", "total"]);
    expect(notInText({ ...a, docNo: "SQ-1007" }, "scan")).toEqual([]); // no text layer: nothing to check against
  });
  it("picks our own document numbers out of text", () => {
    expect(ourNumbers("这是 PRTH26113001 的报价, ref qtth 261130001 / ATH2601701")).toEqual([{ type: "PR", no: "PRTH26113001" }, { type: "QT", no: "QTTH261130001" }, { type: "A", no: "ATH2601701" }]);
    expect(ourNumbers("PATH123456 and BATH 1,000")).toEqual([]);
  });
  it("makes the model's answer safe", () => {
    const r = parseReading({ otherRequest: false, documents: [{ files: [0, 7], kind: "NOT_A_KIND", confidence: "0.9", summary: "x", refs: ["A", "A", ""], docDate: "2569-11-30", total: "1,234.50", currency: "baht", issuer: { taxId: "0-1055-56000-01-9", branchCode: "0" }, lines: [{ partNo: "P", qty: "2" }, {}], lowConfidence: ["docNo"] }] }, 1);
    const d = r.documents[0];
    expect(d.kind).toBe("OTHER");
    expect(d.files).toEqual([0]);
    expect(d.docDate).toBe("2026-11-30");
    expect(d.total).toBe(1234.5);
    expect(d.currency).toBe("THB");
    expect(d.issuer).toEqual({ taxId: "0105556000019", branchCode: "00000", name: undefined, nameLocal: undefined, address: undefined, phone: undefined, email: undefined, contactName: undefined });
    expect(d.refs).toEqual(["A"]);
    expect(d.lines).toEqual([{ partNo: "P", description: undefined, qty: 2, unit: undefined, unitPrice: undefined, amount: undefined }]);
  });
});

describe("intake — the model's answer", () => {
  it("takes the tool call, or the same JSON given as text", async () => {
    const { toolInput, readingRequest } = await import("./intake");
    const docs = { otherRequest: false, documents: [] };
    expect(toolInput({ content: [{ type: "text", text: "ok" }, { type: "tool_use", name: "report_documents", input: docs }] })).toEqual(docs);
    expect(toolInput({ content: [{ type: "text", text: `Here it is:\n${JSON.stringify(docs)}` }] })).toEqual(docs);
    expect(() => toolInput({ content: [{ type: "text", text: "I cannot read this." }] })).toThrow("INTAKE_NO_READING");
    expect("tool_choice" in readingRequest([], undefined, { name: "X" })).toBe(false); // refused by the current models
  });
});
