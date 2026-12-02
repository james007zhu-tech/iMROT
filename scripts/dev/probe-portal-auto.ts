/**
 * 门户进来的东西系统自己往下办 (朱总 2026-12-02 13:55): an item list goes to a trade order, part numbers and an inquiry by
 * itself, and to a drafted quote once the supplier is chosen — Sales sends it; a repair list goes as far as the machines
 * matched to their files — the ERTH waits for a colleague. The model is played by a recorded-answer server started here
 * (the readings are the real model's answers on the invented test papers, with this run's stamp on the numbers).
 *   BUSINESS_CLOSURE=on PROBE_DAYS_AHEAD=<n> npx tsx scripts/dev/probe-portal-auto.ts
 */
import http from "node:http";
import fs from "node:fs";
import path from "node:path";
import { prisma } from "../../src/lib/db";
import { allocateNumber } from "../../src/lib/numbering-db";
import { onboardAsset } from "../../src/server/alm";
import { createPart } from "../../src/server/scm";
import { addSupplierQuote, selectSupplierQuote } from "../../src/server/purchasing";
import { linkMachine, myRequest, receiveRequest, sendFiles, type ReqMachine } from "../../src/server/portal-desk";
import { noticesFor } from "../../src/server/notify";

const assert = (c: unknown, m: string) => { if (!c) throw new Error(`PORTAL-AUTO FAIL: ${m}`); console.log("  ok  " + m); };
const refused = async (run: () => Promise<unknown>) => { try { await run(); return ""; } catch (e) { return (e as Error).message.split(":")[0]; } };
const stamp = Date.now().toString().slice(-7);
const FX = path.join(__dirname, "fixtures", "intake");
const file = (name: string) => ({ name, url: `/api/uploads/probe-${stamp}-${name}`, mediaType: "image/png", bytes: fs.readFileSync(path.join(FX, name)) });
const ITEMS = [["LC1D32M7", "交流接触器", 20, "个", "30104-00218", "Schneider"], ["LRD32", "热继电器", 20, "个", "30104-00231", "Schneider"], ["E2E-X5ME1", "接近开关", 50, "个", "30211-00077", "OMRON"], ["6312-2Z/C3", "深沟球轴承", 16, "套", "40102-00340", "SKF"], ["M12×40", "内六角螺栓 8.8级", 200, "个", "40311-00092", undefined]] as const;
const doc = (kind: string, extra: object) => ({ otherRequest: false, documents: [{ files: [0], kind, confidence: 0.95, summary: "", refs: [], lines: [], lowConfidence: [], ...extra }] });
let serialOfC = "";
const answer = (names: string[]) => names.includes("items-erp.png") ? doc("ITEM_LIST", { lines: ITEMS.map(([p, d, q, u, c, b]) => ({ partNo: `${p}-${stamp}`, description: d, qty: q, unit: u, customerCode: `${c}-${stamp}`, brand: b })), lowConfidence: ["lines.3.partNo"] })
  : names.includes("repair-erp.png") ? doc("REPAIR_LIST", { machines: [{ customerAssetNo: `DH-VFD-0412-${stamp}`, equipmentType: "VFD", model: "FR-A840-00170-2-60", location: "压延2线", fault: "报 E.OC1,无法启动" }, { customerAssetNo: `DH-VFD-0377-${stamp}`, equipmentType: "VFD", model: "ACS880-01-145A-3", location: "密炼1线", fault: "风扇报警" }, { customerAssetNo: `DH-MOT-1108-${stamp}`, equipmentType: "MOTOR", model: "Y2-280M-4 90kW", serialNumber: serialOfC, location: "压延2线", fault: "轴承异响" }, { customerAssetNo: `DH-MOT-1190-${stamp}`, equipmentType: "MOTOR", model: "1LE0001-2CB23-3AA4 45kW", location: "成型4线", fault: "绕组烧毁" }] })
  : doc("OTHER", {});

