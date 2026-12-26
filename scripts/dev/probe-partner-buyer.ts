/**
 * 采购的钥匙进供应商的门户 (朱总 2026-12-26: "司马要有供应商的portal的权限") against a real database, through the Agent
 * API with real keys: our purchasing 硅基员工 sees a supplier's portal as the supplier does (nothing of the customer),
 * enters the supplier's quote for it, and it says who entered it; a KAM's key gets nothing here.
 *   npx tsx scripts/dev/probe-partner-buyer.ts
 */
import { prisma } from "../../src/lib/db";
import { allocateNumber } from "../../src/lib/numbering-db";
import { BUYER_MARK } from "../../src/lib/portal";
import { issueAgentKey } from "../../src/server/agent-keys";
import { createEmployee } from "../../src/server/opd";
import { onboardAsset } from "../../src/server/alm";
import { receiveEquipment } from "../../src/server/slm-docs";
import { createServiceOrder } from "../../src/server/slm";
import { createSubcontractInquiry } from "../../src/server/srm";
import { confirmPartnerItems } from "../../src/server/partner-portal";
import { GET as tools } from "../../src/app/api/agent/v1/tools/route";
import { POST as call } from "../../src/app/api/agent/v1/tools/[name]/route";

const assert = (c: unknown, m: string) => { if (!c) throw new Error(`PARTNER-BUYER FAIL: ${m}`); console.log("  ok  " + m); };
const req = (p: string, key: string, body?: unknown) => new Request(`http://localhost${p}`, { method: body === undefined ? "GET" : "POST", headers: { authorization: `Bearer ${key}`, "content-type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body) });
const run = async (name: string, key: string, input: unknown) => { const r = await call(req(`/api/agent/v1/tools/${name}`, key, input), { params: Promise.resolve({ name }) }); const j = (await r.json()) as Record<string, any>; return { status: r.status, body: (j.result ?? j) as Record<string, any> }; }; // eslint-disable-line @typescript-eslint/no-explicit-any

async function main() {
  const stamp = Date.now().toString().slice(-6);
  const md = await prisma.employee.findFirstOrThrow({ where: { role: "MD", active: true }, orderBy: { code: "asc" } });
  const th = await prisma.legalEntity.findUniqueOrThrow({ where: { countryCode: "TH" } });
  const bot = (name: string, role: string) => createEmployee({ actorCode: md.code, entityCode: th.code, name: `TEST Probe ${name} ${stamp}`, role, kind: "SILICON" } as Parameters<typeof createEmployee>[0]);
  const [buyer, kam] = [await bot("buyer", "PURCHASING"), await bot("KAM", "SALES")];
  const [keyB, keyK] = [(await issueAgentKey({ actorCode: md.code, code: buyer.code })).key, (await issueAgentKey({ actorCode: md.code, code: kam.code })).key];
  const sup = (n: string, more: object = {}) => prisma.$transaction(async (tx) => tx.supplier.create({ data: { code: await allocateNumber(tx, { prefix: "S", createdByEmployeeCode: md.code, entityId: md.entityId }), name: `Probe Buyer Rewind ${n} ${stamp} Co., Ltd.`, isPartner: true, capabilities: ["MOTOR"], countryCode: "TH", ...more } }));
  const [a, b] = [await sup("A", { portalSlug: `pb${stamp}` }), await sup("B")];
  const cust = await prisma.$transaction(async (tx) => tx.customer.create({ data: { code: await allocateNumber(tx, { prefix: "C", createdByEmployeeCode: md.code, entityId: md.entityId }), entityId: md.entityId, name: `Secret Customer ${stamp} Co., Ltd.`, branchCode: "00000", paymentTermDays: 30 } }));
  const m1 = await onboardAsset({ createdByEmployeeCode: md.code, type: "MOTOR", serialNumber: `PB${stamp}-1`, customerId: cust.id });
  const m2 = await onboardAsset({ createdByEmployeeCode: md.code, type: "MOTOR", serialNumber: `PB${stamp}-2`, customerId: cust.id });
  const ev = await receiveEquipment({ actorCode: md.code, sender: "Somchai", items: [m1, m2].map((m) => ({ assetCode: m.code, fault: "不转" })) });
  const o = await createServiceOrder({ createdByEmployeeCode: md.code, customerId: cust.id, mode: "PARTNER_REPAIR", assetCodes: [m1.code, m2.code], reportedSymptom: "不转", partnerReason: "MOTOR" });
  const inq = await createSubcontractInquiry({ no: o.no, actorCode: md.code, supplierId: a.id });

  console.log("1. 只有采购的硅基员工进得去");
  const list = ((await (await tools(req("/api/agent/v1/tools", keyB))).json()) as { tools: { name: string }[] }).tools;
  assert(["supplier_portal_view", "supplier_portal_inquiry", "supplier_portal_quote"].every((n) => list.some((t) => t.name === n)), "工具清单里有 supplier_portal_view / _inquiry / _quote");
  const no = await run("supplier_portal_view", keyK, { supplier: a.code });
  assert(no.status === 403 && no.body.error === "PORTAL_PURCHASING_ONLY" && (await run("supplier_portal_quote", keyK, { supplier: a.code, no: inq.no, leadTimeDays: 5, lines: [{ lineNo: 1, price: 1 }] })).status === 403, "KAM 的钥匙进不了供应商门户，也报不了价");
  assert((await run("supplier_portal_view", keyB, { supplier: "STH0000000" })).status === 404, "不存在的供应商是 404");

  console.log("2. 看到的就是供应商看到的");
  const view = await run("supplier_portal_view", keyB, { supplier: `pb${stamp}` });
  assert(view.status === 200 && view.body.supplier === a.code && view.body.door.endsWith(`/pb${stamp}`) && view.body.asking.count === 1 && view.body.asking.inquiries[0].no === inq.no && view.body.asking.inquiries[0].state === "TO_QUOTE" && view.body.openOrders.count === 0, "用入口代码进门：询价单一栏有这张 PRTH，等报价");
  assert((await run("supplier_portal_view", keyB, { supplier: b.code })).body.asking.count === 0, "另一家供应商的门户里没有这张询价单");
  const one = await run("supplier_portal_inquiry", keyB, { supplier: a.code, no: inq.no });
  const all = JSON.stringify([view.body, one.body]);
  assert(one.status === 200 && one.body.machines.length === 2 && one.body.machines[0].description.includes(`PB${stamp}-1`) && one.body.howToQuote.byPriceList === false, "询价单详情：两台设备和序列号；没有价目表，按每台一个价报");
  assert(!all.includes("Secret Customer") && !all.includes(cust.code) && !all.includes(o.no) && !all.includes(ev.sourceDocNo!), "里面没有客户名、客户编号、我们的业务单号和接收单号");
  assert((await run("supplier_portal_inquiry", keyB, { supplier: b.code, no: inq.no })).status === 404, "拿另一家供应商的身份看不到这张询价单");

  console.log("3. 替供应商录报价");
  assert((await run("supplier_portal_quote", keyB, { supplier: a.code, no: inq.no, lines: [{ lineNo: 1, price: 4200 }] })).status === 400, "没写工期被拒绝");
  assert((await run("supplier_portal_quote", keyB, { supplier: a.code, no: inq.no, leadTimeDays: 7, lines: [{ lineNo: 1, price: 4200 }] })).body.error?.startsWith("PARTNER_QUOTE_LINE"), "漏了一台既没价格也没说修不了，被拒绝");
  const q = await run("supplier_portal_quote", keyB, { supplier: a.code, no: inq.no, leadTimeDays: 7, warrantyDays: 90, findings: "winding burnt", quoteNo: `SQ-${stamp}`, lines: [{ lineNo: 1, price: 4200 }, { lineNo: 2, cannot: true }] });
  assert(q.status === 200 && q.body.subtotal === 4200 && q.body.leadTimeDays === 7, "一台 4,200、一台修不了：报价录进去了");
  const row = await prisma.supplierQuote.findFirstOrThrow({ where: { inquiry: { no: inq.no }, supplierId: a.id } });
  assert(row.portalLogin === buyer.code && Number(row.subtotal) === 4200 && row.quoteNo === `SQ-${stamp}`, "报价上记的是采购员自己的工号，不是供应商的人");
  const seen = await run("supplier_portal_inquiry", keyB, { supplier: a.code, no: inq.no });
  assert(seen.body.quote.enteredBy === buyer.code && seen.body.quote.findings.includes("Cannot repair: line 2"), "再看这张询价单：有报价、谁录的、哪台修不了");
  assert((await prisma.auditLog.count({ where: { action: "PARTNER_BUYER_QUOTE", target: inq.no, actorId: buyer.id } })) === 1 && (await prisma.auditLog.count({ where: { action: "PARTNER_QUOTE_ENTERED", target: inq.no } })) === 1, "审计：采购员名下一条，门户报价一条");
  const again = await run("supplier_portal_quote", keyB, { supplier: a.code, no: inq.no, leadTimeDays: 6, lines: [{ lineNo: 1, price: 4000 }, { lineNo: 2, price: 3000 }] });
  assert(again.status === 200 && again.body.subtotal === 7000 && (await prisma.supplierQuote.count({ where: { inquiry: { no: inq.no }, supplierId: a.id } })) === 1, "客户报价还是草稿时可以改：新的替掉旧的，不留两份");

  console.log("4. 自己录的手填价，自己不能确认");
  await prisma.supplierQuote.updateMany({ where: { inquiry: { no: inq.no }, supplierId: a.id }, data: { manualPending: true } });
  let own = ""; try { await confirmPartnerItems({ inquiryNo: inq.no, actorCode: buyer.code }); } catch (e) { own = (e as Error).message; }
  assert(own === "PARTNER_ITEMS_OWN", "替供应商录报价的人不能再确认其中手填的价格");
  await confirmPartnerItems({ inquiryNo: inq.no, actorCode: md.code });
  assert((await prisma.supplierQuote.findFirstOrThrow({ where: { inquiry: { no: inq.no }, supplierId: a.id } })).manualPending === false, "换一个人（总经理）可以确认");
  assert(BUYER_MARK === "由 DCiT 采购代办", "署名用语是「由 DCiT 采购代办」");
  console.log("PARTNER-BUYER PROBE PASSED");
}
main().catch((e) => { console.error(e); process.exit(1); }).finally(() => prisma.$disconnect());
