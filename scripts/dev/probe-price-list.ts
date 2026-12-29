/**
 * 合作伙伴价目表 (开发说明 §12, 验收 16–24): the list is imported on the supplier file as a version; the partner ticks
 * repair items in its portal and the prices come from the list in force; what the list does not carry is typed and
 * waits for one of ours; freight is shared by the machines of the trip; a new version leaves given quotes as they are;
 * the customer's quote says what is done and nothing of the partner or its prices.
 * The list here is made up for the probe — no partner's real prices live in the repository.
 *   set -a && . ./.env && set +a && BUSINESS_CLOSURE=on npx tsx scripts/dev/probe-price-list.ts
 */
import { prisma } from "../../src/lib/db";
import { onboardAsset } from "../../src/server/alm";
import { createCustomerAtIntake } from "../../src/server/crm";
import { receiveEquipment } from "../../src/server/slm-docs";
import { routeIntake, setRoutingRule } from "../../src/server/intake-route";
import { confirmPartnerItems, partnerInquiry, submitPartnerQuote } from "../../src/server/partner-portal";
import { currentPriceList, importPriceList, priceListVersions } from "../../src/server/price-list";
import { oddRows, priceOf } from "../../src/lib/price-list";
import { noticesFor } from "../../src/server/notify";

const assert = (ok: unknown, what: string) => { if (!ok) throw new Error(`PRICE-LIST FAIL: ${what}`); console.log(`  ok  ${what}`); };
const fails = async (f: () => Promise<unknown>) => f().then(() => "ran", (e) => (e as Error).message.split(":")[0]);
const stamp = String(Date.now()).slice(-6);
const shot = (n: string) => [{ name: `${n}.jpg`, url: `/api/uploads/probe-${n}-${stamp}.jpg`, kind: "ER_PHOTO" }];
const HEAD = "supplier_code,item_group,item_name_zh,key_type,key_value,hp,poles,frame_series,unit,price_thb_ex_vat,note";
const csv = (rewind75: number) => [HEAD,
  `X,rewind,重绕线圈,power_kw,5.5,7.5,4P,,台,3100,`, `X,rewind,重绕线圈,power_kw,5.5,7.5,6P,,台,4100,`,
  `X,rewind,重绕线圈,power_kw,7.5,10,4P,,台,${rewind75},`, `X,rewind,重绕线圈,power_kw,7.5,10,6P,,台,5100,`,
  `X,rewind,重绕线圈,power_kw,200,270,4P,,台,90000,`, `X,rewind,重绕线圈,power_kw,200,270,6P,,台,99000,`,
  `X,bearing,轴承,bearing_model,ZZ6308,,,,个,310,`, `X,bearing,轴承,bearing_model,ZZ6208,,,,个,210,`,
  `X,fan,风叶,frame,132,,,Y2,个,330,`, `X,fan,风叶,frame,132,,,Y,个,230,`, `X,end_cover,端盖,frame,132,,,Y2,个,610,`,
  `X,freight,运费 4 轮车,trip,50km 内单程,,,,趟,1000,`, `X,freight,运费 6 轮车,trip,50km 内单程,,,,趟,3500,`].join("\n");

