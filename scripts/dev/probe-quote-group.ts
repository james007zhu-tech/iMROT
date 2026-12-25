/**
 * 一台设备一个总价 (朱总 2026-12-12 "报价单、发票，按照每一个设备的维修总价来报，在前面的 description 里写清楚供货内容 … 后面的价格
 * 是针对这 3 项一起的总价") against a real database: three lines for one machine print as one priced row on the quotation
 * and the order confirmation, and the tax invoice issued afterwards carries the same row — while the quote lines
 * themselves stay three, each with its own price and cost.
 *   BUSINESS_CLOSURE=on npx tsx scripts/dev/probe-quote-group.ts
 */
import { prisma } from "../../src/lib/db";
import { allocateNumber } from "../../src/lib/numbering-db";
import { buildFields } from "../../src/server/reports";
import { printedRows } from "../../src/server/quote-rows";
import { createServiceOrder, confirmCustomerPo, poLinesFromQuote } from "../../src/server/slm";
import { recordStockDoc } from "../../src/server/scm";
import { issueDelivery, signDelivery, deliveryPlan } from "../../src/server/delivery";
import { issueTaxInvoice, setQuoteLines } from "./_probe";

const assert = (c: unknown, m: string) => { if (!c) throw new Error(`QUOTE-GROUP FAIL: ${m}`); console.log("  ok  " + m); };

