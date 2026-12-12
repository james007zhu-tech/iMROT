import { describe, expect, it } from "vitest";
import { planRenumber } from "./employee-renumber";
import { countryFromEmployeeCode, formatNumber, kindOfEmployeeCode, parseNumber, payslipNo, periodKey } from "./numbering";

const row = (code: string, name = code, kind: "CARBON" | "SILICON" = "CARBON") => ({ id: `id-${code}`, code, name, kind });
const map = (p: ReturnType<typeof planRenumber>) => Object.fromEntries(p.map((x) => [x.from, x.to]));

describe("碳基员工 ECTH / 硅基员工 ESTH (朱总 2026-12-12)", () => {
  it("numbers a new file by the year and three digits, no month", () => {
    expect(formatNumber("EC", "TH", new Date("2026-12-12T03:00:00Z"), 11)).toBe("ECTH26011");
    expect(formatNumber("ES", "TH", new Date("2027-01-05T03:00:00Z"), 1)).toBe("ESTH27001");
    expect(periodKey("EC", new Date("2026-03-01T03:00:00Z"))).toBe("26");
    expect(parseNumber("ECTH26011")).toMatchObject({ prefix: "EC", country: "TH", period: "26", serial: 11, tier: "master" });
    expect(parseNumber("ESTH27001")).toMatchObject({ prefix: "ES", serial: 1 });
  });
  it("reads the kind and the country from a number, and still reads the numbers issued before", () => {
    expect([kindOfEmployeeCode("ECTH26002"), kindOfEmployeeCode("ESTH26001"), kindOfEmployeeCode("ETH26002"), kindOfEmployeeCode("ETH2611001")]).toEqual(["CARBON", "SILICON", null, null]);
    for (const c of ["ECTH26002", "ESTH26001", "ETH26002", "ETH2611001", "ECVN27010"]) expect(countryFromEmployeeCode(c)).toBe(c.includes("VN") ? "VN" : "TH");
    expect(() => countryFromEmployeeCode("EXTH26001")).toThrow(/Not a valid employee code/);
    expect(payslipNo("2026-12", "ECTH26002")).toBe(payslipNo("2026-12", "ETH26002")); // a person's payslips keep their number
  });
  it("keeps the three digits a person already goes by", () => {
    expect(map(planRenumber([row("ETH26002"), row("ETH26004"), row("ETH26010"), row("ETH2611001")]))).toEqual({ ETH26002: "ECTH26002", ETH26004: "ECTH26004", ETH26010: "ECTH26010", ETH2611001: "ECTH26001" });
  });
  it("when two old numbers would become the same, the short one keeps it and the other takes the lowest free one", () => {
    const p = planRenumber([row("ETH2610001"), row("ETH2611001"), row("ETH26001"), row("ETH26002")]);
    expect(map(p)).toEqual({ ETH26001: "ECTH26001", ETH26002: "ECTH26002", ETH2610001: "ECTH26003", ETH2611001: "ECTH26004" });
    expect(p.find((x) => x.from === "ETH2610001")?.kept).toBe(false);
    expect(new Set(p.map((x) => x.to)).size).toBe(4);
  });
  it("numbers the silicon-based in a series of their own, from 001", () => {
    const p = planRenumber([row("ETH26002"), row("ETH26011", "Mango"), row("ETH26012", "Helper"), row("ETH2611001")], new Set(["ETH26011", "ETH26012"]));
    expect(map(p)).toEqual({ ETH26002: "ECTH26002", ETH2611001: "ECTH26001", ETH26011: "ESTH26001", ETH26012: "ESTH26002" });
    expect(p.filter((x) => x.kind === "SILICON").map((x) => x.name)).toEqual(["Mango", "Helper"]);
  });
  it("leaves a file alone that already carries the right number, and moves one whose kind changed", () => {
    expect(planRenumber([row("ECTH26002"), row("ESTH26001", "Mango", "SILICON")])).toEqual([]);
    expect(map(planRenumber([row("ECTH26001"), row("ECTH26002"), row("ECTH26003", "Helper", "SILICON"), row("ESTH26001", "Mango", "SILICON")]))).toEqual({ ECTH26003: "ESTH26002" });
    expect(map(planRenumber([row("ECTH26001"), row("ESTH26004", "A person after all", "CARBON")]))).toEqual({ ESTH26004: "ECTH26004" });
    // a number that was once somebody's is not given out again
    expect(map(planRenumber([row("ECTH26001"), row("ESTH26004", "A person after all", "CARBON")], new Set(), ["ECTH26004", "ECTH26002"]))).toEqual({ ESTH26004: "ECTH26003" });
    // a new hire of another year starts that year's own series
    expect(map(planRenumber([row("ETH26002"), row("ETH27001")]))).toEqual({ ETH26002: "ECTH26002", ETH27001: "ECTH27001" });
  });
});
