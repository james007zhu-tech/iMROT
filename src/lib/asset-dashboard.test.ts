import { describe, expect, it } from "vitest";
import { bandLabel, bandOf, categoryOf, matches, maxKw, prioOf, readFilter, stageOf, summarize, withFilter, type AssetFact } from "./asset-dashboard";

const f = (p: Partial<AssetFact>): AssetFact => ({ id: Math.random().toString(36).slice(2), plant: "P1", loc: "Line A", cat: "LV", kw: 7.5, volt: "380", stage: "ACTIVE", prio: 0, brand: "Maker A", series: "S1", plate: true, photo: false, load: null, open: false, ...p });

describe("电气设备仪表盘: reading the ledger", () => {
  it("the ledger's type code is the category; without one, our own type; an unknown code is control gear", () => {
    expect(categoryOf("sv", "VFD")).toBe("SV");
    expect(categoryOf(null, "MOTOR")).toBe("MOTOR");
    expect(categoryOf("TH", "VFD")).toBe("CTRL");
    expect(categoryOf("触摸屏", "OTHER")).toBe("CTRL");
  });
  it("lifecycle stage and priority are read from how the ledger words them", () => {
    expect(stageOf("活跃期（主推，正式售卖）")).toBe("ACTIVE");
    expect(stageOf("退市期（不再提供新备件）")).toBe("EOL");
    expect(stageOf("衰退期（只供应备件）")).toBe("DECLINE");
    expect(stageOf("")).toBe("NONE");
    expect(prioOf("一类（停机直接导致停产）")).toBe(1);
    expect(prioOf(null)).toBe(0);
  });
  it("power bands: the upper edge belongs to the band", () => {
    expect(bandOf(0.75)).toBe(0);
    expect(bandOf(0.76)).toBe(1);
    expect(bandOf(400)).toBe(5);
    expect(bandOf(401)).toBe(6);
    expect(bandLabel(0)).toBe("≤ 0.75");
    expect(bandLabel(6)).toBe("> 400");
    expect(bandLabel(2)).toBe("3.7 – 15");
  });
});

describe("电气设备仪表盘: the figures", () => {
  const all = [
    f({ plant: "P1", cat: "LV", kw: 7.5 }), f({ plant: "P1", cat: "SV", kw: 2, stage: "EOL", series: "Old servo", prio: 1 }),
    f({ plant: "P2", cat: "SV", kw: 45000, stage: "EOL", series: "Old servo" }), // watts typed as kW
    f({ plant: "P2", cat: "MV", kw: 3500, volt: "6000", open: true, loc: "Mixer 1" }), f({ plant: null, cat: "MOTOR", kw: null, loc: null, brand: null, series: null, plate: false, stage: "NONE" }),
  ];
  it("an unbelievable power is counted as to check and kept out of the total and the bands", () => {
    const s = summarize(all, {});
    expect(maxKw("SV")).toBe(400);
    expect(s.total).toBe(5);
    expect(s.kw).toBe(7.5 + 2 + 3500);
    expect(s.kwKnown).toBe(3);
    expect(s.kwToCheck).toBe(1);
    expect(s.bands.reduce((n, b) => n + b.n, 0)).toBe(3);
    expect(s.bands[6]).toMatchObject({ n: 1, kw: 3500 });
  });
  it("tiles, bars and the list behind a bar are the same machines", () => {
    const s = summarize(all, {});
    expect(s.byPlant.map((r) => [r.key, r.n])).toEqual([["P1", 2], ["P2", 2], ["-", 1]]);
    expect(s.plants).toBe(2);
    expect(s.lines).toBe(3); // P1 Line A, P2 Line A, P2 Mixer 1 — a place is counted within its plant
    expect(s.open).toBe(1);
    expect(s.critical).toBe(1);
    expect(s.aging).toBe(2);
    expect(s.agingSeries[0]).toMatchObject({ key: "Old servo", n: 2 });
    expect(s.plate).toBe(4);
    const p2 = summarize(all, { plant: "P2" });
    expect(p2.total).toBe(2);
    expect(p2.ids.length).toBe(2);
    expect(summarize(all, { plant: "-" }).total).toBe(1);
    expect(summarize(all, { cat: "SV", stage: "EOL" }).total).toBe(2);
    expect(summarize(all, { check: "1" }).total).toBe(1);
    expect(summarize(all, { kw: "6" }).total).toBe(1);
    expect(summarize(all, { open: "1" }).ids).toEqual([all[3].id]);
    expect(matches(all[4], { brand: "-" })).toBe(true);
  });
  it("lines are counted per plant", () => {
    expect(summarize([f({ plant: "P1", loc: "A" }), f({ plant: "P2", loc: "A" }), f({ plant: "P2", loc: "A" })], {}).lines).toBe(2);
  });
  it("filters live in the address: set, change, take off; unknown keys are not read", () => {
    expect(withFilter("/portal/dashboard", { plant: "P1" }, { cat: "SV" })).toBe("/portal/dashboard?plant=P1&cat=SV");
    expect(withFilter("/portal/dashboard", { plant: "P1", cat: "SV" }, { plant: undefined })).toBe("/portal/dashboard?cat=SV");
    expect(withFilter("/portal/assets", {}, {})).toBe("/portal/assets");
    expect(readFilter({ plant: "P4", q: "x", cat: ["a", "b"] })).toEqual({ plant: "P4" });
  });
});
