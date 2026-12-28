/**
 * 客户地图 (开发说明 §13, 验收 25–36): the five numbers of a site follow a machine through the documents — 待维修 → 已入库 →
 * 在供应商处 → 维修完成, never two at once; the drill-down list has exactly the machines of the number; a machine held
 * too long turns its site orange; positions come from a pasted link, the coordinates table or — hollow — the province.
 *   set -a && . ./.env && set +a && BUSINESS_CLOSURE=on npx tsx scripts/dev/probe-customer-map.ts
 */
import { prisma } from "../../src/lib/db";
import { onboardAsset } from "../../src/server/alm";
import { createCustomerAtIntake } from "../../src/server/crm";
import { receiveEquipment, setQuoteLines } from "../../src/server/slm-docs";
import { confirmCustomerPo, createServiceOrder } from "../../src/server/slm";
import { decidePurchaseOrder } from "../../src/server/purchasing";
import { routeIntake, setRoutingRule } from "../../src/server/intake-route";
import { submitPartnerQuote } from "../../src/server/partner-portal";
import { collectFromPartner, partnerProgress } from "../../src/server/partner-flow";
import { devices, importCoords, mapData, periodOf, setLocation } from "../../src/server/customer-map";
import { deviceRows } from "../../src/server/customer-map-list";
import { metricById } from "../../src/lib/metrics";
// 完工数据 and 我方验收 (rule 127): invented figures
const MEAS = { insulation: 550, rUV: 1.21, rVW: 1.2, rWU: 1.22 }, BACK = { carrier: "Van", by: "Probe Collector", at: new Date().toISOString() };

const assert = (ok: unknown, what: string) => { if (!ok) throw new Error(`CUSTOMER-MAP FAIL: ${what}`); console.log(`  ok  ${what}`); };
const fails = async (f: () => Promise<unknown>) => f().then(() => "ran", (e) => (e as Error).message.split(":")[0]);
const stamp = String(Date.now()).slice(-6);
const shot = (n: string) => [{ name: `${n}.jpg`, url: `/api/uploads/probe-${n}-${stamp}.jpg`, kind: "ER_PHOTO" }];

