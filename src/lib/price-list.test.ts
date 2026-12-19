import { describe, expect, it } from "vitest";
import { frameOf, freightShares, itemsTotal, parsePriceCsv, polesOf, powerKw, priceOf, scopeText, tickedItems, type PriceItem, hpOf } from "./price-list";

// a small list of our own making — the shape of a partner's list, none of its figures
const csv = `supplier_code,item_group,item_name_zh,key_type,key_value,hp,poles,frame_series,unit,price_thb_ex_vat,note
X,rewind,重绕线圈,power_kw,7.5,10HP,4P,,台,1000,
X,rewind,重绕线圈,power_kw,7.5,10HP,6P,,台,1300,
X,rewind,重绕线圈,power_kw,11,15HP,4P,,台,1500,
X,bearing,轴承,bearing_model,ZZ6308,,,,个,70,
X,bearing,轴承,bearing_model,6316-2Z-C3,,,,个,400,
X,fan,风叶,frame,132,,,Y,个,20,
X,fan,风叶,frame,132,,,Y2,个,30,
X,end_cover,端盖,frame,132,,,Y2,个,90,
X,freight,运费 4 轮车,trip,50km,,,,趟,1000,
X,nonsense,?,x,1,,,,个,5,
X,fan,风叶,frame,160,,,Y2,个,,`;
const { items: list, bad } = parsePriceCsv(csv);

describe("price list", () => {
  it("reads the CSV and names the rows it cannot read", () => { expect(list).toHaveLength(9); expect(bad).toEqual([11, 12]); });
  it("power, poles, frame", () => {
    expect(powerKw("10HP")).toBe(7.5); expect(powerKw("25 hp")).toBe(18.5); expect(powerKw("12HP")).toBe(8.95); expect(powerKw("7.5 kW")).toBe(7.5); expect(powerKw(7.5)).toBe(7.5); expect(powerKw("x")).toBeNull();
    expect([polesOf(2900), polesOf(1450), polesOf(960), polesOf(720), polesOf(null)]).toEqual([2, 4, 6, 8, null]);
    expect(frameOf("Y2-132M")).toEqual({ series: "Y2", size: "132" }); expect(frameOf("Y132S-4")).toEqual({ series: "Y", size: "132" }); expect(frameOf("YE3-132S")).toEqual({ series: "YE3", size: "132" }); expect(frameOf("132")).toBeNull();
  });
  const m = { powerKw: 7.5, rpm: 1450, frame: "Y2-132M", bearingDe: "6308 ZZ", bearingNde: "ZZ6308" };
  it("prices what the list has, exactly", () => {
    expect(priceOf(list, m, "rewind").price).toBe(1000);
    expect(priceOf(list, { ...m, rpm: 2900 }, "rewind").price).toBe(1000); // 2 poles read the 4P column
    expect(priceOf(list, { ...m, rpm: 960 }, "rewind").price).toBe(1300);
    expect(priceOf(list, m, "bearing_de").price).toBe(70); expect(priceOf(list, m, "bearing_nde").price).toBe(70);
    expect(priceOf(list, m, "fan").price).toBe(30); expect(priceOf(list, { ...m, frame: "Y132M" }, "fan").price).toBe(20);
    expect(priceOf(list, m, "end_cover_de").price).toBe(90);
  });
  it("never takes the nearest: what is not listed is said so", () => {
    expect(priceOf(list, { ...m, powerKw: 9 }, "rewind")).toMatchObject({ price: null, why: "NOT_LISTED" });
    expect(priceOf(list, { ...m, powerKw: 250 }, "rewind")).toMatchObject({ price: null, why: "NOT_LISTED" });
    expect(priceOf(list, { ...m, rpm: 720 }, "rewind")).toMatchObject({ price: null, why: "SPECIAL" });
    expect(priceOf(list, { ...m, special: true }, "rewind")).toMatchObject({ price: null, why: "SPECIAL" });
    expect(priceOf(list, { ...m, frame: "YE3-132S" }, "fan")).toMatchObject({ price: null, why: "NOT_LISTED" });
    expect(priceOf(list, { ...m, frame: "Y2-200L" }, "fan")).toMatchObject({ price: null, why: "NOT_LISTED" });
    expect(priceOf(list, { ...m, bearingDe: "6308-2RS" }, "bearing_de")).toMatchObject({ price: null, why: "NOT_LISTED" });
    expect(priceOf(list, { ...m, bearingDe: "" }, "bearing_de")).toMatchObject({ price: null, why: "NO_SPEC" });
    expect(priceOf(list, { ...m, rpm: null }, "rewind")).toMatchObject({ price: null, why: "NO_SPEC" });
  });
  it("ticked items: list prices, typed prices where the list has none, 其他 with words", () => {
    const it1 = tickedItems(list, m, [{ choice: "rewind" }, { choice: "bearing_de" }, { choice: "bearing_nde" }, { choice: "fan" }]);
    expect(itemsTotal(it1)).toBe(1170); expect(it1.every((x) => !x.manual)).toBe(true);
    expect(() => tickedItems(list, { ...m, powerKw: 250 }, [{ choice: "rewind" }])).toThrow("ITEM_NEEDS_PRICE:rewind");
    const it2 = tickedItems(list, { ...m, powerKw: 250 }, [{ choice: "rewind", typed: 60000 }], [{ label: "动平衡", price: 800 }, {}]);
    expect(it2.map((x) => [x.choice, x.price, x.manual])).toEqual([["rewind", 60000, true], ["other", 800, true]]);
    expect(() => tickedItems(list, m, [], [{ price: 5 }])).toThrow("OTHER_NEEDS_WORDS");
    expect(() => tickedItems(list, m, [], [{ label: "x" }])).toThrow("OTHER_NEEDS_PRICE");
    expect(scopeText(it1).en).toBe("Repair: stator rewinding; drive-end bearing replacement; non-drive-end bearing replacement; cooling fan replacement");
    expect(scopeText([]).en).toBe("Repair");
  });
  it("freight is shared by the machines", () => { expect(freightShares(1000, 2)).toEqual([500, 500]); expect(freightShares(1000, 3)).toEqual([333.33, 333.33, 333.34]); expect(freightShares(0, 2)).toEqual([0, 0]); });
  it("a plate in HP is looked up by the list's HP column; the same HP twice falls back to kW", () => {
    const l = parsePriceCsv(`supplier_code,item_group,item_name_zh,key_type,key_value,hp,poles,frame_series,unit,price_thb_ex_vat,note
X,rewind,r,power_kw,90,125HP,4P,,台,32000,
X,rewind,r,power_kw,18.5,25HP,4P,,台,6600,
X,rewind,r,power_kw,19,25HP,4P,,台,8400,`).items;
    expect(priceOf(l, { powerKw: powerKw("125HP"), hp: hpOf("125HP"), rpm: 1480 }, "rewind").price).toBe(32000);
    expect(priceOf(l, { powerKw: powerKw("25HP"), hp: hpOf("25HP"), rpm: 1480 }, "rewind").price).toBe(6600);
    expect(priceOf(l, { powerKw: powerKw("60HP"), hp: hpOf("60HP"), rpm: 1480 }, "rewind").why).toBe("NOT_LISTED");
  });
});
