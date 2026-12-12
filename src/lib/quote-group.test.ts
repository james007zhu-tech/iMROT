import { describe, expect, it } from "vitest";
import { byMachine, machineOf, sameTotal } from "./quote-group";

const L = (lineNo: number, description: string, unitPrice: number, x: Partial<Parameters<typeof byMachine>[0][number]> = {}) =>
  ({ lineNo, description, qty: 1, unit: "job", unitPrice, amount: unitPrice * (x.qty ?? 1), ...x });

describe("one priced row per machine (朱总 2026-12-12)", () => {
  const machines = new Map([["ATH99990013", { name: "SAMPLE YE2-132S2-2 7.5kW", serial: "S-0001" }]]);
  it("puts the work for one machine on one row, priced as a total", () => {
    const rows = byMachine([
      L(1, "Bearing replacement", 1200, { assetCode: "ATH99990013", descriptionLocal: "เปลี่ยนตลับลูกปืน", leadDays: 5, customerDocNo: "CGSQ000000000057" }),
      L(2, "Coil rewinding", 3000, { assetCode: "ATH99990013", descriptionLocal: "พันขดลวดใหม่", leadDays: 12, customerDocNo: "CGSQ000000000057" }),
      L(3, "Fan blade replacement", 510, { assetCode: "ATH99990013", descriptionLocal: "เปลี่ยนใบพัด" }),
      L(4, "Transport, both ways", 800),
    ], machines);
    expect(rows).toHaveLength(2);
    expect(rows[0]).toMatchObject({ lineNo: 1, grouped: true, assetCode: "ATH99990013", qty: 1, unit: "job", unitPrice: 4710, amount: 4710, leadDays: 12, customerDocNo: "CGSQ000000000057" });
    expect(rows[0].description).toBe("SAMPLE YE2-132S2-2 7.5kW\nSN S-0001 · ATH99990013\n– Bearing replacement\n– Coil rewinding\n– Fan blade replacement");
    expect(rows[0].descriptionLocal).toBe("SAMPLE YE2-132S2-2 7.5kW\nSN S-0001 · ATH99990013\n– เปลี่ยนตลับลูกปืน\n– พันขดลวดใหม่\n– เปลี่ยนใบพัด");
    expect(rows[0].both.split("\n")[2]).toBe("– Bearing replacement  เปลี่ยนตลับลูกปืน");
    expect(rows[1]).toMatchObject({ lineNo: 2, grouped: false, description: "Transport, both ways", unitPrice: 800 });
  });
  it("leaves a machine with a single line, and goods, as they were typed", () => {
    const rows = byMachine([L(1, "电机重绕 / Motor rewinding\nYE2-132S2-2*7.5kW\nATH99990013", 4710, { unit: "台" }), L(2, "Shaft seal 40×62×8", 95, { qty: 2, unit: "pcs", sku: "NOK-1" })], machines);
    expect(rows.map((r) => r.grouped)).toEqual([false, false]);
    expect(rows[0].description).toBe("电机重绕 / Motor rewinding\nYE2-132S2-2*7.5kW\nATH99990013");
    expect(rows[1]).toMatchObject({ qty: 2, unit: "pcs", sku: "NOK-1", amount: 190 });
  });
  it("finds the machine in the wording when the line's own field is empty, and says its number once", () => {
    expect(machineOf({ description: "Rewinding · ATH99990013" })).toBe("ATH99990013");
    const rows = byMachine([L(1, "Rewinding · CGSQ000000000057 · ATH99990013", 3000, { customerDocNo: "CGSQ000000000057" }), L(2, "Bearings 6308 · ATH99990013", 250, { qty: 2, unit: "pcs", amount: 500 })], machines);
    expect(rows).toHaveLength(1);
    expect(rows[0].description).toBe("SAMPLE YE2-132S2-2 7.5kW\nSN S-0001 · ATH99990013\n– Rewinding\n– Bearings 6308 × 2 pcs");
    expect(rows[0]).toMatchObject({ qty: 1, unit: "job", unitPrice: 3500, descriptionLocal: null });
    const two = byMachine([L(1, "Fan", 10, { assetCode: "ATH99990013", descriptionLocal: "พัดลม", qty: 2, unit: "pcs", amount: 20 }), L(2, "Seal", 5, { assetCode: "ATH99990013", descriptionLocal: "ซีล" })], machines);
    expect(two[0].both.split("\n")[2]).toBe("– Fan  พัดลม × 2 pcs"); // the quantity once, after both languages
  });
  it("keeps two machines apart and the rows in the order the machines first appear", () => {
    const rows = byMachine([L(1, "A1", 100, { assetCode: "ATH99990001" }), L(2, "B1", 10, { assetCode: "ATH99990002" }), L(3, "A2", 200, { assetCode: "ATH99990001" }), L(4, "B2", 20, { assetCode: "ATH99990002" })]);
    expect(rows.map((r) => [r.lineNo, r.assetCode, r.amount])).toEqual([[1, "ATH99990001", 300], [2, "ATH99990002", 30]]);
    expect(rows[0].description).toBe("ATH99990001\n– A1\n– A2"); // no record of the machine: its number alone
  });
  it("never changes the total", () => {
    const lines = [L(1, "a", 33.33, { assetCode: "ATH99990001", qty: 1.5, amount: 50 }), L(2, "b", 0.01, { assetCode: "ATH99990001", qty: 3, amount: 0.03 }), L(3, "c", 19.99)];
    expect(sameTotal(lines, byMachine(lines))).toBe(true);
    expect(sameTotal(lines, [{ qty: 1, unitPrice: 1 }])).toBe(false);
  });
});
