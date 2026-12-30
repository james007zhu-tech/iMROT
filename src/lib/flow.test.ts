import { describe, expect, it } from "vitest";
import { KA_PRESET, SEED, editSteps, lateness, median, passedSteps, playbookFor, position, presetFor, relearn, strip } from "./flow";

const d = (s: string) => new Date(`${s}T09:00:00+07:00`);

describe("调度: where an order stands", () => {
  const steps = SEED.PARTNER_REPAIR;
  it("stands at its first step that is not done, since the latest fact before it", () => {
    const p = position(steps, { start: d("2026-11-20"), received: d("2026-11-21"), handover: d("2026-11-22") }, d("2026-11-28"))!;
    expect(p.step.key).toBe("partnerQuote");
    expect(p.since).toEqual(d("2026-11-22"));
    expect(p.daysIn).toBe(6);
    expect(p.passed.map((x) => [x.key, x.days])).toEqual([["receive", 1], ["handover", 1]]);
  });
  it("a step done out of order does not move the order back, and never takes negative days", () => {
    // the old flow sent the machine out after the customer's PO: handover comes after the quote
    const f = { start: d("2026-11-01"), received: d("2026-11-02"), partnerQuoted: d("2026-11-05"), quoted: d("2026-11-06"), customerPo: d("2026-11-10"), poth: d("2026-11-10"), handover: d("2026-11-11") };
    expect(position(steps, f, d("2026-11-20"))!.step.key).toBe("partnerRepair");
    expect(passedSteps(steps, f).every((x) => x.days >= 0)).toBe(true);
    expect(position(steps, f, d("2026-11-20"))!.since).toEqual(d("2026-11-11"));
  });
  it("is through when every step is done", () => {
    const all = Object.fromEntries(steps.map((s, i) => [s.done, d(`2026-11-${String(i + 2).padStart(2, "0")}`)]));
    expect(position(steps, { start: d("2026-11-01"), ...all }, d("2026-12-01"))).toBeNull();
  });
  it("a step not every order has is passed over; a step tied to a fact only exists with it", () => {
    const r = SEED.REPAIR;
    // on site: no machine taken in — no receive, and no delivery after the repair
    const site = { start: d("2026-11-01"), assigned: d("2026-11-01"), inspected: d("2026-11-02"), quoted: d("2026-11-03"), customerPo: d("2026-11-04"), repaired: d("2026-11-08") };
    expect(position(r, { start: d("2026-11-01") }, d("2026-11-02"))!.step.key).toBe("assign");
    expect(position(r, site, d("2026-11-09"))!.step.key).toBe("accept");
    expect(position(r, { ...site, received: d("2026-11-01") }, d("2026-11-09"))!.step.key).toBe("deliver");
  });
  it("picks the playbook by the order's mode", () => {
    expect(playbookFor("PARTNER_REPAIR")).toBe("PARTNER_REPAIR");
    expect(playbookFor("DOMESTIC_TRADE")).toBe("TRADE");
    expect(playbookFor("AUTOMATION_PROJECT")).toBe("GENERIC");
    expect(playbookFor(null)).toBe("GENERIC");
  });
});

describe("调度: chasing and learning", () => {
  it("chases by how far beyond the usual days a step has stood", () => {
    expect(lateness(2, 5)).toBe(0);
    expect(lateness(8, 5)).toBe(1);
    expect(lateness(13, 5)).toBe(2);
    expect(lateness(21, 5)).toBe(3);
    // a half-day step is not chased within the day it began
    expect(lateness(0.9, 0.5)).toBe(0);
    expect(lateness(1.2, 0.5)).toBe(1);
  });
  it("learns the usual days from what the orders took — only with enough orders, only a real difference", () => {
    const steps = SEED.PARTNER_REPAIR;
    const { steps: next, changes } = relearn(steps, { partnerQuote: [2, 3, 3, 4, 9], quote: [1, 1], customerPo: [7, 7.2, 6.9] });
    expect(changes).toEqual([{ step: "partnerQuote", from: 5, to: 3, n: 5 }]);
    expect(next.find((s) => s.key === "partnerQuote")).toMatchObject({ days: 3, n: 5 });
    expect(next.find((s) => s.key === "quote")!.n).toBeUndefined(); // two orders teach nothing yet
    expect(next.find((s) => s.key === "customerPo")).toMatchObject({ days: 7, n: 3 }); // same as before: counted, not changed
    expect(median([5, 1, 3, 2])).toBe(2.5);
  });
});

