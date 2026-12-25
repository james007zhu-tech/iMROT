/**
 * 贸易单替换现场设备 (开发说明 §14, 验收 37–39): a trade order says whether it replaces a machine on site; 是 → every goods
 * line names the machine it replaces before the customer's PO; the DNTH retires the old machine and opens the new one,
 * linked both ways; 否 runs as trade orders always did.
 *   set -a && . ./.env && set +a && BUSINESS_CLOSURE=on npx tsx scripts/dev/probe-replacement.ts
 */
import { prisma } from "../../src/lib/db";
import { onboardAsset } from "../../src/server/alm";
import { createServiceOrder, confirmCustomerPo, poLinesFromQuote } from "../../src/server/slm";
import { setQuoteLines } from "./_probe";
import { recordStockDoc } from "../../src/server/scm";
import { allocateNumber } from "../../src/lib/numbering-db";
import { issueDelivery, deliveryPlan } from "../../src/server/delivery";
import { attachReplaced, createAndAttach, detachReplaced, replacementGaps, replacementLinks, setReplaces } from "../../src/server/replacement";

const assert = (ok: unknown, what: string) => { if (!ok) throw new Error(`REPLACEMENT FAIL: ${what}`); console.log(`  ok  ${what}`); };
const fails = async (f: () => Promise<unknown>) => f().then(() => "ran", (e) => (e as Error).message.split(":")[0]);
const stamp = String(Date.now()).slice(-6);