async function main() {
  const md = await prisma.employee.findFirstOrThrow({ where: { role: "MD", active: true } });
  const eng = await prisma.employee.findFirstOrThrow({ where: { role: "ENGINEER", active: true, kind: "CARBON" } });
  const sales = await prisma.employee.findFirstOrThrow({ where: { role: "SALES", active: true, kind: "CARBON" } });
  const hr = await prisma.employee.findFirst({ where: { role: "HR", active: true, extraRoles: { isEmpty: true } } });
  const partner = await prisma.supplier.create({ data: { code: `STHM${stamp}`, name: `Probe Map Partner ${stamp} Co., Ltd.`, isPartner: true, capabilities: ["MOTOR"], currency: "THB", lat: 12.93, lng: 101.02 } as never });
  const login = await prisma.supplierLogin.create({ data: { supplierId: partner.id, name: "Khun Map", login: `${partner.code}-1`, passwordHash: "x" } });
  const pme = { id: login.id, login: login.login, name: login.name, supplierId: partner.id };
  const before = await prisma.repairRoutingRule.findMany();
  await setRoutingRule({ actorCode: md.code, assetType: "MOTOR", mode: "PARTNER", supplierId: partner.id });
  try {
    const c = await createCustomerAtIntake({ actorCode: eng.code, name: `Probe Map ${stamp} Customer Co., Ltd.` });
    await prisma.customer.update({ where: { id: c.id }, data: { salesId: sales.id, taxId: `0105${stamp}6601`, branchCode: "00000", addressEn: "7 Moo 4, Map Kha, Nikhom Phatthana, Rayong 21180" } });
    const plant = await prisma.plant.create({ data: { customerId: c.id, code: "P1", name: "Mixing" } as never });
    const mine = async (now = new Date(), f: Record<string, unknown> = {}) => (await mapData(md, { customerCode: c.code, ...f } as never, now))!;
    const siteOf = async (now?: Date, f?: Record<string, unknown>) => (await mine(now, f)).customers.find((s) => s.id === c.id);

    console.log("验收 25、29、30、36：点的位置——没有坐标不乱放 → 粘贴地图链接（实心、人工确认）");
    for (let i = 0; i < 3; i++) await onboardAsset({ createdByEmployeeCode: md.code, type: "VFD", serialNumber: `MV${stamp}-${i}`, customerId: c.id, plantId: plant.id, initialStatus: "IN_SERVICE" });
    const spare = await onboardAsset({ createdByEmployeeCode: md.code, type: "VFD", serialNumber: `MV${stamp}-S`, customerId: c.id, plantId: plant.id, initialStatus: "SPARE" });
    let s = (await siteOf())!;
    assert(s.n.drives === 3 && s.located === "NONE" && s.lat === null && (await mine()).unlocated.some((x) => x.id === c.id) && s.plants.length === 1 && s.plants[0].n.drives === 3 && s.plantCount === 1 && s.machines === 4, "3 台在役变频器（备用的不算）；工厂和客户都没有坐标 → 不放到府中心或任何猜的位置，进「没定位」；客户下面带着它的分厂");
    assert((await fails(() => setLocation({ actorCode: eng.code, kind: "PLANT", id: plant.id, link: "12.7, 101.1" }))) === "NO_PERMISSION" && (await fails(() => setLocation({ actorCode: md.code, kind: "PLANT", id: plant.id, link: "not a link" }))) === "MAP_LINK_UNREADABLE", "工程师不能改位置；读不出位置的链接被拒");
    await setLocation({ actorCode: sales.code, kind: "PLANT", id: plant.id, link: "https://www.google.com/maps/place/Probe+Plant/@12.9001,101.0502,17z/data=!3m1!4b1!4m6!3m5!1s0x0:0x0!8m2!3d12.901234!4d101.054321" });
    s = (await siteOf())!;
    assert(s.located === "PLANT" && !s.hollow && s.confidence === "CONFIRMED" && s.lat === 12.901234 && s.lng === 101.054321 && s.plants[0].lat === 12.901234 && !(await mine()).unlocated.some((x) => x.id === c.id), "销售在工厂上粘贴 Google 地图链接 → 客户的点用它第一个有位置的工厂，实心，人工确认；分厂自己也有点");

    console.log("验收 26：一台设备在各个时刻只落在一个数字里");
    const w = await onboardAsset({ createdByEmployeeCode: eng.code, type: "VFD", serialNumber: `MW${stamp}`, customerId: c.id, plantId: plant.id, initialStatus: "IN_SERVICE" });
    await createServiceOrder({ createdByEmployeeCode: md.code, customerId: c.id, mode: "REPAIR", assetCodes: [w.code], reportedSymptom: "trips on start" });
    const n = async (now?: Date, f?: Record<string, unknown>) => { const x = (await siteOf(now, f))!.n; return `${x.waiting}/${x.inhouse}/${x.partner}/${x.done}`; };
    assert((await n()) === "1/0/0/0", "报修了、设备还没进门：待维修 1");
    const m1 = await onboardAsset({ createdByEmployeeCode: eng.code, type: "MOTOR", serialNumber: `MM${stamp}-1`, customerId: c.id, plantId: plant.id });
    const m2 = await onboardAsset({ createdByEmployeeCode: eng.code, type: "MOTOR", serialNumber: `MM${stamp}-2`, customerId: c.id, plantId: plant.id });
    const ev = await receiveEquipment({ actorCode: eng.code, items: [{ assetCode: m1.code, fault: "noise", attachments: shot("m1") }, { assetCode: m2.code, fault: "burnt", attachments: shot("m2") }] });
    const r = (await routeIntake({ erNo: ev.sourceDocNo!, actorCode: eng.code })).routed[0], no = r.orderNo, pr = r.prth!;
    assert((await n()) === "1/2/0/0", "两台电机进门（接收单）：已入库 2");
    await submitPartnerQuote(pme, pr, { lines: [{ lineNo: 1, price: 2000 }, { lineNo: 2, price: 3000 }], leadTimeDays: 7, warrantyDays: 90 });
    assert((await n()) === "1/0/2/0", "合作伙伴签收（交接）：在供应商处 2，已入库 0");
    const q = await prisma.serviceOrder.findUniqueOrThrow({ where: { no }, include: { lines: { orderBy: { lineNo: "asc" } } } });
    await setQuoteLines({ serviceOrderNo: no, actorCode: sales.code, warrantyDays: 90, lines: q.lines.map((l) => ({ assetCode: l.assetCode ?? undefined, description: l.description, descriptionLocal: l.descriptionLocal ?? undefined, qty: 1, unit: "set", unitPrice: Number(l.unitPrice) })) });
    await confirmCustomerPo({ no, actorCode: sales.code, poLines: [], agreed: true });
    const po = await prisma.purchaseOrder.findFirstOrThrow({ where: { serviceOrder: { no } } });
    await decidePurchaseOrder({ no: po.no, actorCode: md.code, approve: true });
    assert((await n()) === "1/0/2/0", "采购单发出后仍是：在供应商处 2");

    console.log("验收 27：点「在供应商处 2」→ 清单正好 2 行，有送出日期、天数和询价单、采购单的链接；同一个网址参数结果相同");
    const list = await deviceRows(md, { state: "partner", site: plant.id });
    assert(list.rows.length === 2 && list.rows.every((x) => x.since && x.days === 0 && x.docs.prth?.no === pr && x.docs.poth?.no === po.no && x.docs.er?.no === ev.sourceDocNo && x.docs.qt?.no === no && x.holder === partner.name) && list.title.includes("Mixing"), "清单 2 行：送出日期、天数、接收单 / 询价单 / 业务单 / 采购单都能点");
    assert(JSON.stringify((await deviceRows(sales, { state: "partner", site: plant.id })).rows.map((x) => x.assetCode)) === JSON.stringify(list.rows.map((x) => x.assetCode)) && (await deviceRows(md, { state: "inhouse", site: plant.id })).rows.length === 0 && (await deviceRows(md, { state: "drives", site: plant.id })).rows.length === (await siteOf())!.n.drives, "另一个人用同样的参数打开，结果相同；「在用变频器」清单的台数和地图上的数字一致");
    assert(!JSON.stringify(list.rows).match(/"(unitPrice|unitCost|amount|price|total|subtotal)"/i), "清单里没有金额字段");

    const byCust = await deviceRows(md, { state: "partner", site: `cust:${c.id}` });
    assert(byCust.rows.length === 2 && byCust.title.includes("Probe Map") && (await siteOf())!.plants.find((x) => x.key === plant.id)!.n.partner === 2, "客户一层的数字点进去是这家客户的全部设备；再下钻到分厂，分厂有自己的五个数字");

    console.log("验收 28：在供应商处超过 30 天 → 工厂点变橙色，排在「要处理的」前面");
    assert((await siteOf())!.color === "blue", "都在期限内：蓝色");
    const later = new Date(Date.now() + 31 * 86_400_000), board = await mine(later);
    const st = board.customers.find((x) => x.id === c.id)!;
    assert(st.color === "orange" && st.late >= 2 && board.todo[0].state === "partner" && board.todo[0].days === 31 && board.todo.some((x) => x.assetCode === w.code && x.state === "waiting"), "31 天后：橙色；「要处理的」里在供应商处的两台排最前，报修超过 3 天还没进门的那台也在");

    console.log("验收 26（续）、33：维修完成 → 取回之后才算；时间段只影响「维修完成」");
    for (const m of [m1, m2]) { await partnerProgress(pme, pr, { assetCode: m.code, stage: "COMPLETED", measures: MEAS, note: "ok", files: [{ name: "run.mp4", url: `/api/uploads/pt-r-${m.code}-${stamp}.mp4`, takenAt: new Date().toISOString() }] }); await (await import("../../src/server/partner-flow")).checkPartnerEvidence({ orderNo: no, assetCode: m.code, ok: true, measures: { ...MEAS, appearance: "OK" as const }, logistics: BACK, actorCode: sales.code }); }
    // 我方验收 (rule 127): the acceptance of the last machine is the collection — the return record and the delivery note write themselves
    assert((await prisma.deliveryNote.count({ where: { serviceOrder: { no }, status: "ISSUED" } })) === 1 && (await n()) === "1/0/0/2" && (await collectFromPartner({ poNo: po.no, actorCode: sales.code }).then(() => "", (e) => String((e as Error).message).split(":")[0])) === "COLLECT_NOTHING", "两台都验收通过：已取回，在供应商处 0，维修完成 2");
    const lastYear = periodOf("custom", `${new Date().getFullYear() - 1}-01-01`, `${new Date().getFullYear() - 1}-12-31`);
    assert((await n(undefined, { from: lastYear.from, to: lastYear.to })) === "1/0/0/0" && (await n(undefined, periodOf("month"))) === "1/0/0/2", "时间段换成去年：维修完成 0，其余不变；本月：2");
    const all = await devices(md, { customerCode: c.code });
    assert(new Set(all.filter((d) => d.state !== "done").map((d) => d.assetCode)).size === all.filter((d) => d.state !== "done").length && (await siteOf())!.n.drives >= 3 && !!spare, "每台设备只出现在一个「现在」的数字里");

    console.log("验收 31：角色");
    assert((await mapData(md, { customerCode: c.code }))!.partners.some((p) => p.code === partner.code && p.lat === 12.93) && (await mapData(eng, { customerCode: c.code }))!.partners.length === 0, "MD 看得到合作伙伴图层（含位置）；工程师看不到");
    if (hr) assert((await mapData(hr, {})) === null && (await devices(hr, {})).length === 0, "HR 打不开看板"); else console.log("  --  本地没有纯 HR 账号，这一条跳过");
    const bot = await prisma.employee.findFirst({ where: { kind: "SILICON", active: true, role: "SALES" } });
    if (bot) assert(!(await mapData(bot, {}))!.customers.some((x) => x.id === c.id), "硅基 KAM 只看到分给它的客户"); else console.log("  --  本地没有硅基 KAM，这一条跳过");

    console.log("验收 35：导入客户坐标表");
    const c2 = await createCustomerAtIntake({ actorCode: eng.code, name: `Probe Map ${stamp} Second Co., Ltd.` }), c3 = await createCustomerAtIntake({ actorCode: eng.code, name: `Probe Map ${stamp} Third Co., Ltd.` });
    for (const x of [c2, c3]) await onboardAsset({ createdByEmployeeCode: md.code, type: "VFD", serialNumber: `MX${stamp}-${x.id.slice(-4)}`, customerId: x.id, initialStatus: "IN_SERVICE" });
    await setLocation({ actorCode: md.code, kind: "CUSTOMER", id: c.id, link: "12.5, 101.5" });
    const csv = `cth,customer,taxid,plants,assets,lat,lng,source,confidence,note,hollow_on_map\n${c.code},A,,1,4,13.1,101.1,map,高,,no\n${c2.code},B,,0,1,13.2,100.9,district,低,office,yes\n${c3.code},C,,0,1,,,,无,no address,\nCTH0000000,D,,0,1,13,101,map,高,,no`;
    assert((await fails(() => importCoords({ actorCode: sales.code, csv }))) === "MD_ONLY" && (await fails(() => importCoords({ actorCode: md.code, csv: csv + "\nCTHX,E,,0,1,abc,1,,高,," }))) === "COORDS_CSV_ROWS", "只有 MD 能导入；有读不出的行整份不导入");
    const imp = await importCoords({ actorCode: md.code, csv });
    const [k1, k2, k3] = await Promise.all([c.id, c2.id, c3.id].map((id) => prisma.customer.findUniqueOrThrow({ where: { id } })));
    assert(imp.written === 2 && imp.unknown.join() === "CTH0000000" && imp.kept.join() === c.code && k1.lat === 12.5 && k1.locationConfidence === "CONFIRMED" && k2.locationConfidence === "LOW" && k2.lat === 13.2 && k3.locationConfidence === "NONE" && k3.lat === null, "写入 2 家；不在系统里的编号列出来；人工确认过的位置没有被覆盖");
    const b2 = (await mapData(md, {}))!;
    assert(b2.customers.find((x) => x.id === c2.id)!.hollow && b2.unlocated.some((x) => x.id === c3.id) && b2.customers.filter((x) => x.id === c2.id).length === 1, "「低」的点画成空心；「无」的进「没定位」清单；一家客户一个点");

    console.log("朱总 12-20：前十大客户（按设备台数）；EEC 交接包的坐标表");
    const big = await createCustomerAtIntake({ actorCode: eng.code, name: `Probe Map ${stamp} Big Co., Ltd.` });
    const top = (await mapData(md, {}))!.customers.filter((x) => x.rank).sort((a, b) => a.rank! - b.rank!);
    assert(top.length === 10 && top.every((x, i) => x.rank === i + 1 && (i === 0 || x.machines <= top[i - 1].machines)) && (await mapData(md, {}))!.customers.filter((x) => !x.rank).every((x) => x.machines <= top[9].machines), "正好 10 家有名次，按设备台数从多到少；其余没有名次");
    const p2 = await prisma.plant.create({ data: { customerId: big.id, code: "P2", name: "二厂" } as never });
    await onboardAsset({ createdByEmployeeCode: md.code, type: "VFD", serialNumber: `MB${stamp}`, customerId: big.id, plantId: p2.id, initialStatus: "IN_SERVICE" });
    const pack = `record_id,opth_customer_id,legal_name,site,province,estate,address_reference,latitude,longitude,coordinate_type,position_status,map_policy,priority_sector,opth_industry_raw,source_urls,note\n${c3.code},${c3.code},"C Co., Ltd.",OPTH 企业档案,Rayong,,"7/1 Moo 4, X",,,,address_only,no_pin,,,http://x,\n${c2.code},${c2.code},B,OPTH 企业档案,Rayong,,addr,12.86,101.07,historical_factory_registry,historical,review_layer_only,,,http://x,old\n${big.code}-P2,${big.code},D,第2厂,Rayong,,addr,12.93,101.11,mapped_plant_site,site_reference,site_layer,,,http://x,\n${big.code}-P7,${big.code},D,第7厂,Rayong,,addr,12.94,101.12,mapped_plant_site,site_reference,site_layer,,,http://x,`;
    const got = await importCoords({ actorCode: md.code, csv: pack });
    const b3 = (await mapData(md, {}))!, hc = b3.customers.find((x) => x.id === c2.id)!, bc = b3.customers.find((x) => x.id === big.id)!;
    assert(got.written === 1 && got.plantsWritten === 1 && got.skipped === 1 && got.noPlant.join() === `${big.code}/7` && (await prisma.customer.findUniqueOrThrow({ where: { id: c3.id } })).locationConfidence === "NONE", "交接包：没有坐标的行不落点；历史坐标写到客户；分厂的行写到对应的工厂档案，对不上的列出来");
    assert(hc.historical && hc.hollow && b3.historical.some((x) => x.id === c2.id) && bc.located === "PLANT" && bc.lat === 12.93 && !bc.hollow && bc.plants[0].lat === 12.93, "历史登记坐标单独一类（默认不上图，空心）；只有分厂有坐标的客户，用分厂的点");

    console.log("验收 34：经营概览的三个数");
    const avg = await metricById("avg_days_report_to_accept")!.run(prisma as never, {}, undefined), rev = await metricById("revenue_per_month")!.run(prisma as never, { months: 12 }, undefined);
    assert(avg.values[0] >= 0 && rev.unit === "THB", `报修到验收平均天数不再是负数（${avg.values[0]}）；每月开票收入用泰铢`);
    { // 有坐标的客户都上看板 (朱总 2026-12-20): a customer with a point and no machine file is on the board; one with neither is not
    const mdX = await prisma.employee.findFirstOrThrow({ where: { role: "MD", active: true } });
    const bare = await prisma.customer.findFirstOrThrow({ where: { assets: { none: {} }, serviceOrders: { none: {} }, lat: null, plants: { none: {} } }, orderBy: { code: "desc" } });
    const off = await mapData(mdX, {});
    assert(!off!.customers.some((c) => c.id === bare.id), "a customer with no machine and no point is not on the board");
    await prisma.customer.update({ where: { id: bare.id }, data: { lat: 12.93, lng: 101.11, locationConfidence: "HIGH", locationSource: "probe" } });
    try { const on = await mapData(mdX, {}); const c = on!.customers.find((x) => x.id === bare.id);
      assert(c && c.located === "SITE" && c.machines === 0 && !c.historical, "given a point it is on the board, with no machines");
      await prisma.customer.update({ where: { id: bare.id }, data: { locationConfidence: "HISTORICAL" } });
      assert((await mapData(mdX, {}))!.customers.find((x) => x.id === bare.id)?.historical === true, "a reference point comes as historical (hidden until asked for)");
    } finally { await prisma.customer.update({ where: { id: bare.id }, data: { lat: null, lng: null, locationConfidence: null, locationSource: null } }); }
  }
  console.log("CUSTOMER-MAP PROBE OK");
  } finally {
    await prisma.repairRoutingRule.deleteMany({});
    for (const r of before) await prisma.repairRoutingRule.create({ data: { assetType: r.assetType, mode: r.mode, supplierId: r.supplierId, updatedBy: r.updatedBy } });
  }
}
main().catch((e) => { console.error(e); process.exit(1); }).finally(() => prisma.$disconnect());