describe("按客户定流程: a KA's own flow", () => {
  const d = (n: number) => new Date(Date.UTC(2026, 11, n));
  it("the preset takes the days the standard flow has learned for the steps they share", () => {
    const std = SEED.PARTNER_REPAIR.map((s) => (s.key === "partnerRepair" ? { ...s, days: 9, n: 12 } : s));
    const own = presetFor("PARTNER_REPAIR", std)!;
    expect(own.find((s) => s.key === "partnerRepair")!.days).toBe(9);
    expect(own.find((s) => s.key === "partnerRepair")!.n).toBeUndefined();
    expect(own.some((s) => s.key === "retest")).toBe(false); // our own retest is not a step of the KA flow
    expect(own[0].key).toBe("inquiry");
    expect(presetFor("GENERIC", SEED.GENERIC)).toBeNull();
  });
  it("a planned step is shown but never due; the supplier's line is its own row", () => {
    const steps = KA_PRESET.PARTNER_REPAIR!;
    const facts = { start: d(1), inquired: d(1), received: d(2), handover: d(3), partnerQuoted: d(5), quoted: d(6), customerPo: d(8), pothOk: d(8), returned: d(15), delivered: d(16), accepted: d(16), invoiced: d(17), paid: d(20), supplierInvoiced: d(18), supplierPaid: d(21) };
    expect(position(steps, facts, d(22))).toBeNull(); // 回访 and the partner's report are planned: they do not hold the order open
    const s = strip(steps, facts, d(22));
    expect(s.find((x) => x.key === "followUp")!.state).toBe("soon");
    expect(s.filter((x) => x.lane === "S").map((x) => x.key)).toEqual(["partnerReport", "supplierInvoice", "paySupplier"]);
    expect(s.filter((x) => !x.lane).length).toBe(13);
  });
  it("the strip says where the order stands, and leaves out steps that do not exist for it", () => {
    const steps = KA_PRESET.TRADE!;
    const held = strip(steps, { start: d(1), inquired: d(1) }, d(2)); // goods we hold: no purchase on the order
    expect(held.map((x) => x.key)).toEqual(["inquiry", "quote", "customerPo", "deliver", "invoice", "collect"]);
    expect(held.find((x) => x.state === "now")!.key).toBe("quote");
    const bought = strip(steps, { start: d(1), inquired: d(1), sourced: d(1), supplierQuoted: d(2), quoted: d(3), customerPo: d(5) }, d(6));
    expect(bought.find((x) => x.state === "now")!.key).toBe("pothTrade");
    expect(bought.find((x) => x.key === "tracking")!.state).toBe("soon");
    expect(bought.filter((x) => x.lane === "S").map((x) => x.key)).toEqual(["payPartsSupplier"]);
  });
  it("the MD switches a step off or changes its days; a gate stays on", () => {
    const { steps, changed } = editSteps(KA_PRESET.REPAIR!, [{ step: "accept", off: true }, { step: "invoice", off: true }, { step: "repair", days: 3 }, { step: "quote", days: 1 }]);
    expect(changed).toEqual(["repair", "accept"]);
    expect(steps.find((s) => s.key === "accept")!.off).toBe(true);
    expect(steps.find((s) => s.key === "invoice")!.off).toBeUndefined();
    expect(steps.find((s) => s.key === "repair")).toMatchObject({ days: 3, held: true });
    // a step switched off is neither due nor on the strip
    const facts = { start: d(1), inquired: d(1), received: d(2), inspected: d(3), quoted: d(4), customerPo: d(5), repaired: d(8), delivered: d(9) };
    expect(position(steps, facts, d(10))!.step.key).toBe("invoice");
    expect(strip(steps, facts, d(10)).some((x) => x.key === "accept")).toBe(false);
    expect(editSteps(steps, [{ step: "accept", off: false }]).steps.find((s) => s.key === "accept")!.off).toBeUndefined();
  });
});
