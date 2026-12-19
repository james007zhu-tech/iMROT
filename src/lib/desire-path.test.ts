import { describe, expect, it } from "vitest";
import { pathShape } from "./desire-path";
describe("踩出来的路", () => {
  it("numbers out, page keys kept, the rest dropped", () => {
    expect(pathShape("/service-orders/QTTH261216004/quote?ok=saved")).toBe("/service-orders/:id/quote");
    expect(pathShape("/tax?doc=ti&q=secret+customer")).toBe("/tax?doc=ti");
    expect(pathShape("/people/ECTH26001")).toBe("/people/:id");
    expect(pathShape("/home")).toBe("/home");
    expect(pathShape("/api/agent/v1/me")).toBe(null);
  });
});
