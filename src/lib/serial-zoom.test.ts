import { describe, expect, it } from "vitest";
import { parseZoom, zoomBoxes } from "./serial-zoom";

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
});