async function main() {
  const server = http.createServer((req, res) => { let b = ""; req.on("data", (c) => (b += c)); req.on("end", () => { const j = JSON.parse(b || "{}"); const names = (j.messages ?? []).flatMap((m: { content: { type: string; text?: string }[] }) => m.content).filter((c: { type: string }) => c.type === "text").map((c: { text: string }) => /^File \d+: (.+)$/.exec(c.text)?.[1]).filter(Boolean); res.writeHead(200, { "content-type": "application/json" }); res.end(JSON.stringify({ content: [{ type: "tool_use", id: "t1", name: "report_documents", input: answer(names) }], stop_reason: "tool_use", usage: { input_tokens: 1, output_tokens: 1 } })); }); });
  await new Promise<void>((ok) => server.listen(4011, "127.0.0.1", ok));
  process.env.ANTHROPIC_API_KEY = "stub"; process.env.ANTHROPIC_BASE_URL = "http://127.0.0.1:4011";
  try {
    const md = await prisma.employee.findFirstOrThrow({ where: { role: "MD", active: true }, orderBy: { code: "asc" } });
    const buyer = await prisma.employee.findFirstOrThrow({ where: { role: "PURCHASING", active: true, extraRoles: { isEmpty: true } } });
    const sales = await prisma.employee.findFirstOrThrow({ where: { role: "SALES", active: true, extraRoles: { isEmpty: true } } });
    const cust = await prisma.$transaction(async (tx) => tx.customer.create({ data: { code: await allocateNumber(tx, { prefix: "C", createdByEmployeeCode: md.code, entityId: md.entityId }), entityId: md.entityId, name: `Probe Auto ${stamp} Co., Ltd.`, branchCode: "00000", paymentTermDays: 30, salesId: sales.id } }));
    const k = await prisma.contact.create({ data: { customerId: cust.id, name: "阿彬", portalLogin: `PA${stamp}` } });
    const me = { id: k.id, customerId: cust.id, customerIds: [cust.id] };
    const known = await createPart({ vendorPartNo: `E2E-X5ME1-${stamp}`, name: "接近开关（已有料号）" });

    console.log("物料询价：读清单 → 料号 → 国内贸易单 → 询价单");
    const partsBefore = await prisma.part.count();
    const id = await sendFiles(me, { files: [file("items-erp.png")], topic: "RFQ", refNo: `PR-2612-${stamp}`, note: "12 月 15 日前要" });
    const r = (await myRequest(me, id))!;
    const lines = r.lines as unknown as { lineNo: number; sku?: string; madeSku?: boolean; doubt?: boolean; customerCode?: string }[];
    const order = await prisma.serviceOrder.findUniqueOrThrow({ where: { no: r.orderNo! }, include: { lines: true } });
    assert(r.status === "IN_HAND" && r.kind === "FILES" && order.mode === "DOMESTIC_TRADE" && order.status === "RECEIVED" && order.customerId === cust.id && order.customerRef === `PR-2612-${stamp}` && order.salesId === sales.id, "客户一提交，系统自己建了国内贸易单：客户的单号在上面，归这家客户的销售");
    assert(lines.length === 5 && lines.every((l) => l.sku) && lines.filter((l) => l.madeSku).length === 4 && lines[2].sku === known.sku && (await prisma.part.count()) === partsBefore + 4, "五行都有料号：四个是系统新建的，一个用了已有的料号");
    assert(lines[3].doubt && lines.filter((l) => l.doubt).length === 1, "没读准的型号标了出来（第 4 行）");
    assert((order.requestLines as { sku?: string }[]).every((l) => l.sku) && (await prisma.customerPart.count({ where: { customerId: cust.id } })) === 5, "客户的物料编码和我们的料号对上了，记了下来");
    const inq = await prisma.purchaseInquiry.findUniqueOrThrow({ where: { no: r.inquiryNo! } });
    assert(inq.kind === "PARTS" && inq.status === "OPEN" && (inq.lines as unknown[]).length === 5 && !JSON.stringify(inq.lines).includes("Probe Auto"), "缺货的五行自动出了询价单，上面没有客户名");
    assert(order.lines.length === 0 && !order.quoteSentAt, "这时还没有给客户的报价：等供应商回价");
    const bell = async (e: typeof md) => (await noticesFor(e)).map((n) => `${n.kind}|${n.ref}|${n.days}`);
    assert((await bell(sales)).some((x) => x.startsWith("portalAuto|") && x.includes(order.no) && x.endsWith("|0")) && (await bell(md)).some((x) => x.includes(order.no)), "铃铛：销售和朱总看到「物料询价已自动建单」，当天的不算逾期");

    console.log("同一张清单再来一次：不再建料号");
    const id2 = await sendFiles(me, { files: [file("items-erp.png")], topic: "RFQ" });
    assert((await prisma.part.count()) === partsBefore + 4 && (await myRequest(me, id2))!.orderNo !== order.no, "料号没有多出来，单是新的一张");

    console.log("供应商回价、采购选定 → 报价草稿 → 提醒销售");
    const sup = await prisma.supplier.create({ data: { name: `Probe Auto Supply ${stamp} Co., Ltd.`, countryCode: "TH" } });
    const prices = [310, 420, 180, 1250, 6];
    const q = await addSupplierQuote({ inquiryNo: inq.no, actorCode: buyer.code, supplierId: sup.id, currency: "THB", leadTimeDays: 7, lines: (inq.lines as { lineNo: number; qty: number }[]).map((l, i) => ({ lineNo: l.lineNo, qty: l.qty, unitPrice: prices[i] })) });
    assert(!(await bell(sales)).some((x) => x.startsWith("quoteReady|") && x.includes(order.no)), "选定之前不提醒「报价已准备好」");
    await selectSupplierQuote({ inquiryNo: inq.no, quoteId: q.id, actorCode: buyer.code });
    const after = await prisma.serviceOrder.findUniqueOrThrow({ where: { no: order.no }, include: { lines: { orderBy: { lineNo: "asc" } } } });
    assert(after.lines.length === 5 && after.lines.every((l, i) => Number(l.unitCost) === prices[i]) && Number(after.lines[0].unitPrice) === Math.ceil((310 / 0.8) * 1.1) && after.lines.every((l) => Number(l.unitPrice) > Number(l.unitCost)), "采购选定供应商报价后，给客户的报价草稿自动备好：成本是选定的价，售价不低于贸易底线");
    assert(after.status === "RECEIVED" && !after.quoteSentAt, "草稿没有发给客户：单子还在原来的状态");
    assert((await bell(sales)).some((x) => x.startsWith("quoteReady|") && x.includes(order.no)), "铃铛提醒销售：报价已准备好，确认后发给客户");

    console.log("不是清单的文件：留在门户申请里，由人处理");
    const id3 = await sendFiles(me, { files: [file("slip.png")], topic: "RFQ" });
    const r3 = (await myRequest(me, id3))!;
    assert(r3.status === "NEW" && !r3.orderNo && (await bell(sales)).some((x) => x.startsWith("portal_RFQ|") && x.endsWith("|0")), "读不成清单就不建单；铃铛里是「客户门户 · 物料询价」，当天的标今天");

    console.log("待修设备清单：读清单 → 对档案 → 报修申请；接收单等人确认");
    const a = await onboardAsset({ createdByEmployeeCode: md.code, type: "VFD", serialNumber: `PA${stamp}-A`, customerId: cust.id, customerAssetNo: `DH-VFD-0412-${stamp}` });
    const c = await onboardAsset({ createdByEmployeeCode: md.code, type: "MOTOR", serialNumber: `PA${stamp}-C`, customerId: cust.id });
    serialOfC = c.serialNumber!;
    const ers = () => prisma.assetEvent.count({ where: { assetId: { in: [a.id, c.id] }, type: "RECEIVED_WORKSHOP" } });
    const id4 = await sendFiles(me, { files: [file("repair-erp.png")], topic: "REPAIR_LIST", refNo: `WX-2612-${stamp}`, pickup: { place: "一厂设备科仓库", wish: "12-03 上午" } });
    const r4 = (await myRequest(me, id4))!;
    const ms = r4.machines as unknown as ReqMachine[];
    assert(r4.kind === "REPAIR" && r4.status === "NEW" && r4.topic === "REPAIR_LIST" && ms.length === 4 && ms[0].assetCode === a.code && ms[2].assetCode === c.code && ms[1].state === "noSerial" && ms[3].state === "noSerial", "清单读成 4 台：按客户设备编号对上一台、按序列号对上一台，另两台没有档案，取件时建档");
    assert(ms[0].fault === "报 E.OC1,无法启动" && ms[2].customerNo === `DH-MOT-1108-${stamp}` && (await prisma.asset.findUniqueOrThrow({ where: { id: c.id } })).customerAssetNo === `DH-MOT-1108-${stamp}` && (r4.pickup as { place?: string }).place === "一厂设备科仓库", "每台带着客户的编号、位置、故障；按序列号对上的那台记下了客户的编号；取件地点在申请上");
    assert((await ers()) === 0 && !r4.erNo, "系统没有自己出接收单");
    assert((await bell(sales)).some((x) => x.startsWith("portalRepair|") && x.includes(`WX-2612-${stamp}`)), "铃铛：客户门户 · 报修，等安排取件");
    assert((await refused(() => receiveRequest({ id: id4, actorCode: sales.code }))) === "REQUEST_UNFILED_MACHINES", "还有设备没建档，出不了接收单");
    const b = await onboardAsset({ createdByEmployeeCode: md.code, type: "VFD", serialNumber: `PA${stamp}-B`, customerId: cust.id });
    const d = await onboardAsset({ createdByEmployeeCode: md.code, type: "MOTOR", noSerial: true, customerId: cust.id });
    await linkMachine({ id: id4, actorCode: sales.code, line: 2, assetCode: b.code }); await linkMachine({ id: id4, actorCode: sales.code, line: 4, assetCode: d.code });
    const erNo = await receiveRequest({ id: id4, actorCode: sales.code, sender: "阿彬" });
    const ev = await prisma.assetEvent.findFirstOrThrow({ where: { assetId: a.id, type: "RECEIVED_WORKSHOP", sourceDocNo: erNo } });
    assert(/^(TEST-)?ER/.test(erNo) && (await ers()) === 2 && (ev.payload as { fault?: string }).fault === "报 E.OC1,无法启动", "同事确认设备到手后才出接收单；每台的故障是清单上那一台的");
    console.log(`PORTAL-AUTO PASSED — ${order.no} · ${inq.no} · ${erNo}`);
  } finally { server.close(); }
}
main().catch((e) => { console.error(e); process.exitCode = 1; }).finally(() => prisma.$disconnect());
