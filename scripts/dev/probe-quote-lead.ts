/**
 * 报价单上的工期 (朱总 2026-12-12) against a real database: the lead time is kept per quote line, survives a re-save by
 * a caller that does not send it, and stands on the quotation in place of the SKU — with the part number printed only
 * where the description does not already say it, and the customer's name not repeated as the place of delivery.
 *   BUSINESS_CLOSURE=on npx tsx scripts/dev/probe-quote-lead.ts
 */
import { prisma } from "../../src/lib/db";
import { allocateNumber } from "../../src/lib/numbering-db";
import { buildFields } from "../../src/server/reports";
import { createServiceOrder } from "../../src/server/slm";
import { setQuoteLines } from "./_probe";

const assert = (c: unknown, m: string) => { if (!c) throw new Error(`QUOTE-LEAD FAIL: ${m}`); console.log("  ok  " + m); };

async function main() {
  const md = await prisma.employee.findFirstOrThrow({ where: { role: "MD", active: true }, orderBy: { code: "asc" } });
  const stamp = Date.now().toString().slice(-7);
  const c = await prisma.$transaction(async (tx) => tx.customer.create({ data: { code: await allocateNumber(tx, { prefix: "C", createdByEmployeeCode: md.code, entityId: md.entityId }), entityId: md.entityId, name: `Probe Lead ${stamp} Co., Ltd.`, nameLocal: `บริษัท โพรบ ลีด ${stamp} จำกัด`, branchCode: "00000", paymentTermDays: 30 } }));
  const motor = await prisma.part.create({ data: { binLocation: "T-01", sku: `YE2-132S2-${stamp}`, vendorPartNo: `YE2-132S2-${stamp}`, name: "Motor rewinding", lastCost: 3000 } });
  const seal = await prisma.part.create({ data: { binLocation: "T-01", sku: `NOK-${stamp}`, vendorPartNo: `AE-${stamp}`, name: "Shaft seal 40×62×8", lastCost: 50 } });
  const o = await createServiceOrder({ createdByEmployeeCode: md.code, customerId: c.id, mode: "DOMESTIC_TRADE", replacesEquipment: false, requestLines: [{ sku: motor.sku, qty: 1, unit: "set" }, { sku: seal.sku, qty: 2, unit: "pcs" }] });
  const rewind = `电机重绕 / Motor rewinding\n${motor.sku}*7.5kW (2极 / 2-pole)\nCUST-0057 · ATH99990013`;
  const lines = [{ partSku: motor.sku, description: rewind, qty: 1, unit: "set", unitPrice: 4710, unitCost: 3000, leadDays: 12 }, { partSku: seal.sku, description: "Shaft seal 40×62×8", qty: 2, unit: "pcs", unitPrice: 95, unitCost: 50, leadDays: null }];
  await setQuoteLines({ serviceOrderNo: o.no, actorCode: md.code, lines });
  let saved = await prisma.quoteLine.findMany({ where: { serviceOrderId: o.id }, orderBy: { lineNo: "asc" } });
  assert(saved[0].leadDays === 12 && saved[1].leadDays === null, "工期按行保存：第一行 12 天，第二行没写");

  const f = (await buildFields(o.no, "30")).values as Record<string, unknown>;
  const lead = f.L_LEAD as string[], desc = f.L_DESC as string[];
  assert(lead[0] === "12 days\n12 วัน" && lead[1] === "—", "报价单第三栏是工期：写了的显示天数，没写的显示一横");
  assert(!desc[0].includes("SKU") && desc[0].split(motor.sku).length === 2, "型号在描述里已经有：不再印第二遍");
  assert(desc[1] === `Shaft seal 40×62×8\nSKU ${seal.sku}`, "描述里没有料号的：料号印在描述下面，不丢");
  assert(String(f.LEAD_TERMS).includes("leaves your site until it is returned") && !String(f.LEAD_TERMS).includes("Goods:"), "工期怎么算只说一遍：维修从设备出库那天起，到修好送回");
  assert(!String(f.DELIVERY_TERMS).includes("Probe Lead") && String(f.DELIVERY_TERMS).startsWith("Delivered to your site"), "交货地点不再重复客户名称（页头已经有）");
  const oc = (await buildFields(o.no, "31")).values as Record<string, unknown>;
  assert((oc.L_SKU as string[]).includes(motor.sku), "订单确认书上料号一栏照旧");

  // a caller that does not know the field (a re-save of prices) must not wipe it; an explicit null clears it
  await setQuoteLines({ serviceOrderNo: o.no, actorCode: md.code, lines: lines.map(({ leadDays, ...l }) => { void leadDays; return { ...l, unitPrice: l.unitPrice + 10 }; }) });
  saved = await prisma.quoteLine.findMany({ where: { serviceOrderId: o.id }, orderBy: { lineNo: "asc" } });
  assert(saved[0].leadDays === 12 && Number(saved[0].unitPrice) === 4720, "别处重存报价行（不带工期）：价格改了，工期还在");
  await setQuoteLines({ serviceOrderNo: o.no, actorCode: md.code, lines: lines.map((l) => ({ ...l, leadDays: l.leadDays === 12 ? null : 5 })) });
  saved = await prisma.quoteLine.findMany({ where: { serviceOrderId: o.id }, orderBy: { lineNo: "asc" } });
  assert(saved[0].leadDays === null && saved[1].leadDays === 5, "报价页上清空就是清空，改了就是改了");
  const g = (await buildFields(o.no, "30")).values as Record<string, unknown>;
  assert(String(g.LEAD_TERMS).includes("Goods: counted from the receipt of your purchase order") && !String(g.LEAD_TERMS).includes("Repair work"), "只有货物行写了工期：只说货物从下单起算");

  console.log("客户单据编号");
  await setQuoteLines({ serviceOrderNo: o.no, actorCode: md.code, lines: [{ ...lines[0], customerDocNo: " CGSQ202608000245 " }, { ...lines[1], customerDocNo: null }] });
  const h = (await buildFields(o.no, "30")).values as Record<string, unknown>;
  const d30 = h.L_DESC as string[];
  assert(d30[0].endsWith("Your doc. no. CGSQ202608000245") && !d30[1].includes("Your doc. no."), "报价单：写了客户单据编号的那一行，下面印出来；没写的不印");
  assert(((await buildFields(o.no, "31")).values.L_DESC as string[])[0].includes("CGSQ202608000245"), "订单确认书上同一行也有");
  await setQuoteLines({ serviceOrderNo: o.no, actorCode: md.code, lines: lines.map(({ leadDays, ...l }) => { void leadDays; return l; }) });
  assert((await prisma.quoteLine.findFirstOrThrow({ where: { serviceOrderId: o.id, lineNo: 1 } })).customerDocNo === "CGSQ202608000245", "别处重存报价行（不带这一格）：客户单据编号还在");
  await setQuoteLines({ serviceOrderNo: o.no, actorCode: md.code, lines: [{ ...lines[0], description: `${rewind}\nCGSQ202608000245`, customerDocNo: "CGSQ202608000245" }, lines[1]] });
  assert(!((await buildFields(o.no, "30")).values.L_DESC as string[])[0].includes("Your doc. no."), "描述里已经写了这个编号：不印第二遍");
  console.log("QUOTE-LEAD PROBE OK");
}
main().catch((e) => { console.error(e.message ?? e); process.exit(1); }).finally(() => prisma.$disconnect());
