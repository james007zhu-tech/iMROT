import { describe, expect, it } from "vitest";
import { parseBox, parseZoom, plateRect, zoomBoxes } from "./serial-zoom";

describe("second look at a nameplate (朱总 2026-12-03)", () => {
  it("takes a serial number, with or without doubt", () => {
    expect(parseZoom({ found: true, serialNumber: " 24H0871953 ", label: "No.", certain: true, doubt: "" })).toEqual({ serial: "24H0871953", certain: true, label: "No.", doubt: undefined });
    expect(parseZoom({ found: true, serialNumber: "S/N: 3G-552107-A", certain: false, doubt: "the 7 may be a 1" })).toMatchObject({ serial: "3G-552107-A", certain: false, doubt: "the 7 may be a 1" });
  });
  it("is certain only when the model says so in so many words", () => {
    expect(parseZoom({ found: true, serialNumber: "AB12345" })?.certain).toBe(false);
    expect(parseZoom({ found: true, serialNumber: "AB12345", certain: "yes" as unknown as boolean })?.certain).toBe(false);
  });
  it("refuses what is not a serial number", () => {
    for (const bad of [{ found: false, serialNumber: "12345" }, { found: true, serialNumber: "" }, { found: true, serialNumber: "AB" }, { found: true, serialNumber: "MOTOR" }, { found: true, serialNumber: "DCiT-ATH26120006" }, { found: true, serialNumber: "9".repeat(50) }, null, "x"]) expect(parseZoom(bad)).toBeNull();
  });
  it("cuts five overlapping enlargements that stay inside the picture", () => {
    const boxes = zoomBoxes(4000, 3000);
    expect(boxes).toHaveLength(5);
    for (const b of boxes) { expect(b.left).toBeGreaterThanOrEqual(0); expect(b.top).toBeGreaterThanOrEqual(0); expect(b.left + b.width).toBeLessThanOrEqual(4000); expect(b.top + b.height).toBeLessThanOrEqual(3000); expect(b.width).toBe(2400); }
    // every point of the picture is inside at least one cut-out
    for (const [x, y] of [[0, 0], [3999, 0], [0, 2999], [3999, 2999], [2000, 1500], [1700, 100], [100, 1400]]) expect(boxes.some((b) => x >= b.left && x < b.left + b.width && y >= b.top && y < b.top + b.height)).toBe(true);
  });
  it("takes the plate's place only when it is a box inside the picture", () => {
    expect(parseBox({ plate: true, box: [0.6, 0.55, 0.8, 0.7] })).toEqual({ x0: 0.6, y0: 0.55, x1: 0.8, y1: 0.7 });
    expect(parseBox({ plate: true, box: [0.8, 0.7, 0.6, 0.55] })).toEqual({ x0: 0.6, y0: 0.55, x1: 0.8, y1: 0.7 }); // corners the other way round
    expect(parseBox({ plate: true, box: [-0.2, 0, 1.4, 1] })).toEqual({ x0: 0, y0: 0, x1: 1, y1: 1 });
    for (const bad of [{ plate: false, box: [0, 0, 1, 1] }, { plate: true, box: [0.5, 0.5, 0.505, 0.9] }, { plate: true, box: [1, 2, 3] }, { plate: true, box: ["a", 0, 1, 1] }, null]) expect(parseBox(bad)).toBeNull();
  });
  it("cuts the plate with a margin, inside the picture", () => {
    const r = plateRect(4000, 3000, { x0: 0.6, y0: 0.5, x1: 0.8, y1: 0.7 }); // the box is 800 × 600 px; a fifth more on every side
    expect(Math.abs(r.left - 2240)).toBeLessThanOrEqual(1); expect(Math.abs(r.top - 1380)).toBeLessThanOrEqual(1); expect(Math.abs(r.width - 1120)).toBeLessThanOrEqual(2); expect(Math.abs(r.height - 840)).toBeLessThanOrEqual(2);
    const edge = plateRect(4000, 3000, { x0: 0, y0: 0.9, x1: 0.2, y1: 1 });
    expect(edge.left).toBe(0); expect(edge.top + edge.height).toBe(3000);
  });
});
