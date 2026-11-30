import { describe, expect, it } from "vitest";
import { ASSET_STATUSES, ASSET_TRANSITIONS, canTransitionAsset, canTransitionOrder, portalStep, progressOf } from "./lifecycle";

describe("asset lifecycle", () => {
  it("only ACCEPTANCE leads back to IN_SERVICE", () => {
    for (const s of ASSET_STATUSES) {
      if (s === "ACCEPTANCE" || s === "ONBOARDED") continue;
      expect(canTransitionAsset(s, "IN_SERVICE")).toBe(false);
    }
    expect(canTransitionAsset("ACCEPTANCE", "IN_SERVICE")).toBe(true);
  });
  it("work states must go through acceptance", () => {
    for (const s of ["MAINTENANCE", "REPAIR", "OVERHAUL"] as const) expect(ASSET_TRANSITIONS[s]).toEqual(["ACCEPTANCE"]);
  });
  it("retired is terminal", () => expect(ASSET_TRANSITIONS.RETIRED).toEqual([]));
});

describe("order lifecycle", () => {
  it("rejected acceptance goes back to diagnosis", () => expect(canTransitionOrder("ACCEPTANCE_PENDING", "DIAGNOSING")).toBe(true));
  it("cannot invoice before acceptance", () => expect(canTransitionOrder("IN_PROGRESS", "INVOICED")).toBe(false));
  it("portal shows nine steps", () => {
    expect(portalStep("RECEIVED")).toBe(0);
    expect(portalStep("CLOSED")).toBe(8);
    expect(portalStep("CANCELLED")).toBe(-1);
    // 贸易业务均不需要派工 (朱总 2026-11-30): a trade order's bar has no 已派工 and no 诊断中
    expect(progressOf("QUOTE_PENDING", "REPAIR")).toEqual({ words: ["RECEIVED", "ASSIGNED", "DIAGNOSING", "QUOTE_PENDING", "IN_PROGRESS", "ACCEPTANCE_PENDING", "ACCEPTED", "INVOICED", "CLOSED"], at: 3 });
    expect(progressOf("QUOTE_PENDING", "DOMESTIC_TRADE")).toEqual({ words: ["RECEIVED", "QUOTE_PENDING", "IN_PROGRESS", "ACCEPTANCE_PENDING", "ACCEPTED", "INVOICED", "CLOSED"], at: 1 });
    expect(progressOf("ASSIGNED", "INTERNATIONAL_TRADE").at).toBe(0); // an old trade order that was dispatched reads as 已受理
    expect(progressOf("CLOSED", "INTERNATIONAL_TRADE").at).toBe(6); expect(progressOf("CANCELLED", "DOMESTIC_TRADE").at).toBe(-1);
  });
});
