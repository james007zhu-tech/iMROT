import { describe, expect, it } from "vitest";
import { fitView, isShortMapLink, parseCoordsCsv, parseMapLink, project, provinceCentre, unproject } from "./geo";

describe("客户地图 · 坐标", () => {
  it("reads the point from a pasted map link or typed coordinates; the pin wins over the view", () => {
    expect(parseMapLink("https://www.google.com/maps/place/Some+Plant/@12.7001,101.1502,17z/data=!3m1!4b1!4m6!3m5!1s0x0:0x0!8m2!3d12.701234!4d101.154321")).toEqual({ lat: 12.701234, lng: 101.154321 });
    expect(parseMapLink("https://www.google.com/maps/@13.1234,100.9876,15z")).toEqual({ lat: 13.1234, lng: 100.9876 });
    expect(parseMapLink("https://maps.google.com/?q=12.68,101.28")).toEqual({ lat: 12.68, lng: 101.28 });
    expect(parseMapLink("https://www.google.com/maps/search/?api=1&query=12.68%2C101.28")).toEqual({ lat: 12.68, lng: 101.28 });
    expect(parseMapLink("12.9236, 101.0132")).toEqual({ lat: 12.9236, lng: 101.0132 });
    expect(parseMapLink("https://maps.app.goo.gl/AbCdEf123")).toBeNull();
    expect(isShortMapLink("https://maps.app.goo.gl/AbCdEf123")).toBe(true);
    expect(parseMapLink("95.1, 300")).toBeNull();
    expect(parseMapLink("hello")).toBeNull();
  });
  it("falls back to the centre of the province named last in the address", () => {
    expect(provinceCentre("7/1 Moo 4, Map Kha, Nikhom Phatthana, Rayong 21180")?.province).toBe("rayong");
    expect(provinceCentre("99 ถนนชลบุรี ต.มาบข่า จ.ระยอง")?.province).toBe("rayong");
    expect(provinceCentre("春武里府是拉差")?.province).toBe("chonburi");
    expect(provinceCentre("somewhere")).toBeNull();
  });
  it("projects there and back, and fits a view around the points", () => {
    const p = { lat: 12.68, lng: 101.28 }, q = project(p, 10), r = unproject(q.x, q.y, 10);
    expect(Math.abs(r.lat - p.lat) < 1e-9 && Math.abs(r.lng - p.lng) < 1e-9).toBe(true);
    const v = fitView([{ lat: 12.6, lng: 101.0 }, { lat: 13.8, lng: 100.5 }], 800, 600);
    expect(v.zoom).toBeGreaterThanOrEqual(7); expect(v.zoom).toBeLessThanOrEqual(9); expect(v.centre.lat).toBeCloseTo(13.2, 5);
    expect(fitView([], 800, 600).zoom).toBe(8);
  });
  it("reads the coordinates table: 高 / 中 / 低 with a point, 无 without", () => {
    const { rows, bad } = parseCoordsCsv("cth,customer,taxid,plants,assets,lat,lng,source,confidence,note,hollow_on_map\nCTH1,A,,1,5,12.7,101.1,map,高,,no\nCTH2,B,,0,1,13.0,101.0,district,低,office,yes\nCTH3,C,,0,1,,,,无,no address,\nCTH4,D,,0,1,abc,1,,高,,\nCTH5,E,,0,1,,,,高,,");
    expect(rows.map((r) => [r.cth, r.confidence, r.lat])).toEqual([["CTH1", "HIGH", 12.7], ["CTH2", "LOW", 13], ["CTH3", "NONE", null]]);
    expect(bad).toEqual([5, 6]);
  });
  it("reads the EEC pack: sourced points, historical ones, plants of one customer; no_pin rows are left alone", () => {
    const { rows, bad, skipped } = parseCoordsCsv('record_id,opth_customer_id,legal_name,site,province,estate,address_reference,latitude,longitude,coordinate_type,position_status,map_policy,priority_sector,opth_industry_raw,source_urls,note\nCTH1,CTH1,"A Co., Ltd.",OPTH,Rayong,,"7/1 Moo 4, X",,,,address_only,no_pin,,,http://x,\nCTH2,CTH2,B,OPTH,Rayong,,addr,12.96,101.10,company_published_poi,site_reference,site_layer,,,http://x,"two\nlines"\nCTH3,CTH3,C,OPTH,Rayong,,addr,12.86,101.07,historical_factory_registry,historical,review_layer_only,,,http://x,old\nCTH4-P2,CTH4,D,第2厂,Rayong,,addr,12.93,101.11,mapped_plant_site,site_reference,site_layer,,,http://x,');
    expect(rows.map((r) => [r.cth, r.plant, r.confidence, r.lat])).toEqual([["CTH2", null, "HIGH", 12.96], ["CTH3", null, "HISTORICAL", 12.86], ["CTH4", "2", "HIGH", 12.93]]);
    expect(bad).toEqual([]); expect(skipped).toBe(1);
  });
});
