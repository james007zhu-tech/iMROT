import { describe, expect, it } from "vitest";
import { lastPeriod, periodEnd, periodOf, periodOk, signBy, statementState } from "./partner-statement";

describe("月度对账: periods are Bangkok months", () => {
  it("a moment late on the 31st UTC is already the next month in Bangkok", () => {
    expect(periodOf(new Date("2026-12-31T16:59:59Z"))).toBe("2026-12");
    expect(periodOf(new Date("2026-12-31T17:00:00Z"))).toBe("2027-01");
  });
  it("the statement due now is last month's, across the year", () => {
    expect(lastPeriod(new Date("2027-01-01T02:00:00Z"))).toBe("2026-12");
    expect(lastPeriod(new Date("2026-12-24T02:00:00Z"))).toBe("2026-11");
  });
  it("a period ends at Bangkok midnight of the next 1st; signatures are wanted before the 5th", () => {
    expect(periodEnd("2026-12").toISOString()).toBe("2026-12-31T17:00:00.000Z");
    expect(signBy("2026-12").toISOString()).toBe("2027-01-04T17:00:00.000Z");
    expect(periodOk("2026-13")).toBe(false);
    expect(periodOk("2026-02")).toBe(true);
  });
  it("where a statement stands", () => {
    const t = new Date();
    expect(statementState({ partnerSignedAt: null, ourSignedAt: null, disputedAt: null })).toBe("TO_SIGN");
    expect(statementState({ partnerSignedAt: null, ourSignedAt: null, disputedAt: t })).toBe("DISPUTED");
    expect(statementState({ partnerSignedAt: t, ourSignedAt: null, disputedAt: t })).toBe("PARTNER_SIGNED");
    expect(statementState({ partnerSignedAt: t, ourSignedAt: t, disputedAt: null })).toBe("SIGNED");
  });
});
