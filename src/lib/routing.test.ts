import { describe, expect, it } from "vitest";
import { DEFAULT_ROUTE, isOverride, routeOf } from "./routing";

describe("自修还是合作维修: the table and the default", () => {
  it("motors go to a partner, the rest is ours, unless the table says otherwise", () => {
    expect(routeOf("MOTOR", {})).toBe("PARTNER");
    expect(routeOf("VFD", {})).toBe("SELF");
    expect(routeOf("OTHER", {})).toBe("SELF");
    expect(routeOf("MOTOR", { MOTOR: { mode: "SELF" } })).toBe("SELF");
    expect(routeOf("PLC", { PLC: { mode: "PARTNER" } })).toBe("PARTNER");
    expect(Object.keys(DEFAULT_ROUTE)).toHaveLength(7);
  });
  it("a different way, or a different partner than the table's, is an override that needs a reason", () => {
    expect(isOverride({ mode: "SELF" }, { mode: "SELF" })).toBe(false);
    expect(isOverride({ mode: "SELF" }, { mode: "PARTNER", partnerId: "p1" })).toBe(true);
    expect(isOverride({ mode: "PARTNER", partnerId: "p1" }, { mode: "PARTNER", partnerId: "p1" })).toBe(false);
    expect(isOverride({ mode: "PARTNER", partnerId: "p1" }, { mode: "PARTNER", partnerId: "p2" })).toBe(true);
    expect(isOverride({ mode: "PARTNER", partnerId: null }, { mode: "PARTNER", partnerId: "p2" })).toBe(false); // the table names nobody: picking one is not going against it
  });
});
