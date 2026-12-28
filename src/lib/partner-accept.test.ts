import { describe, expect, it } from "vitest";
import { logisticsGaps, measureGaps, oldPartsOf, readMeasures, windingSpread } from "./partner-accept";

const form = (o: Record<string, string>) => (k: string) => o[k];
describe("what a finished partner repair must say", () => {
  it("a motor needs insulation and the three winding resistances", () => {
    expect(measureGaps("MOTOR", {}, "PARTNER")).toEqual(["insulation", "rUV", "rVW", "rWU"]);
    expect(measureGaps("MOTOR", readMeasures(form({ insulation: "550", rUV: "1.21", rVW: "1.20", rWU: "1.22" })), "PARTNER")).toEqual([]);
    expect(measureGaps("VFD", {}, "PARTNER")).toEqual([]);
  });
  it("balancing that was done must carry its figures", () => {
    expect(measureGaps("MOTOR", readMeasures(form({ insulation: "550", rUV: "1", rVW: "1", rWU: "1", balanced: "on" })), "PARTNER")).toEqual(["balance"]);
    expect(measureGaps("MOTOR", readMeasures(form({ insulation: "550", rUV: "1", rVW: "1", rWU: "1", balanced: "on", balance: "G2.5 @1500 rpm" })), "PARTNER")).toEqual([]);
  });
  it("our acceptance also looks at the outside, and a fault there needs words", () => {
    expect(measureGaps("VFD", {}, "US")).toEqual(["appearance"]);
    expect(measureGaps("VFD", { appearance: "NG" }, "US")).toEqual(["appearanceNote"]);
    expect(measureGaps("VFD", { appearance: "OK" }, "US")).toEqual([]);
  });
  it("reads figures as typed and refuses nonsense", () => {
    expect(readMeasures(form({ insulation: "1,200", rUV: "abc", rVW: "-1", rWU: "0" }))).toEqual({ insulation: 1200 });
  });
  it("says how far the windings lie apart", () => {
    expect(windingSpread({ rUV: 1, rVW: 1, rWU: 1 })).toBe(0);
    expect(windingSpread({ rUV: 1.0, rVW: 1.1, rWU: 1.2 })).toBe(18.2);
    expect(windingSpread({ rUV: 1 })).toBeNull();
  });
  it("the trip back names the carrier, the person and the time; old parts one a line", () => {
    expect(logisticsGaps({})).toEqual(["carrier", "by", "at"]);
    expect(logisticsGaps({ carrier: "Van", by: "A", at: "2026-12-28T10:00" })).toEqual([]);
    expect(oldPartsOf(" bearing 6309 x2 \n\n fan cover ")).toEqual(["bearing 6309 x2", "fan cover"]);
  });
});
