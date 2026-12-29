import { describe, expect, it } from "vitest";
import { kindsFrom } from "./photo-kinds";

describe("sorting a machine's photos", () => {
  it("takes the model's word per photo, in order", () => {
    expect(kindsFrom({ kinds: ["NAMEPLATE", "overview", "Location"] }, 3)).toEqual(["NAMEPLATE", "OVERVIEW", "LOCATION"]);
  });
  it("anything not said, or said in a word we do not know, is OTHER — never a guess", () => {
    expect(kindsFrom({ kinds: ["NAMEPLATE", "PLATE"] }, 4)).toEqual(["NAMEPLATE", "OTHER", "OTHER", "OTHER"]);
    expect(kindsFrom(null, 2)).toEqual(["OTHER", "OTHER"]);
    expect(kindsFrom({ kinds: "NAMEPLATE" }, 1)).toEqual(["OTHER"]);
  });
});
