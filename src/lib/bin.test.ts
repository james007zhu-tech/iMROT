import { describe, expect, it } from "vitest";
import { areaOf, byBin, cleanBin, inBin } from "./bin";

describe("库位: the shelves in the order one walks them", () => {
  it("writes a place the same way every time", () => {
    expect([cleanBin(" a-03-2 "), cleanBin("b2  上层"), cleanBin(""), cleanBin(null)]).toEqual(["A-03-2", "B2 上层", null, null]);
  });
  it("sorts by shelf with numbers as numbers; parts with no place come last", () => {
    const p = (binLocation: string | null, sku: string) => ({ binLocation, sku });
    const sorted = [p(null, "Z-1"), p("A-10-1", "X"), p("B-1", "Y"), p("A-2-3", "W"), p(null, "A-1"), p("A-2-3", "V")].sort(byBin).map((x) => `${x.binLocation ?? "-"}/${x.sku}`);
    expect(sorted).toEqual(["A-2-3/V", "A-2-3/W", "A-10-1/X", "B-1/Y", "-/A-1", "-/Z-1"]);
  });
  it("filters by area, by shelf, and for parts with no place", () => {
    expect([areaOf("A-03-2"), areaOf("B2 上层"), areaOf(null)]).toEqual(["A", "B2", ""]);
    expect([inBin("A-03-2", "a"), inBin("A-03-2", "A-03"), inBin("A-03-2", "A-0"), inBin("AB-1", "A"), inBin("B-1", "A"), inBin(null, "A")]).toEqual([true, true, false, false, false, false]);
    expect([inBin(null, "-"), inBin("A-1", "-"), inBin("A-1", ""), inBin(null, "")]).toEqual([true, false, true, true]);
  });
});
