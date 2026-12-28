import { describe, expect, it } from "vitest";
import { draftConclusion } from "./inth-conclusion";

describe("the conclusion the system writes first", () => {
  it("is put together from what is already on the form", () => {
    const s = draftConclusion({ findings: "绕组烧毁。\n轴承异响", cause: "过载。", plan: "重绕线圈并更换轴承", parts: ["6309 轴承 ×2", "6309 轴承 ×2", "绝缘漆"] });
    expect(s).toBe("检测结论：绕组烧毁。；轴承异响。原因判断：过载。处理：重绕线圈并更换轴承。需要备件：6309 轴承 ×2、绝缘漆。");
  });
  it("says nothing about what was not written", () => {
    expect(draftConclusion({ findings: "IGBT shorted" }, "en")).toBe("Conclusion: IGBT shorted.");
    expect(draftConclusion({}, "th")).toBe("");
  });
  it("never reads undefined and stays within the field", () => {
    const s = draftConclusion({ findings: "x".repeat(2000), cause: null, plan: undefined }, "en");
    expect(s).not.toMatch(/undefined|null/); expect(s.length).toBeLessThanOrEqual(900);
  });
});
