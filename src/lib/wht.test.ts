import { describe, expect, it } from "vitest";
import { customerWhtRate } from "./wht";

describe("客户预扣税 on our 请款单", () => {
  it("3 % on service and hire of work", () => {
    for (const m of ["REPAIR", "PARTNER_REPAIR", "MAINTENANCE", "SERVICE_CONSULTING", "AUTOMATION_PROJECT"]) expect(customerWhtRate(m)).toBe(0.03);
  });
  it("nothing on a sale of goods or an export (朱总 2026-12-17)", () => {
    expect(customerWhtRate("DOMESTIC_TRADE")).toBe(0);
    expect(customerWhtRate("INTERNATIONAL_TRADE")).toBe(0);
  });
});
