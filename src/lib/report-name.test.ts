import { describe, expect, it } from "vitest";
import { asciiFileName, downloadFileName, firstPlus, reportFileLabel, reportFileName, shortName } from "./report-name";

describe("report download names", () => {
  it("differ per report under one QTTH", () => {
    const names = ["报价建议书", "订单确认", "服务完成确认", "客户验收单"].map((l) => reportFileName("QTTH261108004", l, ".pdf"));
    expect(new Set(names).size).toBe(4);
    expect(names[0]).toBe("QTTH261108004_报价建议书.pdf");
  });
  it("drop the number prefix and notes from menu labels", () => {
    expect(reportFileLabel("税务发票 TITH（正本 + 副本）")).toBe("税务发票");
    expect(reportFileLabel("Receipt RCTH (original + copy)")).toBe("Receipt");
    expect(reportFileName("IVTH26110801", "请款单 IVTH", ".docx")).toBe("IVTH26110801_请款单.docx");
  });
  it("表单名_客户简称_设备/项目简称 (朱总 2026-11-29)", () => {
    expect(downloadFileName({ no: "QTTH261128001", party: "Zhongce", subject: "G120C" }, ".pdf")).toBe("QTTH261128001_Zhongce_G120C.pdf");
    expect(downloadFileName({ no: "QTTH261128001", report: "客户验收单", party: "Zhongce", subject: "G120C+2" }, ".pdf")).toBe("QTTH261128001-客户验收单_Zhongce_G120C+2.pdf");
    expect(downloadFileName({ no: "TITH26110801", party: "", subject: null }, ".pdf")).toBe("TITH26110801.pdf");
    expect(downloadFileName({ no: "QTTH1", party: "A_B Co", subject: "M204 开炼机/改造" }, ".docx")).toBe("QTTH1_A-B-Co_M204-开炼机-改造.docx");
  });
  it("makes the customer's short name from the English name", () => {
    expect(shortName("Zhongce Rubber (Thailand) Co., Ltd.")).toBe("Zhongce-Rubber");
    expect(shortName("ABC Public Company Limited")).toBe("ABC");
    expect(shortName("Siam Motors Co.,Ltd")).toBe("Siam-Motors");
    expect(shortName("บริษัท ทดสอบ จำกัด")).toBe("");
  });
  it("keeps an ASCII twin for old browsers", () => {
    expect(asciiFileName("QTTH1-客户验收单_Zhongce_开炼机.pdf")).toBe("QTTH1_Zhongce.pdf");
    expect(asciiFileName("QTTH1_Zhongce_M204-改造.pdf")).toBe("QTTH1_Zhongce_M204.pdf");
    expect(firstPlus(["G120C", "S120", "G120C"])).toBe("G120C+2");
  });
  it("never produce path characters", () => {
    expect(reportFileName("QTTH1", "A/B", ".pdf")).toBe("QTTH1_A-B.pdf");
  });
});
