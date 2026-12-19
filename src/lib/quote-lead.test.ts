import { describe, expect, it } from "vitest";
import { deliverTo, descWithSku, leadCell, leadTerms, withCustomerDoc, refLines, withPartNo } from "./quote-lead";

describe("工期 on the quotation (朱总 2026-12-12)", () => {
  it("prints the days in both languages, a dash when none was written", () => {
    expect(leadCell(15)).toBe("15 days\n15 วัน");
    expect(leadCell(1)).toBe("1 day\n1 วัน");
    expect(leadCell(0)).toBe("In stock\nมีสินค้าพร้อมส่ง"); // 现货, not "0 days" (朱总 2026-12-16)
    expect(leadCell(null)).toBe("—"); expect(leadCell(undefined)).toBe("—");
  });
  it("says once what the days count from, for the kinds of line there are", () => {
    const repair = leadTerms([{ leadDays: 12, assetCode: "ATH26120013" }, { leadDays: null }]);
    expect(repair).toContain("leaves your site until it is returned"); expect(repair).not.toContain("Goods:");
    const goods = leadTerms([{ leadDays: 7 }]);
    expect(goods).toContain("receipt of your purchase order"); expect(goods).not.toContain("Repair work");
    expect(leadTerms([{ leadDays: 12, assetCode: "A" }, { leadDays: 7 }]).split("\n")).toHaveLength(4);
    expect(leadTerms([{ leadDays: null, assetCode: "A" }, {}])).toContain("To be confirmed");
    // 现货: all in stock → said once; with timed lines the in-stock ones add nothing
    expect(leadTerms([{ leadDays: 0 }, { leadDays: 0 }])).toContain("In stock: delivered after receipt");
    expect(leadTerms([{ leadDays: 0 }, { leadDays: 7 }])).toBe(leadTerms([{ leadDays: 7 }]));
    // the rewinding quotation: the machine is named in the wording, not in the line's own field
    const worded = leadTerms([{ leadDays: 12, description: "电机重绕 / Motor rewinding\nYE2-132S2-2*7.5kW\nCGSQ0057 · ATH26120013" }]);
    expect(worded).toContain("Repair work"); expect(worded).not.toContain("Goods:");
    // an order that is about machines: every timed line counts from the machine leaving
    expect(leadTerms([{ leadDays: 12, description: "Rewinding" }], true)).not.toContain("Goods:");
  });
  it("does not print the part number a second time", () => {
    expect(descWithSku("电机重绕 / Motor rewinding\nYE2-132S2-2*7.5kW (2极 / 2-pole)", "YE2-132S2-2")).not.toContain("SKU");
    expect(descWithSku("Motor rewinding ye2 132s2-2", "YE2-132S2-2")).not.toContain("SKU"); // spelled with other separators
    expect(descWithSku("Shielded motor cable 4×2.5", "LAP-1136404")).toBe("Shielded motor cable 4×2.5\nSKU LAP-1136404");
    expect(descWithSku("Bracket", null)).toBe("Bracket"); expect(descWithSku("Bracket", "  ")).toBe("Bracket");
  });
  it("does not repeat the customer's name as the place of delivery", () => {
    expect(deliverTo(null, ["SAMPLE NEW MATERIALS COMPANY LIMITED"])).toEqual(["Delivered to your site", "ส่งถึงสถานที่ของท่าน"]);
    expect(deliverTo("Sample New Materials Company Limited", ["SAMPLE NEW MATERIALS COMPANY LIMITED", null])[0]).toBe("Delivered to your site");
    expect(deliverTo("Plant 2, Pluak Daeng", ["SAMPLE NEW MATERIALS COMPANY LIMITED"])).toEqual(["Delivered to your plant: Plant 2, Pluak Daeng", "ส่งถึงโรงงานของท่าน: Plant 2, Pluak Daeng"]);
  });
  it("prints the customer's own document number under the line, once", () => {
    expect(withCustomerDoc("直流调速器维修 / DC drive repair\nABB DCS800-S02-1190-05-0", "CGSQ202608000245")).toBe("直流调速器维修 / DC drive repair\nABB DCS800-S02-1190-05-0\nYour doc. no. CGSQ202608000245");
    expect(withCustomerDoc("电机重绕 / Motor rewinding\nCGSQ202611000057 · ATH26120013", "CGSQ202611000057")).not.toContain("Your doc. no."); // already in the wording
    expect(withCustomerDoc("Repair", null)).toBe("Repair"); expect(withCustomerDoc("Repair", "  ")).toBe("Repair");
  });
});

describe("客户料号 and the customer's numbers on the customer's papers", () => {
  it("puts the part number under the line once, and nothing when there is none", () => {
    expect(withPartNo("Repair of blower", "ZC-BL-300-017")).toBe("Repair of blower\nCustomer Part No. ZC-BL-300-017");
    expect(withPartNo("Repair of blower ZC-BL-300-017", "ZC-BL-300-017")).toBe("Repair of blower ZC-BL-300-017");
    expect(withPartNo("Repair of blower", "  ")).toBe("Repair of blower");
    expect(withPartNo("Repair of blower", null)).toBe("Repair of blower");
  });
  it("lists request and inquiry numbers as lines of their own; none gives no line", () => {
    expect(refLines({ requestNos: ["SQ1"], inquiryNos: ["XJ1", "XJ2"] })).toEqual(["Request No. SQ1", "Inquiry No. XJ1", "Inquiry No. XJ2"]);
    expect(refLines({ requestNos: [], inquiryNos: [] })).toEqual([]);
  });
});