async function main() {
  const md = await prisma.employee.findFirstOrThrow({ where: { role: "MD", active: true } });
  const eng = await prisma.employee.findFirstOrThrow({ where: { role: "ENGINEER", active: true, kind: "CARBON" } });
  const sales = await prisma.employee.findFirstOrThrow({ where: { role: "SALES", active: true, kind: "CARBON" } });
  const mk = async (tag: string) => { const s = await prisma.supplier.create({ data: { code: `STH${tag}${stamp}`, name: `Probe List ${tag}${stamp} Co., Ltd.`, isPartner: true, capabilities: ["MOTOR"], currency: "THB" } as never }); const l = await prisma.supplierLogin.create({ data: { supplierId: s.id, name: `Khun ${tag}`, login: `${s.code}-1`, passwordHash: "x" } }); return { s, me: { id: l.id, login: l.login, name: l.name, supplierId: s.id } }; };
  const { s: partner, me } = await mk("L"), { s: other, me: him } = await mk("O");
  const before = await prisma.repairRoutingRule.findMany();
  await setRoutingRule({ actorCode: md.code, assetType: "MOTOR", mode: "PARTNER", supplierId: partner.id });
  try {
    console.log("验收 16：导入 CSV → 供应商档案下有价目表，版本 1，生效日期为导入日；只有 MD 和采购能导入");
    assert((await fails(() => importPriceList({ actorCode: sales.code, supplierId: partner.id, csv: csv(4000) }))) === "NO_PERMISSION", "销售不能导入价目表");
    assert((await fails(() => importPriceList({ actorCode: md.code, supplierId: partner.id, csv: HEAD + "\nX,rewind,重绕线圈,power_kw,,,4P,,台,abc," }))) === "PRICE_CSV_ROWS" && (await prisma.supplierPriceList.count({ where: { supplierId: partner.id } })) === 0, "有读不出的行：整份不导入，指出是哪一行");
    const v1 = await importPriceList({ actorCode: md.code, supplierId: partner.id, csv: csv(4000) });
    const l1 = (await currentPriceList(partner.id))!;
    assert(v1.version === 1 && v1.rows === 13 && l1.items.length === 13 && l1.validFrom.toDateString() === new Date().toDateString(), "13 行全部导入，版本 1，今天生效");
    await importPriceList({ actorCode: md.code, supplierId: other.id, csv: csv(7777) });
    assert(oddRows([...l1.items, { ...l1.items[6] }]).length === 2 && oddRows(l1.items).length === 0, "同一规格出现两次 → 标「待核对」；正常的表不标");

    const c = await createCustomerAtIntake({ actorCode: eng.code, name: `Probe PriceList ${stamp} Customer Co., Ltd.` });
    await prisma.customer.update({ where: { id: c.id }, data: { salesId: sales.id } });
    const open = async (n: number, tag: string) => {
      const ms = []; for (let i = 0; i < n; i++) ms.push(await onboardAsset({ createdByEmployeeCode: eng.code, type: "MOTOR", serialNumber: `PL${stamp}-${tag}${i}`, customerId: c.id }));
      const ev = await receiveEquipment({ actorCode: eng.code, items: ms.map((m, i) => ({ assetCode: m.code, fault: "burnt", attachments: shot(`${tag}${i}`) })) });
      const r = (await routeIntake({ erNo: ev.sourceDocNo!, actorCode: eng.code })).routed[0];
      return { no: r.orderNo, pr: r.prth!, ms };
    };
    const so = (no: string) => prisma.serviceOrder.findUniqueOrThrow({ where: { no }, include: { lines: { orderBy: { lineNo: "asc" } } } });
    const spec = { powerKw: 7.5, rpm: 1450, frame: "Y2-132M", bearingDe: "ZZ6308", bearingNde: "6308 ZZ" };

    console.log("验收 17–18：7.5 kW、1450 转、Y2-132 → 4P、Y2、132；勾重绕 + 前后轴承 + 风叶，价格取价目表；960 转取 6P 的重绕价");
    const a = await open(1, "a");
    const qa = await submitPartnerQuote(me, a.pr, { lines: [], leadTimeDays: 7, warrantyDays: 90, items: [{ lineNo: 1, spec, ticks: [{ choice: "rewind" }, { choice: "bearing_de" }, { choice: "bearing_nde" }, { choice: "fan" }] }] });
    assert(Number(qa.subtotal) === 4000 + 310 + 310 + 330 && !qa.manualPending && !!qa.drafted, "合计 = 重绕 4000 + 轴承 310 × 2 + 风叶 330 = 4950；没有手填项，直接写出给客户的报价草稿");
    assert(priceOf(l1.items, { ...spec, rpm: 960 }, "rewind").price === 5100 && priceOf(l1.items, { ...spec, rpm: 2900 }, "rewind").price === 4000, "同一台 960 转 → 6P，重绕取 5100；2900 转（2P）用 4P 列");
    let oa = await so(a.no);
    assert(oa.quoteSource === "PRTH" && oa.lines.length === 1 && Number(oa.lines[0].unitCost) === 4950 && /Rewind/i.test(oa.lines[0].description) && /bearing/i.test(oa.lines[0].description) && /fan/i.test(oa.lines[0].description), "客户报价行写的是维修内容（重绕、换轴承、换风叶），成本 4950");

    console.log("验收 19–20：价目表没有的规格、特殊电机 → 不套价，必须手填");
    assert(priceOf(l1.items, { powerKw: 250, rpm: 1480 }, "rewind").why === "NOT_LISTED" && priceOf(l1.items, { powerKw: 6, rpm: 1450 }, "rewind").why === "NOT_LISTED", "250 kW、6 kW（两档之间）：价目表无此规格，不就近套价");
    assert(priceOf(l1.items, { ...spec, special: true }, "rewind").why === "SPECIAL" && priceOf(l1.items, { ...spec, rpm: 730 }, "rewind").why === "SPECIAL", "直流 / 高压等特殊电机、6 极以上：重绕不套价，另报");
    assert(priceOf(l1.items, { frame: "YE3-132M" }, "fan").why === "NOT_LISTED" && priceOf(l1.items, { frame: "Y2-200L" }, "fan").why === "NOT_LISTED" && priceOf(l1.items, { bearingDe: "6308-2RS" }, "bearing_de").why === "NOT_LISTED", "YE3 系列、200 机座、2RS 轴承：价目表无此规格");
    const b = await open(1, "b");
    assert((await fails(() => submitPartnerQuote(me, b.pr, { lines: [], leadTimeDays: 7, items: [{ lineNo: 1, spec: { powerKw: 250, rpm: 1480 }, ticks: [{ choice: "rewind" }] }] }))) === "ITEM_NEEDS_PRICE", "250 kW 勾重绕不填价：提交不了，要求手填");
    assert((await fails(() => submitPartnerQuote(me, b.pr, { lines: [], leadTimeDays: 7, items: [{ lineNo: 1, spec, ticks: [] }] }))) === "PARTNER_ITEMS_NONE" && (await fails(() => submitPartnerQuote(me, b.pr, { lines: [], leadTimeDays: 7, items: [{ lineNo: 1, spec, ticks: [{ choice: "fan" }], others: [{ price: 500 }] }] }))) === "OTHER_NEEDS_WORDS", "一项都没勾、「其他」只有价格没有说明：提交不了");

    console.log("验收 21：改勾选后合计更新；手填项没有我方确认前，不写进给客户的报价");
    const q1 = await submitPartnerQuote(me, b.pr, { lines: [], leadTimeDays: 10, items: [{ lineNo: 1, spec: { powerKw: 250, rpm: 1480, frame: "Y2-132" }, ticks: [{ choice: "rewind", typed: 120000 }, { choice: "fan" }], others: [{ label: "动平衡", price: 1500 }] }] });
    let ob = await so(b.no);
    assert(Number(q1.subtotal) === 121830 && q1.manualPending && q1.drafted === null && ob.lines.length === 0, "有两项手填（重绕 120000、动平衡 1500）+ 风叶 330 = 121830：报价收下，但客户报价还没有生成");
    assert((await noticesFor(md, new Date(), { all: true })).some((n) => n.kind === "partnerItems" && n.ref === b.pr) && (await partnerInquiry(me, b.pr))!.quote?.manualPending === true, "MD / 采购的铃铛里有一条「有手填项，等确认」；合作伙伴在门户里看到「等 DCiT 确认」");
    const q2 = await submitPartnerQuote(me, b.pr, { lines: [], leadTimeDays: 10, items: [{ lineNo: 1, spec: { powerKw: 250, rpm: 1480, frame: "Y2-132" }, ticks: [{ choice: "rewind", typed: 110000 }, { choice: "fan" }, { choice: "end_cover_de" }] }] });
    assert(Number(q2.subtotal) === 110000 + 330 + 610 && (await prisma.supplierQuote.count({ where: { inquiry: { no: b.pr } } })) === 1, "合作伙伴改了勾选（去掉动平衡、加前端盖、重绕改 110000）：合计更新为 110940，旧的一份被替换");
    assert((await fails(() => confirmPartnerItems({ inquiryNo: b.pr, actorCode: sales.code }))) === "NO_PERMISSION", "销售不能确认手填项");
    assert((await partnerInquiry(me, b.pr))!.state === "QUOTED", "确认之前：门户里是「已报价，等 DCiT 确认」");
    await confirmPartnerItems({ inquiryNo: b.pr, actorCode: md.code });
    // 朱总 2026-12-29: 我方确认了，对方那边要跟着变
    assert((await partnerInquiry(me, b.pr))!.state === "CONFIRMED" && (await partnerInquiry(me, b.pr))!.quote?.confirmed === true, "MD 确认手填项后：合作伙伴门户立刻变成「DCiT 已确认报价」");
    ob = await so(b.no);
    assert(ob.lines.length === 1 && Number(ob.lines[0].unitCost) === 110940 && ob.quoteSource === "PRTH" && !(await noticesFor(md, new Date(), { all: true })).some((n) => n.kind === "partnerItems" && n.ref === b.pr), "MD 确认后：客户报价草稿生成，成本 110940；铃铛里那条消失");

    console.log("验收 22：一张询价单两台电机，选 4 轮车运费 1000 → 每台成本各摊 500");
    const d = await open(2, "d");
    const qd = await submitPartnerQuote(me, d.pr, { lines: [], leadTimeDays: 7, freight: "运费 4 轮车", items: [{ lineNo: 1, spec, ticks: [{ choice: "bearing_de" }] }, { lineNo: 2, spec, ticks: [{ choice: "fan" }] }] });
    const od = await so(d.no);
    assert(Number(qd.subtotal) === 310 + 330 + 1000 && od.lines.map((l) => Number(l.unitCost)).join() === "810,830", "两台成本 810（轴承 310 + 运费 500）和 830（风叶 330 + 运费 500）");
    const d3 = await open(3, "e");
    const q3 = await submitPartnerQuote(me, d3.pr, { lines: [], leadTimeDays: 7, freight: "运费 4 轮车", items: [{ lineNo: 1, spec, ticks: [{ choice: "fan" }] }, { lineNo: 2, cannot: true }, { lineNo: 3, spec, ticks: [{ choice: "fan" }] }] });
    assert(Number(q3.subtotal) === 330 * 2 + 1000 && (await fails(() => submitPartnerQuote(me, d3.pr, { lines: [], leadTimeDays: 7, freight: "没有的车", items: [{ lineNo: 1, spec, ticks: [{ choice: "fan" }] }, { lineNo: 2, cannot: true }, { lineNo: 3, cannot: true }] }))) === "PARTNER_FREIGHT_UNKNOWN", "三台里一台无法维修：运费只摊给修的两台；运费只能选价目表里的");

    console.log("验收 23：价目表改价（新版本）后，已报的金额不变，新的询价用新价");
    const v2 = await importPriceList({ actorCode: md.code, supplierId: partner.id, csv: csv(4400), note: "probe price change" });
    const vs = await priceListVersions(partner.id);
    assert(v2.version === 2 && vs.length === 2 && vs[0].validTo === null && vs[1].validTo !== null && vs[1]._count.items === 13, "第 2 版生效，第 1 版保留（13 行都在，标了截止日）");
    oa = await so(a.no);
    const kept = await prisma.supplierQuote.findFirstOrThrow({ where: { inquiry: { no: a.pr } } });
    assert(Number(kept.subtotal) === 4950 && Number(oa.lines[0].unitCost) === 4950 && (kept.lines as { listVersion?: number }[])[0].listVersion === 1, "改价前报的那张：金额还是 4950，记着是按第 1 版算的");
    const f = await open(1, "f");
    const qf = await submitPartnerQuote(me, f.pr, { lines: [], leadTimeDays: 7, items: [{ lineNo: 1, spec, ticks: [{ choice: "rewind" }] }] });
    assert(Number(qf.subtotal) === 4400 && (qf.lines as { listVersion?: number }[])[0].listVersion === 2, "改价后的新询价：重绕按新价 4400");

    console.log("验收 24：门户里看不到客户和别家的价目表；给客户的报价上看不到供应商和单价明细");
    const seen = JSON.stringify(await partnerInquiry(me, a.pr)), mine = JSON.stringify(await currentPriceList(partner.id)), his = JSON.stringify(await currentPriceList(him.supplierId));
    assert(![c.name, a.no].some((x) => seen.includes(x)) && !mine.includes("7777") && his.includes("7777") && (await partnerInquiry(him, a.pr)) === null, "合作伙伴看到的询价里没有客户名和我方单号；它的价目表里没有别家的价；别家打不开它的询价");
    const lines = JSON.stringify((await so(d.no)).lines.map((l) => [l.description, l.descriptionLocal]));
    assert(![partner.name, partner.code, "310", "330", "500", "运费", "freight", "Freight"].some((x) => lines.includes(x)), "给客户的报价行：没有供应商名称、价目表单价和运费字样");
    console.log("PRICE-LIST PROBE OK");
  } finally {
    await prisma.repairRoutingRule.deleteMany();
    for (const r of before) await prisma.repairRoutingRule.create({ data: r });
  }
}
main().catch((e) => { console.error(e); process.exit(1); }).finally(() => prisma.$disconnect());
