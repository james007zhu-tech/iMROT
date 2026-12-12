import { describe, expect, it } from "vitest";
import { guardWord, isMango, laneOf, payGuard, poGuard, rank, receiptGuard, termsGuard } from "./agent";

describe("芒果 ranks the ledger", () => {
  it("one-tap approvals, a customer waiting, money and lateness come first", () => {
    const po = rank({ kind: "poApprove", days: 0, amount: 50_000 });
    const stuck = rank({ kind: "step_quote", days: -4, amount: 200_000, weight: 0.3 });
    const bday = rank({ kind: "contactBirthday", days: 0 });
    expect(po.lane).toBe("ACT");
    expect(bday.lane).toBe("KNOW");
    expect(stuck.score).toBeGreaterThan(bday.score);
    expect(po.score).toBeGreaterThan(bday.score);
    expect(stuck.why.map((w) => w.k)).toEqual(expect.arrayContaining(["late", "money", "bigCustomer"]));
    expect(bday.score).toBeLessThanOrEqual(20);
  });
  it("a receipt and a step waiting on a supplier are only to know", () => {
    expect(laneOf("rcpt_poApproved", 0, "RECEIPT")).toBe("KNOW");
    expect(laneOf("step_partnerQuote", 2, "WATCH")).toBe("KNOW");
    expect(laneOf("step_partnerQuote", -1, "STEP")).toBe("THINK");
  });
  it("why never says more than four things", () => {
    expect(rank({ kind: "marginApproval", days: -9, amount: 1e6, weight: 0.5 }).why.length).toBeLessThanOrEqual(4);
  });
});

describe("护栏", () => {
  const quote = { supplierId: "s1", subtotal: 4000, currency: "THB" };
  it("a PO that keeps to the chosen quote on an order whose margin stands passes", () => {
    expect(poGuard({ subtotal: 4000, currency: "THB", supplierId: "s1", hasOrder: true, marginOk: true, quote })).toEqual([]);
    expect(poGuard({ subtotal: 4010, currency: "THB", supplierId: "s1", hasOrder: true, marginOk: true, quote })).toEqual([]); // ≤ 0.5 % rounding
  });
  it("anything else is held, and says why", () => {
    expect(poGuard({ subtotal: 4400, currency: "THB", supplierId: "s1", hasOrder: true, marginOk: true, quote })).toEqual(["overQuote:10.0"]);
    expect(poGuard({ subtotal: 4000, currency: "USD", supplierId: "s2", hasOrder: false, marginOk: true, quote })).toEqual(expect.arrayContaining(["otherSupplier", "otherCurrency", "noOrder"]));
    expect(poGuard({ subtotal: 4000, currency: "THB", supplierId: "s1", hasOrder: true, marginOk: false, quote: null })).toEqual(["noQuote", "margin"]);
  });
  it("a payment passes only when due, matched and its PO approved", () => {
    const base = { accrued: false, matchOff: false, released: false, poApproved: true, dueDate: new Date("2026-12-14"), today: new Date("2026-12-12"), fxManual: false };
    expect(payGuard(base)).toEqual([]);
    expect(payGuard({ ...base, dueDate: new Date("2026-12-31") })).toEqual(["early:19"]);
    expect(payGuard({ ...base, matchOff: true })).toEqual(["match"]);
    expect(payGuard({ ...base, matchOff: true, released: true })).toEqual([]);
    expect(payGuard({ ...base, accrued: true, poApproved: false, fxManual: true })).toEqual(["accrued", "poNotApproved", "fxManual"]);
  });
  it("money received is held only by a rate off the Bank of China", () => {
    expect(receiptGuard({ fxPending: false })).toEqual([]);
    expect(receiptGuard({ fxPending: true })).toEqual(["fxPending"]);
  });
  it("付款方式: no longer than the customer's, no invoice more than 30 days late", () => {
    expect(termsGuard({ quoteDays: 30, customerDays: 30, worstOverdue: 30 })).toEqual([]);
    expect(termsGuard({ quoteDays: null, customerDays: 30, worstOverdue: 0 })).toEqual([]);
    expect(termsGuard({ quoteDays: 60, customerDays: 30, worstOverdue: 45 })).toEqual(["longer:60:30", "overdue:45"]);
    expect(guardWord("longer:60:30")).toEqual({ k: "longer", v: "60/30" });
  });
  it("芒果 is ESTH26000", () => {
    expect(isMango("ESTH26000")).toBe(true);
    expect(isMango("ECTH26001")).toBe(false);
  });
});