async function main() {
  const md = await prisma.employee.findFirstOrThrow({ where: { role: "MD", active: true } });
  const eng = await prisma.employee.findFirstOrThrow({ where: { role: "ENGINEER", active: true, kind: "CARBON" } });
  const entity = await prisma.legalEntity.findUniqueOrThrow({ where: { countryCode: "TH" } });
  const mkCustomer = (name: string) => prisma.$transaction(async (tx) => tx.customer.create({ data: { code: await allocateNumber(tx, { prefix: "C", createdByEmployeeCode: md.code, entityId: entity.id }), entityId: entity.id, name, taxId: `0105${Math.floor(Math.random() * 1e9).toString().padStart(9, "0")}`, branchCode: "00000", paymentTermDays: 30 } }));
  const c = await mkCustomer(`Probe Replace ${stamp} Co., Ltd.`), other = await mkCustomer(`Probe Other ${stamp} Co., Ltd.`);
  const plant = await prisma.plant.create({ data: { customerId: c.id, code: "P1", name: "Mixing" } as never });
  const drive = await prisma.part.create({ data: { binLocation: "T-01", sku: `RP-VFD-${stamp}`, vendorPartNo: `VFD-${stamp}`, name: `Probe inverter ${stamp}`, lastCost: 10000 } });
  const fuse = await prisma.part.create({ data: { binLocation: "T-01", sku: `RP-FUSE-${stamp}`, vendorPartNo: `FUSE-${stamp}`, name: `Probe fuse ${stamp}`, lastCost: 100 } });
  await recordStockDoc({ actorCode: md.code, direction: "IN", lines: [{ partSku: drive.sku, qty: 5, unitCost: 10000 }, { partSku: fuse.sku, qty: 10, unitCost: 100 }] });
  const quote = (no: string, lines: { sku: string; description: string; qty: number; cost: number }[]) => setQuoteLines({ serviceOrderNo: no, actorCode: md.code, lines: lines.map((l) => ({ partSku: l.sku, description: l.description, qty: l.qty, unit: "pcs", unitPrice: l.cost * 1.5, unitCost: l.cost })) });
  const toQuotePending = async (_no: string) => undefined;

  console.log("验收 37：贸易单必须回答「是否替换客户现场设备」；选「是」但有一行没挂被换设备 → 不能确认客户 PO，并指出哪一行");
  const o = await createServiceOrder({ createdByEmployeeCode: md.code, customerId: c.id, mode: "DOMESTIC_TRADE", requestLines: [{ sku: drive.sku, description: "Inverter 15 kW", qty: 1, unit: "pcs" }, { sku: drive.sku, description: "Inverter 15 kW (line 2)", qty: 2, unit: "pcs" }] });
  assert((await prisma.serviceOrder.findUniqueOrThrow({ where: { id: o.id } })).replacesEquipment === null, "系统开的单（没有回答）：这一项是空的，留在业务单页上问");
  await quote(o.no, [{ sku: drive.sku, description: "Inverter 15 kW", qty: 1, cost: 10000 }, { sku: drive.sku, description: "Inverter 15 kW (line 2)", qty: 2, cost: 10000 }]);
  await toQuotePending(o.no);
  const st = (await prisma.serviceOrder.findUniqueOrThrow({ where: { id: o.id } })).status;
  assert(st === "QUOTE_PENDING", `报价已发出，等客户 PO（${st}）`);
  const po = async () => confirmCustomerPo({ no: o.no, actorCode: md.code, customerRef: `PO-${stamp}`, poLines: await poLinesFromQuote(o.no) });
  assert((await fails(po)) === "REPLACE_UNANSWERED", "没回答：不能确认客户 PO");
  assert((await fails(() => setReplaces({ no: o.no, actorCode: eng.code, replaces: true }))) === "NO_PERMISSION", "工程师不能回答（销售和 MD 回答）");
  await setReplaces({ no: o.no, actorCode: md.code, replaces: true });
  const e1 = await po().then(() => "ran", (e) => (e as Error).message);
  assert(e1 === "REPLACE_MISSING:1、2" && (await replacementGaps(o.id)).join() === "1,2", "选了「是」、一台都没挂：不能确认，提示第 1、2 行缺");
  const old1 = await onboardAsset({ createdByEmployeeCode: md.code, type: "VFD", serialNumber: `OLD${stamp}-1`, customerId: c.id, plantId: plant.id, location: "Mixer 3", initialStatus: "IN_SERVICE" });
  const stranger = await onboardAsset({ createdByEmployeeCode: md.code, type: "VFD", serialNumber: `OTH${stamp}-1`, customerId: other.id });
  assert((await fails(() => attachReplaced({ no: o.no, actorCode: md.code, lineNo: 1, assetCode: stranger.code }))) === "ASSET_NOT_OF_CUSTOMER" && (await fails(() => attachReplaced({ no: o.no, actorCode: md.code, lineNo: 9, assetCode: old1.code }))) === "REPLACE_LINE_UNKNOWN", "别家客户的设备、不存在的行：挂不上");
  await attachReplaced({ no: o.no, actorCode: md.code, lineNo: 1, assetCode: old1.code });
  assert((await fails(() => attachReplaced({ no: o.no, actorCode: md.code, lineNo: 2, assetCode: old1.code }))) === "REPLACE_ALREADY_NAMED" && (await po().then(() => "ran", (e) => (e as Error).message)) === "REPLACE_MISSING:2", "同一台不能挂两次；第 1 行挂好后，只提示第 2 行缺");
  const made = await createAndAttach({ no: o.no, actorCode: md.code, lineNo: 2, type: "VFD", serialNumber: `OLD${stamp}-2`, plantId: plant.id, location: "Mixer 4", modelText: "FR-CS84-295-60" });
  const old2 = await prisma.asset.findUniqueOrThrow({ where: { id: made.oldAssetId } });
  assert(old2.customerId === c.id && old2.status === "IN_SERVICE" && old2.plantId === plant.id && (old2.configuration as { modelText?: string }).modelText === "FR-CS84-295-60", "找不到的被换设备当场新建档案（客户、工厂、型号、序列号），并挂上");
  const again = await createAndAttach({ no: o.no, actorCode: md.code, lineNo: 2, type: "VFD", noSerial: true, location: "Mixer 5" });
  assert((await fails(() => createAndAttach({ no: o.no, actorCode: md.code, lineNo: 2, type: "VFD", noSerial: true }))) === "REPLACE_LINE_FULL" && (await prisma.asset.count({ where: { customerId: c.id } })) === 3, "第 2 行卖 2 台，最多挂 2 台被换设备；铭牌看不清的也能建");
  await po();
  assert((await prisma.serviceOrder.findUniqueOrThrow({ where: { id: o.id } })).status !== "QUOTE_PENDING", "挂齐之后，客户 PO 可以确认");
  void again; void detachReplaced;

  console.log("验收 38：开送货单 → 旧设备「已被替换」并记下单号，新设备自动建档、在役、互相关联；在用台数不变");
  const inUse = () => prisma.asset.count({ where: { customerId: c.id, status: "IN_SERVICE", type: "VFD" } });
  const before = await inUse();
  await recordStockDoc({ actorCode: md.code, direction: "OUT", serviceOrderNo: o.no, lines: [{ partSku: drive.sku, qty: 3 }] });
  const plan = await deliveryPlan(o.no);
  const rows = await prisma.equipmentReplacement.findMany({ where: { serviceOrderId: o.id }, orderBy: [{ lineNo: "asc" }, { createdAt: "asc" }] });
  const serials = { [rows[0].id]: `NEW${stamp}-1` };
  assert((await fails(() => issueDelivery({ serviceOrderNo: o.no, actorCode: md.code, deliverOn: new Date(), delivered: Object.fromEntries(plan.lines.map((l) => [l.key, l.expected])), newSerials: { [rows[0].id]: old1.serialNumber } }))) === "ASSET_SERIAL_EXISTS", "新设备的序列号已经在档案里：送货单开不出来");
  const dn = await issueDelivery({ serviceOrderNo: o.no, actorCode: md.code, deliverOn: new Date(), delivered: Object.fromEntries(plan.lines.map((l) => [l.key, l.expected])), newSerials: serials });
  const after = await prisma.equipmentReplacement.findMany({ where: { serviceOrderId: o.id }, orderBy: [{ lineNo: "asc" }, { createdAt: "asc" }], include: { oldAsset: true, newAsset: true } });
  assert(after.length === 3 && after.every((r) => r.replacedAt && r.deliveryNo === dn.no && r.oldAsset.status === "RETIRED" && r.newAsset?.status === "IN_SERVICE"), "三台旧设备都改为「已被替换」（退役），各有一台新设备在役");
  const n1 = after[0].newAsset!;
  assert(n1.serialNumber === `NEW${stamp}-1` && n1.customerId === c.id && n1.plantId === plant.id && n1.location === "Mixer 3" && n1.origin === "NEW_INSTALL" && (n1.configuration as { modelText?: string }).modelText === "Inverter 15 kW", "新设备：序列号是送货时填的，同一客户、工厂和位置，型号取报价行");
  assert(after[1].newAsset!.serialSource === "INTERNAL", "送货时没填序列号的：先给内部编号，以后按铭牌改正");
  const ev = await prisma.assetEvent.findFirst({ where: { assetId: old1.id, type: "RETIRED" } });
  const rel = await prisma.assetRelation.findFirst({ where: { fromAssetId: n1.id, toAssetId: old1.id, relation: "REPLACES" } });
  const links = [await replacementLinks(old1.id), await replacementLinks(n1.id)];
  assert(!!ev && ev.summary.includes(o.no) && ev.summary.includes(n1.code) && !!rel && links[0].replacedBy?.newAsset?.code === n1.code && links[1].replaces?.oldAsset.code === old1.code, "旧设备时间线记下替换它的业务单号和新设备号；两台互相关联");
  assert((await inUse()) === before, `客户「在用变频器」台数不变（${before} → ${await inUse()}，换一台算一台）`);
  const { applyReplacements } = await import("../../src/server/replacement");
  assert((await applyReplacements({ orderId: o.id, deliveryNo: "X", actorCode: md.code, deliverOn: new Date() })).length === 0 && (await prisma.asset.count({ where: { customerId: c.id } })) === 6, "同一台不会被替换第二次");
  assert((await fails(() => setReplaces({ no: o.no, actorCode: md.code, replaces: false }))) === "REPLACE_ALREADY_DONE" && (await fails(() => attachReplaced({ no: o.no, actorCode: md.code, lineNo: 1, assetCode: old1.code }))) === "REPLACE_ALREADY_RETIRED", "替换完成后不能改回「否」；已被替换的设备不能再挂");

  console.log("验收 39：选「否」的纯备件单照常走，不要求挂设备");
  const p = await createServiceOrder({ createdByEmployeeCode: md.code, customerId: c.id, mode: "DOMESTIC_TRADE", replacesEquipment: false, requestLines: [{ sku: fuse.sku, description: "Fuse 100 A", qty: 4, unit: "pcs" }] });
  await quote(p.no, [{ sku: fuse.sku, description: "Fuse 100 A", qty: 4, cost: 100 }]);
  await toQuotePending(p.no);
  await confirmCustomerPo({ no: p.no, actorCode: md.code, customerRef: `PO2-${stamp}`, poLines: await poLinesFromQuote(p.no) });
  const pr = await prisma.serviceOrder.findUniqueOrThrow({ where: { id: p.id }, include: { replacements: true, assets: true } });
  assert(pr.status !== "QUOTE_PENDING" && pr.replacements.length === 0 && pr.assets.length === 0 && (await fails(() => attachReplaced({ no: p.no, actorCode: md.code, lineNo: 1, assetCode: old2.code }))) === "REPLACE_NOT_ASKED", "「否」的单：直接确认客户 PO，不挂设备");
  const r = await createServiceOrder({ createdByEmployeeCode: md.code, customerId: c.id, mode: "REPAIR", assetCodes: [n1.code] });
  assert((await fails(() => setReplaces({ no: r.no, actorCode: md.code, replaces: true }))) === "REPLACE_TRADE_ONLY", "维修单没有这一项");
  console.log("REPLACEMENT PROBE OK");
}
main().catch((e) => { console.error(e); process.exit(1); }).finally(() => prisma.$disconnect());
