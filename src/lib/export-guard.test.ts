import { describe, expect, it } from "vitest";
import { exportFinding } from "./export-guard";

describe("对外单据导出前的拦截", () => {
  it("stops a customer paper that says how the work is done", () => {
    expect(exportFinding("04", { TITLE: "Quotation", LINE_1: "电机重绕（合作维修）" })).toEqual({ kind: "INTERNAL_WORDING", field: "LINE_1", word: "合作维修" });
    expect(exportFinding("19", { NOTE: "Returned from subcontractor" })?.kind).toBe("INTERNAL_WORDING");
    expect(exportFinding("30", { REMARK: "Outsourced rewinding" })?.word.toLowerCase()).toBe("outsourced");
  });
  it("stops a placeholder that was meant to be filled in later, alone on a line", () => {
    expect(exportFinding("04", { SERIAL: "TBD" })).toEqual({ kind: "PLACEHOLDER", field: "SERIAL", word: "TBD" });
    expect(exportFinding("19", { PO: "PO 4500012345\n待补" })?.kind).toBe("PLACEHOLDER");
    expect(exportFinding("04", { DESC: "Bearing, type TBD-200 series" })).toBeNull(); // part of a real text
    expect(exportFinding("04", { BLANK: "—", NA: "N/A" })).toBeNull(); // our own blank marks
  });
  it("leaves partner-, supplier-facing and internal papers alone", () => {
    expect(exportFinding("28", { TITLE: "外送维修单" })).toBeNull();
    expect(exportFinding("24", { NOTE: "合作维修询价" })).toBeNull();
  });
  it("skips the fields named as ours", () => {
    expect(exportFinding("04", { TERMS: "We may subcontract parts of the work." }, new Set(["TERMS"]))).toBeNull();
  });
});
