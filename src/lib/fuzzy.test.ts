import { describe, expect, it } from "vitest";
import { fuzzyFilter, fuzzyScore } from "./fuzzy";

describe("fuzzy match for searchable drop-downs", () => {
  it("ignores case, spaces and punctuation", () => {
    expect(fuzzyScore("ATH26031928 · MR-J4-350B · 成型机 · S/N DUM202603ZCSP001", "j4350")).not.toBeNull();
    expect(fuzzyScore("ZHONGCE RUBBER (THAILAND) COMPANY LIMITED", "zhongce rubber")).not.toBeNull();
    expect(fuzzyScore("成型机-H440", "成型 h440")).not.toBeNull();
  });
  it("needs every word", () => {
    expect(fuzzyScore("MR-J4-350B 成型机", "j4 硫化")).toBeNull();
  });
  it("finds letters in order for 3+ characters, not for 2", () => {
    expect(fuzzyScore("Zhongce Rubber", "zcr")).not.toBeNull();
    expect(fuzzyScore("Zhongce Rubber", "zr")).toBeNull();
  });
  it("ranks a run of characters before scattered ones, a start before a middle", () => {
    const got = fuzzyFilter(["Honglin Electric", "Linglong Tire", "Lin Ltd"], "lin", (x) => x);
    expect(got).toEqual(["Linglong Tire", "Lin Ltd", "Honglin Electric"]); // the two that start with it first, in their own order
    expect(fuzzyFilter(["a1b2c3", "xabc"], "abc", (x) => x)).toEqual(["xabc", "a1b2c3"]);
  });
  it("returns everything in order when nothing is typed", () => {
    expect(fuzzyFilter(["b", "a"], "  ", (x) => x)).toEqual(["b", "a"]);
  });
});
