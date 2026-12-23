import { describe, expect, it } from "vitest";
import { CHAINS, CHAIN_SEALED, chainOf, chainStepHref } from "./doc-chain";

describe("单据链", () => {
  it("every mode starts at the QTTH and ends at the receipt", () => {
    // an export order starts at the customer's inquiry: its QTTH number stays inside the company (朱总 2026-11-30)
    for (const [mode, steps] of Object.entries(CHAINS)) { expect(steps[0].key).toBe(mode === "INTERNATIONAL_TRADE" ? "ENQ" : "QT"); expect(steps.at(-1)!.key).toBe("RC"); }
  });
  it("国际贸易: 客户询价 → PRTH → PFTH → 客户确认 → 预付款 → POTH → 入库 → 出库 → 装箱单 → 海关回执 → 尾款 (朱总 2026-11-30)", () => {
    expect(CHAINS.INTERNATIONAL_TRADE.map((x) => x.key).join(">")).toBe("ENQ>PR>PF>CPO>ADV>PO>IB>OB>DN>CUS>RC");
    const docs = [{ no: "QTTH1", type: "QT" }, { no: "PFTH1", type: "PF" }];
    const offer = chainOf("INTERNATIONAL_TRADE", docs, { advance: { asked: true, nos: [] } });
    expect(offer[0].docs[0].no).toBe("QTTH1"); expect(offer.find((x) => x.next)!.key).toBe("CPO"); // the PFTH is out: the customer's confirmation is next
    const agreed = chainOf("INTERNATIONAL_TRADE", docs, { customerPo: "PFI", advance: { asked: true, nos: [], open: true } });
    expect(agreed.find((x) => x.next)!.key).toBe("ADV"); // then the advance, before anything is ordered
    const part = chainOf("INTERNATIONAL_TRADE", [...docs, { no: "RCTH1", type: "RC" }], { customerPo: "PFI", advance: { asked: true, nos: ["RCTH1"], open: true } });
    expect(part.find((x) => x.key === "ADV")!.done).toBe(false); // part of the advance: its receipt shows, the step is not done
    const paid = chainOf("INTERNATIONAL_TRADE", [...docs, { no: "RCTH1", type: "RC" }, { no: "RCTH2", type: "RC" }], { customerPo: "PFI", advance: { asked: true, nos: ["RCTH1"] }, customs: "3/3" });
    expect(paid.find((x) => x.key === "ADV")!.docs.map((d) => d.no)).toEqual(["RCTH1"]); expect(paid.find((x) => x.key === "RC")!.docs.map((d) => d.no)).toEqual(["RCTH2"]); expect(paid.find((x) => x.key === "CUS")!.done).toBe(true);
    expect(chainOf("INTERNATIONAL_TRADE", docs, { advance: { asked: false, nos: [] } }).some((x) => x.key === "ADV")).toBe(false); // terms without an advance
  });
  it("export orders carry no tax invoice", () => {
    expect(CHAINS.INTERNATIONAL_TRADE.some((x) => x.key === "TI")).toBe(false);
  });
  it("marks the first required empty step as next, skipping optional ones", () => {
    const c = chainOf("REPAIR", [{ no: "QTTH1", type: "QT" }]);
    expect(c.find((x) => x.next)!.key).toBe("IN"); // ERTH is optional (on-site repair)
    expect(c.filter((x) => x.next)).toHaveLength(1);
  });
  it("places the customer PO and the acceptance, which have no number of ours", () => {
    const c = chainOf("REPAIR", [{ no: "QTTH1", type: "QT" }, { no: "INTH1", type: "IN" }, { no: "RPTH1", type: "RP" }], { customerPo: "PO-778", acceptance: "2026-11-10" });
    expect(c.find((x) => x.key === "CPO")!.docs[0].no).toBe("PO-778");
    expect(c.find((x) => x.key === "AC")!.done).toBe(true);
    expect(c.find((x) => x.next)!.key).toBe("IV"); // 2026-11-29: a repair is billed on the IVTH first, the TITH follows
  });
  it("bills the service businesses on the IVTH before the TITH, goods on both together", () => {
    const keys = (m: keyof typeof CHAINS) => CHAINS[m].map((x) => x.key).join(">");
    for (const m of ["REPAIR", "PARTNER_REPAIR", "MAINTENANCE", "SERVICE_CONSULTING"] as const) expect(keys(m).endsWith("IV>TI>RC")).toBe(true);
    expect(keys("DOMESTIC_TRADE").endsWith("TI>IV>RC")).toBe(true);
  });
  it("简易维修 drops the DNTH — unless one was written anyway", () => {
    expect(chainOf("REPAIR", [], { simple: true }).some((x) => x.key === "DN")).toBe(false);
    expect(chainOf("REPAIR", [{ no: "DN1", type: "DN" }], { simple: true }).some((x) => x.key === "DN")).toBe(true);
    expect(chainOf("REPAIR", []).some((x) => x.key === "DN")).toBe(true);
  });
  it("keeps several documents of one type together", () => {
    const c = chainOf("DOMESTIC_TRADE", [{ no: "DN1", type: "DN" }, { no: "DN2", type: "DN" }]);
    expect(c.find((x) => x.key === "DN")!.docs).toHaveLength(2);
  });
  it("the step that is next leads to its page (朱总 2026-12-22: 出库之后进不到送货单)", () => {
    // an early-invoiced trade order: TITH and IVTH stand, the goods left the store, the delivery note is what is next
    const c = chainOf("DOMESTIC_TRADE", [{ no: "QT1", type: "QT" }, { no: "OB1", type: "OB" }, { no: "TI1", type: "TI" }, { no: "IV1", type: "IV" }], { customerPo: "PO-1" });
    expect(c.find((x) => x.next)!.key).toBe("DN");
    expect(chainStepHref("QTTH1", "DN")).toBe("/service-orders/QTTH1/deliver");
    expect(chainStepHref("QTTH1", "DN", true)).toBe("/service-orders/QTTH1/ship"); // an export's packing list is written on the shipment page
    expect(chainStepHref("QTTH1", "OB")).toBe("/parts/movement?direction=OUT&order=QTTH1");
    expect(chainStepHref("QTTH1", "RC")).toBe("/service-orders/QTTH1/payment");
    for (const mode of Object.keys(CHAINS) as (keyof typeof CHAINS)[]) for (const st of CHAINS[mode]) expect(chainStepHref("QTTH1", st.key)).toMatch(/^\/(service-orders|parts|purchasing)\//);
  });
  it("QTTH, PRTH and POTH carry the PDF button; the money papers keep their own", () => {
    expect(CHAIN_SEALED).toEqual(["QT", "PR", "PO"]);
  });
  it("the chain stands after the furthest step done: an order that went past its INTH does not wait for it (朱总 2026-12-23)", () => {
    const c = chainOf("PARTNER_REPAIR", [{ no: "QTTH1", type: "QT" }, { no: "ERTH1", type: "ER" }, { no: "POTH1", type: "PO" }, { no: "OBTH1", type: "OB" }, { no: "IBTH1", type: "IB" }], { customerPo: "agreed" });
    expect(c.find((x) => x.next)?.key).toBe("DN");
    expect(c.find((x) => x.key === "IN")).toMatchObject({ done: false, next: false, skipped: true });
  });
  it("合作维修: 询价、采购、外送、取回 are all done on the partner page; 自修 walks PR → PO → IB → OB before the repair", () => {
    for (const k of ["PR", "PO", "OB", "IB"] as const) expect(chainStepHref("QTTH1", k, false, "PARTNER_REPAIR")).toBe("/service-orders/QTTH1/partner");
    expect(chainStepHref("QTTH1", "DN", false, "PARTNER_REPAIR")).toBe("/service-orders/QTTH1/deliver");
    expect(CHAINS.REPAIR.map((x) => x.key).join(">")).toContain("CPO>PR>PO>IB>OB>RP");
    const base = [{ no: "QTTH1", type: "QT" }, { no: "INTH1", type: "IN" }];
    const plain = chainOf("REPAIR", base, { customerPo: "PO-1" });
    expect(plain.find((x) => x.next)?.key).toBe("RP"); // nothing short: straight to the repair …
    expect(plain.filter((x) => x.open).map((x) => x.key)).toEqual(["PR", "PO", "IB", "OB"]); // … and the purchase steps can still be opened
    expect(chainOf("REPAIR", base, { customerPo: "PO-1", need: ["PR"] }).find((x) => x.next)?.key).toBe("PR"); // a part is short: ask for prices first
    expect(chainOf("REPAIR", [...base, { no: "PRTH1", type: "PR" }], { customerPo: "PO-1", need: ["PO"] }).find((x) => x.next)?.key).toBe("PO");
  });
  it("an invoice written before delivery leaves the delivery as the next step", () => {
    const c = chainOf("REPAIR", [{ no: "QTTH1", type: "QT" }, { no: "INTH1", type: "IN" }, { no: "RPTH1", type: "RP" }, { no: "IVTH1", type: "IV" }], { customerPo: "PO-1" });
    expect(c.find((x) => x.next)?.key).toBe("AC");
  });
});
