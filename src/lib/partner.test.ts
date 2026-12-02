import { describe, expect, it } from "vitest";
import { nextPartnerLogin, partnerQuoteLines } from "./partner";

describe("供应商门户: the rules", () => {
  it("sign-in names run on per supplier and are never reused", () => {
    expect(nextPartnerLogin("STH2611001", [])).toBe("STH2611001-1");
    expect(nextPartnerLogin("sth2611001", ["STH2611001-1", "STH2611001-3", "STH2611002-9", null])).toBe("STH2611001-4");
  });
  it("every machine is priced or declared not repairable; at least one is priced", () => {
    const lines = [{ lineNo: 1 }, { lineNo: 2 }];
    expect(partnerQuoteLines(lines, [{ lineNo: 1, price: 4500.456 }, { lineNo: 2, cannot: true }])).toEqual([{ lineNo: 1, unitPrice: 4500.46 }]);
    expect(() => partnerQuoteLines(lines, [{ lineNo: 1, price: 4500 }])).toThrow("PARTNER_QUOTE_LINE:2");
    expect(() => partnerQuoteLines(lines, [{ lineNo: 1, price: 0 }, { lineNo: 2, price: 10 }])).toThrow("PARTNER_QUOTE_LINE:1");
    expect(() => partnerQuoteLines(lines, [{ lineNo: 1, cannot: true }, { lineNo: 2, cannot: true }])).toThrow("PARTNER_QUOTE_NOTHING");
  });
});
