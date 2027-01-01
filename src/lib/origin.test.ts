import { describe, expect, it } from "vitest";
import { originText, readOrigin } from "./origin";

describe("联系人籍贯", () => {
  it("country and province are required; city and district are not", () => {
    expect(readOrigin({ originCountry: "cn", originProvince: " 湖南 " })).toEqual({ ok: true, data: { originCountry: "CN", originProvince: "湖南", originCity: null, originDistrict: null } });
    expect(readOrigin({ originCountry: "TH" })).toEqual({ ok: false, error: "CONTACT_ORIGIN_REQUIRED" });
    expect(readOrigin({ originProvince: "Rayong" })).toEqual({ ok: false, error: "CONTACT_ORIGIN_REQUIRED" });
    expect(readOrigin({})).toEqual({ ok: false, error: "CONTACT_ORIGIN_REQUIRED" });
    expect(readOrigin({ originCountry: "ZZ", originProvince: "x" })).toEqual({ ok: false, error: "CONTACT_ORIGIN_COUNTRY_UNKNOWN" });
  });
  it("a contact caught in passing may have none — but not half of one", () => {
    expect(readOrigin({}, false)).toEqual({ ok: true, data: { originCountry: null, originProvince: null, originCity: null, originDistrict: null } });
    expect(readOrigin({ originCity: "岳阳" }, false)).toEqual({ ok: false, error: "CONTACT_ORIGIN_REQUIRED" });
  });
  it("reads in one line, in the reader's language", () => {
    const k = { originCountry: "CN", originProvince: "湖南", originCity: "岳阳", originDistrict: "华容" };
    expect(originText(k, "zh")).toBe("中国 · 湖南 · 岳阳 · 华容");
    expect(originText({ originCountry: "TH", originProvince: "Rayong" }, "en")).toBe("Thailand · Rayong");
    expect(originText({}, "zh")).toBe("");
  });
});
