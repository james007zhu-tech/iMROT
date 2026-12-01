import { describe, expect, it } from "vitest";
import { companyOfOrderNo, nextPortalLogin, passwordProblem, prefixOk, slugOk } from "./portal";

describe("客户门户: the rules", () => {
  it("sign-in names run on from the highest one given, per customer and country", () => {
    expect(nextPortalLogin("DH", "TH", [])).toBe("DHTH01");
    expect(nextPortalLogin("DH", "TH", ["DHTH01", "dhth02", "ZCTH07", "DHTH"])).toBe("DHTH03");
    expect(nextPortalLogin("dh", "th", ["DHTH09"])).toBe("DHTH10");
  });
  it("an order number says whose order it is by what it begins with", () => {
    const a = { name: "A", poPrefixes: ["213"] }, b = { name: "B", poPrefixes: ["212", "2139"] }, c = { name: "C", poPrefixes: [] };
    expect(companyOfOrderNo("2130004417", [a, b, c])?.name).toBe("A");
    expect(companyOfOrderNo("212-0001986", [a, b, c])?.name).toBe("B");
    expect(companyOfOrderNo("2139000001", [a, b, c])?.name).toBe("B"); // the longer prefix wins
    expect(companyOfOrderNo("4500012345", [a, b, c])).toBeNull();
    expect(companyOfOrderNo("", [a, b, c])).toBeNull();
  });
  it("the door's address and prefix are plain; a password is the person's own and not a trivial one", () => {
    expect([slugOk("dingheng"), slugOk("Ding Heng"), slugOk("d"), prefixOk("DH"), prefixOk("dh"), prefixOk("TOOLONG")]).toEqual([true, false, false, true, false, false]);
    expect([passwordProblem("abc12"), passwordProblem("abcdefgh"), passwordProblem("12345678"), passwordProblem("dhth01-xyz9", "DHTH01"), passwordProblem("blue-kiln-42")]).toEqual(["PW_SHORT", "PW_SIMPLE", "PW_SIMPLE", "PW_HAS_LOGIN", null]);
  });
});