async function main() {
  const md = await prisma.employee.findFirstOrThrow({ where: { role: "MD", active: true }, orderBy: { code: "asc" } });
  const entity = await prisma.legalEntity.findUniqueOrThrow({ where: { countryCode: "TH" } });
  const stamp = Date.now().toString().slice(-6);
  const ath = `ATH9999${stamp}`;
  const c = await prisma.$transaction(async (tx) => tx.customer.create({ data: { code: await allocateNumber(tx, { prefix: "C", createdByEmployeeCode: md.code, entityId: entity.id }), entityId: entity.id, name: `Probe Group ${stamp} Co., Ltd.`, taxId: `01055${Date.now().toString().slice(-8)}`, branchCode: "00000", paymentTermDays: 30 } }));
  const mk = (k: string, name: string, th: string, cost: number) => prisma.part.create({ data: { binLocation: "T-01", sku: `PG-${k}-${stamp}`, vendorPartNo: `PG-${k}-${stamp}`, name, nameLocal: th, lastCost: cost } });
  const bearing = await mk("BRG", "Bearing replacement", "เปลี่ยนตลับลูกปืน", 600);
  const coil = await mk("COIL", "Coil rewinding", "พันขดลวดใหม่", 1500);
  const fan = await mk("FAN", "Fan blade replacement", "เปลี่ยนใบพัด", 200);
  const seal = await mk("SEAL", "Shaft seal 40×62×8", "ซีลเพลา 40×62×8", 50);
  for (const p of [bearing, coil, fan]) await recordStockDoc({ actorCode: md.code, direction: "IN", lines: [{ partSku: p.sku, qty: 1, unitCost: Number(p.lastCost) }] });
  await recordStockDoc({ actorCode: md.code, direction: "IN", lines: [{ partSku: seal.sku, qty: 2, unitCost: 50 }] });

  console.log("1. 报价行照旧一行一行填");
  const o = await createServiceOrder({ createdByEmployeeCode: md.code, customerId: c.id, mode: "DOMESTIC_TRADE", replacesEquipment: false, requestLines: [bearing, coil, fan].map((p) => ({ sku: p.sku, qty: 1, unit: "job" })).concat([{ sku: seal.sku, qty: 2, unit: "pcs" }]) });
  const doc = `CGSQ0000${stamp}`;
  const lines = [
    { partSku: bearing.sku, description: `Bearing replacement · ${ath}`, descriptionLocal: `เปลี่ยนตลับลูกปืน · ${ath}`, qty: 1, unit: "job", unitPrice: 1200, unitCost: 600, leadDays: 5, customerDocNo: doc },
    { partSku: coil.sku, description: `Coil rewinding · ${ath}`, descriptionLocal: `พันขดลวดใหม่ · ${ath}`, qty: 1, unit: "job", unitPrice: 3000, unitCost: 1500, leadDays: 12, customerDocNo: doc },
    { partSku: fan.sku, description: `Fan blade replacement · ${ath}`, descriptionLocal: `เปลี่ยนใบพัด · ${ath}`, qty: 1, unit: "job", unitPrice: 510, unitCost: 200, leadDays: null, customerDocNo: null },
    { partSku: seal.sku, description: "Shaft seal 40×62×8", descriptionLocal: "ซีลเพลา 40×62×8", qty: 2, unit: "pcs", unitPrice: 95, unitCost: 50, leadDays: 3, customerDocNo: null },
  ];
  await setQuoteLines({ serviceOrderNo: o.no, actorCode: md.code, lines });
  const saved = await prisma.quoteLine.findMany({ where: { serviceOrderId: o.id }, orderBy: { lineNo: "asc" } });
  assert(saved.length === 4 && Number(saved[1].unitPrice) === 3000 && Number(saved[1].unitCost) === 1500, "系统里还是四行，每行自己的价格和成本都在");
  const q = await prisma.serviceOrder.findUniqueOrThrow({ where: { id: o.id } });
  assert(Number(q.subtotal) === 4900, "合计 4,900（1,200 + 3,000 + 510 + 2 × 95）");

  console.log("2. 报价单、订单确认书：一台设备一行，价格是总价");
  for (const t of ["30", "31"]) {
    const f = (await buildFields(o.no, t)).values as Record<string, unknown>;
    const d = f.L_DESC as string[];
    assert(d.length === 2 && (f.L_NO as number[]).join() === "1,2", `${t}：四行印成两行，重新从 1 编号`);
    assert(d[0].startsWith(`${ath}\n– Bearing replacement  เปลี่ยนตลับลูกปืน\n– Coil rewinding  พันขดลวดใหม่\n– Fan blade replacement  เปลี่ยนใบพัด`), `${t}：描述里先写设备，再逐项列出三项工作`);
    assert(d[0].split(ath).length === 2 && d[0].split(doc).length === 2 && d[0].includes(`Your doc. no. ${doc}`), `${t}：设备号、客户单据编号各只印一遍`);
    assert((f.L_QTY as string[])[0] === "1" && (f.L_UNIT as string[])[0] === "job" && (f.L_PRICE as string[])[0] === "4,710.00" && (f.L_AMOUNT as string[])[0] === "4,710.00", `${t}：数量 1，单价和金额都是三项的总价 4,710.00`);
    assert((f.L_AMOUNT as string[])[1] === "190.00" && d[1].includes("Shaft seal"), `${t}：不属于设备的那一行照原样`);
    assert(f.SUBTOTAL === "4,900.00", `${t}：合计不变`);
    if (t === "30") assert((f.L_LEAD as string[])[0].startsWith("12 days") && !d[0].includes("SKU"), "30：工期取三项里最长的 12 天；合并的行不印料号");
  }
  const labelled = printedRows(saved.map((l) => ({ ...l, assetCode: ath, part: null })).slice(0, 3), [{ code: ath, type: "MOTOR", serialNumber: "S-0001", model: { code: "YE2-132S2-2", series: { name: "YE2", brand: { name: "SAMPLE" } } } }]);
  assert(labelled.length === 1 && labelled[0].description.startsWith(`SAMPLE YE2 YE2-132S2-2\nSN S-0001 · ${ath}\n`), "设备有档案时，描述第一行是品牌型号、序列号、设备号");
  assert(printedRows(saved.map((l) => ({ ...l, assetCode: ath, part: null })).slice(0, 2), [{ code: ath, type: "MOTOR", serialNumber: `DCiT-${ath}`, model: null }])[0].description.startsWith(`MOTOR\n${ath}\n`), "我们自己编的序列号不印给客户");

  console.log("3. 发票、税务发票：同样一台设备一行");
  await confirmCustomerPo({ no: o.no, actorCode: md.code, customerRef: `PO-${stamp}`, poLines: await poLinesFromQuote(o.no) });
  await recordStockDoc({ actorCode: md.code, direction: "OUT", serviceOrderNo: o.no, lines: [bearing, coil, fan].map((p) => ({ partSku: p.sku, qty: 1 })).concat([{ partSku: seal.sku, qty: 2 }]) });
  const plan = await deliveryPlan(o.no);
  const dn = await issueDelivery({ serviceOrderNo: o.no, actorCode: md.code, deliverOn: new Date(), delivered: Object.fromEntries(plan.lines.map((l) => [l.key, l.expected - l.deliveredBefore])) });
  await signDelivery({ no: dn.no, actorCode: md.code, signedBy: "Khun Buyer" });
  const ti = await issueTaxInvoice({ serviceOrderNo: o.no, actorCode: md.code });
  const row = await prisma.taxInvoice.findUniqueOrThrow({ where: { no: ti.no } });
  const tl = row.lines as { descriptionLocal: string; descriptionEn?: string; qty: number; unitPrice: number; amount: number }[];
  assert(tl.length === 2 && tl[0].qty === 1 && tl[0].unitPrice === 4710 && tl[0].amount === 4710, `${ti.no}：税务发票存的是两行，设备那一行数量 1、金额 4,710`);
  assert(tl[0].descriptionLocal.includes("– Coil rewinding  พันขดลวดใหม่") && tl[0].descriptionLocal.includes(`Your doc. no. ${doc}`) && tl[1].descriptionLocal === "ซีลเพลา 40×62×8", "税务发票的描述：逐项列出、带客户单据编号；另一行照原样");
  assert(Number(row.subtotal) === 4900 && Number(row.total) === Number(q.total), "税务发票的合计、含税总额和报价一致");
  const f20 = (await buildFields(ti.no)).values as Record<string, unknown>;
  assert((f20.L_DESC as string[]).length === 2 && (f20.L_DESC as string[])[0].includes("– Fan blade replacement") && (f20.L_AMOUNT as string[])[0] === "4,710.00", "打印出来的税务发票：两行，第一行 4,710.00");
  const iv = await prisma.invoice.findFirstOrThrow({ where: { serviceOrderId: o.id, cancelledAt: null } });
  const f21 = (await buildFields(iv.no)).values as Record<string, unknown>;
  assert((f21.L_DESC as string[]).length === 2 && (f21.L_DESC as string[])[0].includes("– Bearing replacement") && (f21.L_AMOUNT as string[])[0] === "4,710.00", `${iv.no}：发票同样两行`);
  assert((await prisma.quoteLine.count({ where: { serviceOrderId: o.id } })) === 4, "开完票，系统里的报价行还是四行");
  console.log("QUOTE-GROUP PROBE OK");
}
main().catch((e) => { console.error(e.message ?? e); process.exit(1); }).finally(() => prisma.$disconnect());
