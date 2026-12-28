import { describe, expect, it } from "vitest";
import { goodsPt, labelHtml, namePt, packagesOf, MAX_LINES, type LabelData } from "./delivery-label";

const base: LabelData = {
  dnNo: "DNTH26122801", orderNo: "QTTH261228004", deliverOn: "2026-12-28", driver: "Demo Driver",
  customer: "Demo Rubber Co., Ltd.", plant: "Plant 2", address: "1 Demo Road", contact: "Demo Person", phone: "000",
  customerPo: "PO-1", customerRfq: "RFQ-1", customerGr: "GR-1",
  lines: [{ description: "Repaired inverter 75 kW", qty: 1, assetCode: "ATH26120004", serial: "SN-1" }], packages: 2,
  sender: { name: "DEMO SENDER CO., LTD.", address: "2 Demo Road", phone: "111" }, logo: "data:image/png;base64,AA==", qr: "data:image/png;base64,AA==", back: "/service-orders/QTTH261228004/deliver/DNTH26122801",
};
const bar = { back: "Back", print: "Print", hint: "A5" };

describe("delivery label (rule 124)", () => {
  it("one A5 page per package, numbered", () => {
    const h = labelHtml(base, bar);
    expect(h.match(/<section class="lab">/g)).toHaveLength(2);
    expect(h).toContain("1 / 2"); expect(h).toContain("2 / 2");
    expect(h).toContain("size:148mm 210mm");
  });
  it("carries every number the customer's store asks for", () => {
    const h = labelHtml(base, bar);
    for (const v of ["DNTH26122801", "QTTH261228004", "PO-1", "RFQ-1", "GR-1", "Demo Rubber Co., Ltd.", "Repaired inverter 75 kW", "ATH26120004", "SN-1", "2026-12-28"]) expect(h).toContain(v);
  });
  it("escapes what people typed", () => {
    const h = labelHtml({ ...base, customer: `<script>x</script> & "Co"`, customerGr: "<b>1</b>", lines: [{ description: "<img src=x onerror=1>", qty: 1 }] }, bar);
    expect(h).not.toContain("<script>x"); expect(h).not.toContain("<img src=x"); expect(h).not.toContain("<b>1</b>");
    expect(h).toContain("&lt;script&gt;");
  });
  it("keeps packages within 1…50 and whole", () => {
    expect(packagesOf(undefined)).toBe(1); expect(packagesOf("0")).toBe(1); expect(packagesOf("-3")).toBe(1); expect(packagesOf("abc")).toBe(1);
    expect(packagesOf("3.9")).toBe(3); expect(packagesOf(999)).toBe(50);
    expect(labelHtml({ ...base, packages: 999 }, bar).match(/<section class="lab">/g)).toHaveLength(50);
  });
  it("sets the goods and the consignee as large as they fit", () => {
    expect(goodsPt(1, 20)).toBeGreaterThan(goodsPt(1, 60)); expect(goodsPt(1, 20)).toBeGreaterThan(goodsPt(3, 20)); expect(goodsPt(8, 20)).toBeGreaterThanOrEqual(10.5);
    expect(namePt(20)).toBeGreaterThan(namePt(70));
  });
  it("lists at most eight lines and says how many more", () => {
    const lines = Array.from({ length: MAX_LINES + 3 }, (_, i) => ({ description: `Item ${i + 1}`, qty: 1 }));
    const h = labelHtml({ ...base, packages: 1, lines }, bar);
    expect(h).toContain("Item 8"); expect(h).not.toContain("Item 9"); expect(h).toContain("+ 3 more");
  });
  it("prints nothing for a number that is not there, and never a price", () => {
    const h = labelHtml({ ...base, customerPo: undefined, customerRfq: undefined, customerGr: undefined }, bar);
    expect(h).not.toContain("undefined"); expect(h).not.toContain("null");
    expect(h).not.toMatch(/THB|฿|price|amount|total/i);
  });
});
