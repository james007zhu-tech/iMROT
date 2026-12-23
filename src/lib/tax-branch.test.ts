import { describe, expect, it } from "vitest";
import { dmyDates, taxBranch, taxBranchEn } from "./tax-branch";

describe("how a tax paper names the buyer's place of business (ประกาศอธิบดีฯ ฉบับที่ 199)", () => {
  it("the head office is said in words with its number", () => {
    expect(taxBranch("00000")).toBe("สำนักงานใหญ่  Head Office (00000)");
    expect(taxBranch("0000")).toBe("สำนักงานใหญ่  Head Office (00000)"); // typed short
    expect(taxBranchEn("00000")).toBe("Head Office (00000)");
  });
  it("a branch is its five digits", () => {
    expect(taxBranch("00001")).toBe("สาขาที่ 00001  Branch No. 00001");
    expect(taxBranch("12")).toBe("สาขาที่ 00012  Branch No. 00012");
    expect(taxBranchEn("00003")).toBe("Branch No. 00003");
  });
  it("no number on file prints nothing — never a head office we assumed", () => {
    expect(taxBranch(null)).toBe(""); expect(taxBranch("")).toBe(""); expect(taxBranchEn(undefined)).toBe("");
  });
  it("dates read day/month/year", () => {
    expect(dmyDates("2026-12-23")).toBe("23/12/2026");
    expect(dmyDates("30 วัน\ndue 2027-01-22")).toBe("30 วัน\ndue 22/01/2027");
    expect(dmyDates(["2026-12-23", "x"])).toEqual(["23/12/2026", "x"]);
    expect(dmyDates("TITH26122301")).toBe("TITH26122301"); expect(dmyDates(5)).toBe(5);
  });
});
