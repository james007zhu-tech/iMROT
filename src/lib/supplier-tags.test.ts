import { describe, expect, it } from "vitest";
import { canonCategory, categoriesInText, cleanCategories, mainFirst, similarCategories, wordHitsCategory } from "./supplier-tags";

describe("供货品类", () => {
  it("one tag for the ways people write it", () => {
    for (const w of ["igbt", "IGBT", "功率模块", "IGBT模块", " igbt/功率模块 "]) expect(canonCategory(w)).toBe("IGBT/功率模块");
    expect(canonCategory("Bearing")).toBe("轴承");
    expect(canonCategory("激光打标")).toBe("激光打标");
  });
  it("reads candidates from a file's words and from a PRTH line", () => {
    expect(categoriesInText("SKF, NSK bearings and grease")).toEqual(expect.arrayContaining(["轴承", "包装/耗材"]));
    expect(categoriesInText("IGBT FP40R12KT3 全新")).toContain("IGBT/功率模块");
    expect(categoriesInText("FP40R12KT3")).toEqual(["IGBT/功率模块"]);
    expect(categoriesInText("SKM300GB128D x2")).toContain("IGBT/功率模块");
    expect(categoriesInText("Electric company, Bangkok")).toEqual([]);
    expect(categoriesInText("电机维修、绕线")).toEqual(["电机维修"]);
    expect(categoriesInText("卖电机，也做电机维修")).toEqual(expect.arrayContaining(["电机", "电机维修"]));
    expect(categoriesInText("")).toEqual([]);
  });
  it("shows look-alikes before a new tag", () => {
    expect(similarCategories("IGBT模组")).toContain("IGBT/功率模块");
    expect(similarCategories("轴承座", ["轴承"])).toContain("轴承");
  });
  it("主力 only among the chosen; no doubles", () => {
    expect(cleanCategories(["igbt", "IGBT模块", "轴承"], ["功率模块", "电容"])).toEqual({ categories: ["IGBT/功率模块", "轴承"], mainCategories: ["IGBT/功率模块"] });
  });
  it("a search word finds by tag or its other names; 主力 first", () => {
    const a = { categories: ["IGBT/功率模块"], mainCategories: [] }, b = { categories: ["IGBT/功率模块", "电容"], mainCategories: ["IGBT/功率模块"] }, c = { categories: ["轴承"], mainCategories: ["轴承"] };
    expect(wordHitsCategory("igbt", a)).toBe("IGBT/功率模块");
    expect(wordHitsCategory("功率", a)).toBe("IGBT/功率模块");
    expect(wordHitsCategory("capacitor", b)).toBe("电容");
    expect(wordHitsCategory("igbt", c)).toBeNull();
    expect(mainFirst([a, b], ["IGBT/功率模块"])[0]).toBe(b);
  });
});

import { CATEGORY_POOL as POOL, TAG_NAMES, tagName, canonCategory as canon } from "./supplier-tags";
describe("a tag's name follows the language of the page (朱总 2026-12-29)", () => {
  it("every tag of the pool has an English and a Thai name; Chinese is the tag itself", () => {
    for (const c of POOL) { expect(TAG_NAMES[c.tag]?.en, c.tag).toBeTruthy(); expect(TAG_NAMES[c.tag]?.th, c.tag).toBeTruthy(); }
    expect(tagName("整流桥/可控硅", "en")).toBe("Rectifiers / thyristors");
    expect(tagName("整流桥/可控硅", "zh")).toBe("整流桥/可控硅");
    expect(/[\u4e00-\u9fff]/.test(Object.values(TAG_NAMES).map((n) => n.en + n.th).join(""))).toBe(false);
  });
  it("a tag added later shows its kept name, else as typed", () => {
    expect(tagName("碳刷", "en", { 碳刷: "Carbon brushes" })).toBe("Carbon brushes");
    expect(tagName("碳刷", "en")).toBe("碳刷");
  });
  it("typed in English or Thai, the name is the tag — never a second tag for the same thing", () => {
    expect(canon("Rectifiers")).toBe("整流桥/可控硅");
    expect(canon("ตลับลูกปืน")).toBe("轴承");
    expect(canon("lifting equipment")).toBe("起重设备");
  });
});
