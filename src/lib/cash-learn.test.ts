import { describe, expect, it } from "vitest";
import { habitDay, learnPayments, type PaidRow } from "./cash-learn";

const row = (day: string, sub: string, amount: number, payee = "", category = "运营费用"): PaidRow => ({ day, category, sub, payee, amount });
// six months of a cash book kept by hand: small running expenses every month, and under them what repeats
const everyday = ["2026-06", "2026-07", "2026-08", "2026-09", "2026-10", "2026-11"].flatMap((m, i) => [3, 8, 12, 17, 22, 26].map((d, j) => row(`${m}-${String(d).padStart(2, "0")}`, j % 2 ? "燃油费" : "招待费", 500 + 100 * i + 10 * j, `shop ${j}`)));
const book: PaidRow[] = [
  ...everyday,
  // the office: 18,000 a month — paid early in the month at first, at the month's end lately; the landlord spelled three ways
  row("2026-06-10", "房租", 18000, "Landlord A"), row("2026-07-02", "房租", 18000, "Landlord A"), row("2026-08-05", "房租", 18000, "landlord a."), row("2026-09-08", "房租", 18000, "Landlord A"), row("2026-09-30", "房租", 18000, "Landlord A"), row("2026-10-31", "房租", 18000, "LANDLORD-A"),
  // a room given up in August
  row("2026-06-02", "房租", 14000, "Landlord B"), row("2026-07-02", "房租", 14000, "Landlord B"), row("2026-08-05", "房租", 14000, "Landlord B"),
  // wages: several people, the month's end
  row("2026-07-03", "工资", 47625, "E1", "运营成本"), row("2026-07-30", "工资", 47625, "E1", "运营成本"), row("2026-07-30", "工资", 23180, "E2", "运营成本"),
  row("2026-08-31", "工资", 47625, "E1", "运营成本"), row("2026-08-31", "工资", 31375, "E2", "运营成本"),
  row("2026-09-29", "工资", 50155.73, "E1", "运营成本"), row("2026-09-29", "工资", 38975, "E2", "运营成本"),
  row("2026-10-31", "工资", 49875.5, "E1", "运营成本"), row("2026-10-31", "工资", 34375, "E2", "运营成本"),
  // tax: a different sum on a different day every month
  row("2026-06-24", "税金", 7133, "RD", "税金"), row("2026-07-23", "税金", 13238, "RD", "税金"), row("2026-09-22", "税金", 5480, "RD", "税金"), row("2026-10-10", "税金", 6200, "RD", "税金"),
  // not a payment to plan: money moved between our own accounts, a machine bought once
  row("2026-10-12", "内部资金转出", 200000, "own account", "内部资金流转"), row("2026-09-02", "电脑", 30000, "IT shop", "固定资产"),
];

describe("现金计划的学习", () => {
  const got = learnPayments(book, "2026-12");
  const by = (k: string) => got.find((g) => g.kind === k);
  it("finds the rent by its amount, whatever the payee was typed as — on the last day of the month, as it is paid now", () => {
    const rent = got.filter((g) => g.kind === "FIXED");
    expect(rent).toHaveLength(1);
    expect(rent[0]).toMatchObject({ purpose: "房租", amount: 18000, dayOfMonth: 31, payee: "LANDLORD-A" });
    expect(rent[0].months).toEqual(["2026-06", "2026-07", "2026-08", "2026-09", "2026-10"]);
  });
  it("does not plan a payment that stopped", () => {
    expect(got.some((g) => g.amount === 14000)).toBe(false);
  });
  it("a round sum that turns up now and then is not a fixed payment", () => {
    const odd = [row("2026-06-05", "礼品", 2000, "a"), row("2026-09-23", "礼品", 2000, "b"), row("2026-10-06", "礼品", 2000, "c")];
    expect(learnPayments([...book, ...odd], "2026-12").some((g) => g.kind === "FIXED" && g.amount === 2000)).toBe(false);
    // nor three times in four months with a month missed (the live book: a fare of 1,800 in July, September and October)
    const fare = [row("2026-08-10", "交通费", 1800, "a"), row("2026-10-29", "交通费", 1800, "b"), row("2026-11-19", "交通费", 1800, "c")];
    expect(learnPayments([...book, ...fare], "2026-12").some((g) => g.kind === "FIXED" && g.amount === 1800)).toBe(false);
    // …but one that began three months ago and has been paid every month since is
    const lease = [row("2026-09-01", "车辆保险", 2500, "L"), row("2026-10-01", "车辆保险", 2500, "L"), row("2026-11-01", "车辆保险", 2500, "L")];
    expect(learnPayments([...book, ...lease], "2026-12").find((g) => g.amount === 2500)).toMatchObject({ kind: "FIXED", dayOfMonth: 1 });
  });
  it("wages: what the latest months came to, on the day they are paid", () => {
    expect(by("PAYROLL")).toMatchObject({ amount: 84250.5, min: 79000, max: 89130.73, dayOfMonth: 31 });
  });
  it("tax: no fixed sum and no fixed day — a range, around the day it was usually paid", () => {
    const tax = by("TAX")!;
    expect(tax.amount).toBe(6200);
    expect([tax.min, tax.max]).toEqual([5480, 13238]);
    expect(tax.dayOfMonth).toBeGreaterThan(9);
  });
  it("the running expenses are one line; transfers between our accounts and one-off purchases are not planned", () => {
    const e = by("EVERYDAY")!;
    expect(e.dayOfMonth).toBe(15);
    expect(e.max).toBeLessThan(10000);
    expect(got.some((g) => g.amount >= 30000 && g.kind !== "PAYROLL")).toBe(false);
  });
  it("learns nothing from a book of less than three months, and never from the month being planned", () => {
    expect(learnPayments(book.filter((r) => r.day >= "2026-10-01"), "2026-12")).toEqual([]);
    expect(learnPayments([...book, row("2026-12-01", "房租", 99000, "X")], "2026-12").some((g) => g.amount === 99000)).toBe(false);
  });
  it("two month-ends in a row are the last day of the month; otherwise the middle of the latest three", () => {
    expect(habitDay(["2026-06-10", "2026-09-30", "2026-10-31"])).toBe(31);
    expect(habitDay(["2026-02-27", "2026-03-31"])).toBe(31); // 27 Feb is the day before the last
    expect(habitDay(["2026-06-02", "2026-07-05", "2026-08-03"])).toBe(3);
  });
});
