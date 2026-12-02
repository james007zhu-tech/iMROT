import { describe, expect, it } from "vitest";
import { mayFillField } from "./fill";

describe("只填空栏: what recognition may write", () => {
  const f = (o: Partial<Parameters<typeof mayFillField>[0]>) => ({ value: "", touched: false, ai: false, pick: false, ...o });
  it("fills an empty field and never empties one", () => {
    expect(mayFillField(f({}), "Somchai")).toBe(true);
    expect(mayFillField(f({}), "  ")).toBe(false);
    expect(mayFillField(f({ value: "Somchai", ai: true }), "")).toBe(false);
  });
  it("leaves what a person typed and what the record held", () => {
    expect(mayFillField(f({ value: "Somchai P.", touched: true }), "SOMCHAI")).toBe(false);
    expect(mayFillField(f({ value: "081-234-5678" }), "+66812345678")).toBe(false); // saved on the record, or typed before the box was ready
    expect(mayFillField(f({ value: "", touched: true }), "x")).toBe(false); // the person cleared it on purpose
  });
  it("may replace its own earlier reading, and set a pick-list the person has not touched", () => {
    expect(mayFillField(f({ value: "Service Eng", ai: true }), "Service Engineer")).toBe(true);
    expect(mayFillField(f({ value: "THB", pick: true }), "USD")).toBe(true);
    expect(mayFillField(f({ value: "THB", pick: true, touched: true }), "USD")).toBe(false);
  });
});
