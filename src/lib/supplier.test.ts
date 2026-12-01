import { describe, expect, it } from "vitest";
import { columnOf, countryCodeOf, countryOfTaxId, currencyFor, thaiTaxIdFrom, webLink, parseTable, sameSupplier, splitEmails, tableToRows, taxIdProblem, toCsv, usccOk } from "./supplier";

describe("供应商档案: the rules", () => {
  it("a new supplier is paid in its country's currency by default", () => {
    expect([currencyFor("TH"), currencyFor("cn"), currencyFor("JP"), currencyFor("DE"), currencyFor("US"), currencyFor(undefined)]).toEqual(["THB", "CNY", "JPY", "EUR", "USD", "THB"]);
  });
  it("checks a tax number by its country's rule, and leaves the countries it has no rule for alone", () => {
    expect(usccOk("91350100M000100Y43")).toBe(true); // the standard's own example
    expect(usccOk("91350100M000100Y44")).toBe(false);
    expect(taxIdProblem("CN", "91350100M000100Y43")).toBeNull();
    expect(taxIdProblem("CN", "12345")).toBe("TAX_ID_NOT_USCC");
    expect(taxIdProblem("TH", "0105556000001")).toBe("TAX_ID_NOT_THAI");
    expect(taxIdProblem("TH", "")).toBeNull();
    expect(taxIdProblem("JP", "anything")).toBeNull();
    const th = thaiTaxIdFrom("010555600000");
    expect(taxIdProblem("TH", th)).toBeNull();
    expect([countryOfTaxId(th), countryOfTaxId("91350100M000100Y43"), countryOfTaxId("12345")]).toEqual(["TH", "CN", null]);
  });
  it("several e-mails typed into one field come apart; what is not an address is named", () => {
    expect(splitEmails("Sales@A.com; b@a.co.th，c@a.com")).toEqual({ good: ["sales@a.com", "b@a.co.th", "c@a.com"], bad: [] });
    expect(splitEmails("sales@a.com; not-an-email").bad).toEqual(["not-an-email"]);
    expect(splitEmails("").good).toEqual([]);
  });
  it("knows a country by its code or its name, and a shop link with or without https", () => {
    expect([countryCodeOf("th"), countryCodeOf("中国"), countryCodeOf("Japan"), countryCodeOf("Atlantis"), countryCodeOf("")]).toEqual(["TH", "CN", "JP", null, null]);
    expect([webLink("shop123.taobao.com"), webLink("https://example.com/a?b=1"), webLink("not a link"), webLink("")]).toEqual(["https://shop123.taobao.com", "https://example.com/a?b=1", null, null]);
  });
  it("the same company under two spellings is one supplier", () => {
    expect(sameSupplier("Sample Bearing Co., Ltd.", "SAMPLE BEARING COMPANY LIMITED")).toBe(true);
    expect(sameSupplier("示例轴承有限公司", "示例轴承")).toBe(true);
    expect(sameSupplier("Sample Bearing", "Sample Bearings Trading")).toBe(false);
    expect(sameSupplier("", "")).toBe(false);
  });
  it("reads a table pasted from a spreadsheet or saved as CSV, by headings in any of the three languages", () => {
    expect([columnOf("供应商"), columnOf("Tax ID"), columnOf("备注"), columnOf("店铺链接"), columnOf("โทร"), columnOf("whatever")]).toEqual(["name", "taxId", "note", "website", "phone", null]);
    expect([columnOf("nameLocal"), columnOf("leadTimeDays"), columnOf("E-mail"), columnOf("Tax ID *")]).toEqual(["nameLocal", "leadTimeDays", "email", "taxId"]);
    expect(tableToRows([["code", "name", "isPartner"], ["STH1", "Sample", "yes"]]).unknown).toEqual([]);
    const pasted = "名称\t国家\t电话\t备注\t颜色\nSample Seals Co., Ltd.\tTH\t02-000-0000\t月结 30 天\t蓝\n\n示例密封件\tCN\t\t淘宝店";
    const { rows, unknown } = tableToRows(parseTable(pasted));
    expect(unknown).toEqual(["颜色"]);
    expect(rows).toEqual([{ name: "Sample Seals Co., Ltd.", countryCode: "TH", phone: "02-000-0000", note: "月结 30 天" }, { name: "示例密封件", countryCode: "CN", note: "淘宝店" }]);
    const csv = toCsv([["name", "note"], ['Sample "Best" Co.', "line one\nline two, with a comma"]]);
    expect(parseTable(csv)).toEqual([["name", "note"], ['Sample "Best" Co.', "line one\nline two, with a comma"]]);
  });
});
