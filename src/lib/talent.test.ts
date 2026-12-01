import { describe, expect, it } from "vitest";
import { contactDue, moveProblem, nextStages, tabOf } from "./talent";

describe("人才池: the rules", () => {
  it("a file is closed with its reason, and put in the pool with the date of the next contact", () => {
    expect(moveProblem("NEW", "REJECTED", {})).toBe("TALENT_REASON_REQUIRED");
    expect(moveProblem("NEW", "REJECTED", { reason: "no PLC experience" })).toBeNull();
    expect(moveProblem("INTERVIEW", "POOL", {})).toBe("TALENT_NEXT_CONTACT_REQUIRED");
    expect(moveProblem("INTERVIEW", "POOL", { nextContactAt: "2027-03-01" })).toBeNull();
    expect(moveProblem("NEW", "HIRED", {})).toBe("TALENT_NO_SUCH_MOVE");
  });
  it("people come back: a closed file opens again, a hired one does not move", () => {
    expect(nextStages("REJECTED")).toEqual(["NEW", "POOL"]);
    expect(nextStages("POOL")).toContain("INTERVIEW");
    expect(nextStages("HIRED")).toEqual([]);
    expect([tabOf("SCREENED"), tabOf("OFFER"), tabOf("POOL"), tabOf("WITHDREW")]).toEqual(["screening", "interview", "pool", "closed"]);
  });
  it("only the pool has a next contact; overdue is negative", () => {
    const d = (s: string) => new Date(`${s}T00:00:00Z`);
    expect(contactDue({ stage: "POOL", nextContactAt: d("2026-12-05") }, d("2026-12-01"))).toBe(4);
    expect(contactDue({ stage: "POOL", nextContactAt: d("2026-11-28") }, d("2026-12-01"))).toBe(-3);
    expect(contactDue({ stage: "INTERVIEW", nextContactAt: d("2026-11-28") }, d("2026-12-01"))).toBeNull();
    expect(contactDue({ stage: "POOL", nextContactAt: null }, d("2026-12-01"))).toBeNull();
  });
});
