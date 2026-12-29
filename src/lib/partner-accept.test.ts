import { describe, expect, it } from "vitest";
import { balancePermitted, balanceVerdict, logisticsGaps, measureGaps, oldPartsOf, readMeasures, windingSpread } from "./partner-accept";

const form = (o: Record<string, string>) => (k: string) => o[k];
describe("what a finished partner repair must say", () => {
  it("a motor needs insulation and the three winding resistances", () => {
    expect(measureGaps("MOTOR", {}, "PARTNER")).toEqual(["insulation", "rUV", "rVW", "rWU"]);
    expect(measureGaps("MOTOR", readMeasures(form({ insulation: "550", rUV: "1.21", rVW: "1.20", rWU: "1.22" })), "PARTNER")).toEqual([]);
    expect(measureGaps("VFD", {}, "PARTNER")).toEqual([]);
  });
  it("balancing that was done must carry its set of figures — one line of words no longer does", () => {
    const motor = { insulation: "550", rUV: "1", rVW: "1", rWU: "1", balanced: "on" };
    expect(measureGaps("MOTOR", readMeasures(form(motor)), "PARTNER")).toEqual(["balGrade", "balMass", "balRated", "balSpeed", "balP1r", "balP2r"]);
    expect(measureGaps("MOTOR", readMeasures(form({ ...motor, balance: "G2.5 @1500 rpm" })), "PARTNER")).toEqual(["balGrade", "balMass", "balRated", "balSpeed", "balP1r", "balP2r"]);
    const full = { ...motor, balGrade: "2.5", balMass: "12.5", balRated: "1450", balSpeed: "800", balP1i: "350", balP1r: "45", balP1a: "120", balP2r: "0" };
    const m = readMeasures(form(full));
    expect(measureGaps("MOTOR", m, "PARTNER")).toEqual([]);
    expect(m.bal).toEqual({ grade: 2.5, mass: 12.5, ratedSpeed: 1450, speed: 800, p1Initial: 350, p1Residual: 45, p1Angle: 120, p2Residual: 0, planes: 2 });
    // one correction plane: the second plane is not asked
    expect(measureGaps("MOTOR", readMeasures(form({ ...motor, balPlanes: "1", balGrade: "6.3", balMass: "4", balRated: "2900", balSpeed: "900", balP1r: "30" })), "PARTNER")).toEqual([]);
    // nothing is read about balancing when the box is not ticked
    expect(readMeasures(form({ balGrade: "2.5", balMass: "12" })).bal).toBeUndefined();
  });
  it("what is permitted follows from G, the rotor's mass and its service speed (ISO 21940-11)", () => {
    // U_per = 9549 · 2.5 · 12.5 / 1450 = 205.8 g·mm, half on each plane
    expect(balancePermitted({ grade: 2.5, mass: 12.5, ratedSpeed: 1450 })).toEqual({ total: 205.8, perPlane: 102.9 });
    expect(balancePermitted({ grade: 2.5, mass: 12.5, ratedSpeed: 1450, planes: 1 })).toEqual({ total: 205.8, perPlane: 205.8 });
    expect(balancePermitted({ grade: 2.5 })).toBeNull();
    const b = { grade: 2.5, mass: 12.5, ratedSpeed: 1450, speed: 800, planes: 2 as const, p1Residual: 45, p2Residual: 130 };
    expect(balanceVerdict(b)).toEqual({ ok: false, planes: [{ plane: 1, residual: 45, permitted: 102.9, ok: true }, { plane: 2, residual: 130, permitted: 102.9, ok: false }] });
    expect(balanceVerdict({ ...b, p2Residual: 60 })?.ok).toBe(true);
    expect(balanceVerdict({ grade: 2.5, mass: 12.5, ratedSpeed: 1450 })).toBeNull();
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
