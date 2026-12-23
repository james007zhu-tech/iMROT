import { describe, expect, it } from "vitest";
import { NO_BRANCH, branchOrHead, chosenBranch, taxBranch, taxBranchEn } from "./tax-branch";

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
  it("nothing on file and nothing chosen is the head office; chosen 'print nothing' stays nothing (朱总 2026-12-23)", () => {
    expect(taxBranch(branchOrHead(null))).toBe("สำนักงานใหญ่  Head Office (00000)"); expect(taxBranchEn(branchOrHead(""))).toBe("Head Office (00000)");
    expect(taxBranch(branchOrHead("00002"))).toBe("สาขาที่ 00002  Branch No. 00002");
    expect(taxBranch(branchOrHead(NO_BRANCH))).toBe("");
  });
  it("what is chosen on the invoice form is what the tax invoice keeps", () => {
    expect(chosenBranch("HEAD", "")).toBe("00000");
    expect(chosenBranch("BRANCH", "1")).toBe("00001"); expect(chosenBranch("BRANCH", "00012")).toBe("00012");
    expect(() => chosenBranch("BRANCH", "")).toThrow("BRANCH_NO_REQUIRED"); expect(() => chosenBranch("BRANCH", "00000")).toThrow("BRANCH_NO_REQUIRED");
    expect(chosenBranch("NONE", "")).toBe(NO_BRANCH); expect(taxBranch(NO_BRANCH)).toBe(""); // chosen: nothing is printed
    expect(chosenBranch("", "")).toBeUndefined();
  });
});
