import { describe, expect, it } from "vitest";
import { modeChangeBlocker, suggestRepairMode } from "./repair-mode";

describe("维修还是合作维修", () => {
  it("a motor goes to a partner, strongly", () => {
    const h = suggestRepairMode({ types: ["MOTOR"] });
    expect(h.suggest).toBe("PARTNER_REPAIR"); expect(h.strong).toBe(true);
  });
  it("a drive is ours", () => { expect(suggestRepairMode({ types: ["VFD"] }).suggest).toBe("REPAIR"); });
  it("a drive train file (drive + motor) says nothing by itself", () => { expect(suggestRepairMode({ types: ["DRIVE_TRAIN"] }).suggest).toBe(null); });
  it("外委 in the request is strong", () => {
    const h = suggestRepairMode({ types: ["OTHER"], symptom: "外委维修询价：通讯模块、控制板" });
    expect(h.suggest).toBe("PARTNER_REPAIR"); expect(h.strong).toBe(true);
  });
  it("the words of the fault count: a blower, a rewind", () => {
    expect(suggestRepairMode({ types: ["OTHER"], symptom: "罗茨鼓风机异响" }).suggest).toBe("PARTNER_REPAIR");
    expect(suggestRepairMode({ types: ["VFD"], symptom: "rewind the motor and replace the drive" }).suggest).toBe(null);
  });
  it("history of the same model tips it", () => {
    expect(suggestRepairMode({ types: ["OTHER"], history: { repair: 0, partner: 3 } }).suggest).toBe("PARTNER_REPAIR");
    expect(suggestRepairMode({ types: ["OTHER"], history: { repair: 4, partner: 1 } }).suggest).toBe("REPAIR");
  });
  it("nothing known: no suggestion", () => { expect(suggestRepairMode({ types: ["OTHER"] }).suggest).toBe(null); });
  it("the mode can change until the order is invoiced", () => {
    const o = { mode: "REPAIR", status: "IN_PROGRESS", billed: false };
    expect(modeChangeBlocker(o, "PARTNER_REPAIR")).toBe(null);
    expect(modeChangeBlocker({ ...o, billed: true }, "PARTNER_REPAIR")).toBe("MODE_AFTER_INVOICE");
    expect(modeChangeBlocker({ ...o, mode: "PARTNER_REPAIR", atPartner: true }, "REPAIR")).toBe("MODE_AT_PARTNER");
    expect(modeChangeBlocker({ ...o, mode: "PARTNER_REPAIR", partnerPo: true }, "REPAIR")).toBe("MODE_PARTNER_PO");
    expect(modeChangeBlocker({ ...o, mode: "MAINTENANCE" }, "REPAIR")).toBe("MODE_NOT_REPAIR");
  });
});
