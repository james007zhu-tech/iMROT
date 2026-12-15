import { describe, expect, it } from "vitest";
import { can, ROLES6, hasRole, isApprover, menuAllows, menuOwners, pathAllows, pathOwners, rolesOf, scoped, noOrders, stripMoney } from "./caps";

describe("六角色权限表 (朱总 2026-11-16 16:31)", () => {
  it("ENG and HR never see price, cost, margin or the company's bank; PUR sees purchase cost only", () => {
    for (const r of ["ENGINEER", "HR"]) for (const c of [can.price, can.cost, can.margin, can.bank, can.invoice, can.editPrice]) expect(c(r)).toBe(false);
    expect(can.cost("PURCHASING")).toBe(true);
    for (const c of [can.price, can.margin, can.bank, can.invoice, can.pay]) expect(c("PURCHASING")).toBe(false);
  });
  it("Sales quotes and follows the money, but never issues an invoice or pays; FIN does not change quotes", () => {
    expect(can.editPrice("SALES") && can.invoiceStatus("SALES")).toBe(true); expect(can.margin("SALES")).toBe(false); // 派修单 v4: Sales sees no cost and no margin
    expect(can.invoice("SALES") || can.finance("SALES") || can.bank("SALES") || can.purchase("SALES")).toBe(false);
    expect(can.invoice("FINANCE") && can.bank("FINANCE") && can.price("FINANCE")).toBe(true);
    // L2C (朱总 2026-12-15): Sales issue the invoices and record what is received; credit notes and cost stay finance's
    expect(can.bill("SALES") && can.bill("FINANCE") && can.bill("MD")).toBe(true);
    expect(can.bill("ENGINEER") || can.bill("PURCHASING") || can.bill("HR")).toBe(false);
    expect(can.editPrice("FINANCE") || can.staff("FINANCE") || can.purchase("FINANCE")).toBe(false);
  });
  it("several roles add up; the old roles map onto the six", () => {
    const both = { role: "SALES", extraRoles: ["PURCHASING"] };
    expect(can.editPrice(both) && can.purchase(both)).toBe(true);
    expect(menuAllows(both, "customers") && menuAllows(both, "suppliers")).toBe(true);
    expect(rolesOf("ADMIN")).toEqual(["SALES"]); expect(rolesOf("WAREHOUSE")).toEqual(["PURCHASING"]); expect(rolesOf("MANAGER")).toEqual(["ENGINEER"]);
    expect(hasRole({ role: "ENGINEER", extraRoles: ["HR"] }, "HR")).toBe(true);
  });
  it("主管 is an engineer who approves: same money as any engineer", () => {
    const lead = { role: "ENGINEER", approver: true };
    expect(isApprover(lead) && can.team(lead)).toBe(true); expect(isApprover({ role: "ENGINEER" })).toBe(false); expect(isApprover("MD")).toBe(true);
    for (const c of [can.price, can.cost, can.margin, can.bank, can.pay]) expect(c(lead)).toBe(false);
    expect(scoped(lead)).toBe(true); expect(noOrders("HR")).toBe(true); expect(scoped("PURCHASING")).toBe(false);
  });
  it("menus and pages by role, and whose a page is", () => {
    expect(menuAllows("HR", "payroll")).toBe(true); expect(menuAllows("HR", "ledger") || menuAllows("HR", "opportunities")).toBe(false);
    // 朱总 2026-12-02: 客户基本信息对公司内部所有人可见 — the customer directory is in every role's menu
    expect(["MD", "HR", "FINANCE", "PURCHASING", "SALES", "ENGINEER"].every((r) => menuAllows(r, "customers"))).toBe(true);
    expect(menuAllows("ENGINEER", "finReports") || menuAllows("SALES", "ledger")).toBe(false);
    expect(menuAllows("MD", "permissions")).toBe(true);
    expect(pathAllows("SALES", "/customers/new")).toBe(true); expect(pathAllows("FINANCE", "/customers/new") || pathAllows("ENGINEER", "/customers/new")).toBe(false);
    expect(pathAllows("PURCHASING", "/purchasing/orders/new")).toBe(true); expect(pathAllows("SALES", "/purchasing/orders/new")).toBe(false);
    expect(pathAllows("HR", "/finance/expenses")).toBe(true); expect(pathAllows("HR", "/finance/payables")).toBe(false);
    expect(menuOwners("payroll")).toContain("HR"); expect(pathOwners("/finance/payables")).toEqual(["FINANCE"]); expect(pathOwners("/purchasing/orders/new")).toEqual(["PURCHASING"]);
  });
  it("strips money by field name at any depth", () => {
    const order = { no: "QTTH1", total: 100, customer: { code: "CTH1", name: "TEST Customer Co.", addressEn: "1 Rama Rd", taxId: "0109900000002", contacts: [{ name: "Khun A" }] }, quoteLines: [{ description: "x", qty: 1, unitPrice: 100, unitCost: 60, part: { sku: "P1", lastCost: 55 } }], marginPct: 40, entity: { bankAccounts: [{ accountNo: "1" }] } };
    const eng = stripMoney(order, "ENGINEER") as Record<string, unknown>;
    expect(JSON.stringify(eng)).not.toMatch(/100|60|55|40|accountNo/); expect((eng.quoteLines as unknown[]).length).toBe(1); expect(JSON.stringify(eng)).toMatch(/TEST Customer/);
    // PUR: what we paid for a part, never the customer's price, the quote's cost and margin. Of the customer: the code and
    // the name (朱总 2026-11-30), the tax number and the address (朱总 2026-12-02: 公开信息对公司内部所有人可见) — never the people
    const pur = JSON.stringify(stripMoney(order, "PURCHASING"));
    expect(pur).toMatch(/lastCost/); expect(pur).not.toMatch(/unitPrice|unitCost|marginPct|total|accountNo|Khun/); expect(pur).toMatch(/CTH1/); expect(pur).toMatch(/TEST Customer/); expect(pur).toMatch(/Rama/); expect(pur).toMatch(/0109900000002/);
    // Sales: price only — no cost, no margin, never what we paid (派修单 v4 第 2 条)
    const sal = JSON.stringify(stripMoney(order, "SALES"));
    expect(sal).toMatch(/unitPrice/); expect(sal).not.toMatch(/unitCost|marginPct|lastCost|accountNo/);
    expect(can.cost("SALES")).toBe(false); expect(JSON.stringify(stripMoney(order, "HR"))).toMatch(/TEST Customer/); expect(JSON.stringify(stripMoney(order, "HR"))).not.toMatch(/Khun/); expect(JSON.stringify(stripMoney(order, "HR"))).toMatch(/Rama/);
    expect(ROLES6.every((r) => can.customerNames(r))).toBe(true); expect(can.customerDetails("PURCHASING") || can.customerDetails("HR")).toBe(false);
    expect(stripMoney(order, "MD")).toBe(order);
  });
});
