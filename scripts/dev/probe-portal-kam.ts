/**
 * KAM 的钥匙进客户的门户 (朱总 2026-12-26: "给每个KAM的钥匙开通对应客户的portal的权限，例如小琴要有鼎亨portal的权限，
 * 可以替客户生成询价需求") against a real database, through the Agent API with real keys: a KAM sees and writes in the
 * portal of its own customers only; an inquiry typed row by row becomes the trade order and the PRTH; a repair request
 * takes machines of that customer only; what it wrote says who wrote it; it takes back only its own.
 *   npx tsx scripts/dev/probe-portal-kam.ts
 */
import path from "node:path";
import { writeFile, rm, mkdir } from "node:fs/promises";
import { prisma } from "../../src/lib/db";
import { UPLOADS_DIR } from "../../src/lib/uploads";
import { KAM_MARK, requestFrom } from "../../src/lib/portal";
import { issueAgentKey } from "../../src/server/agent-keys";
import { createEmployee } from "../../src/server/opd";
import { myRequests } from "../../src/server/portal-desk";
import { GET as tools } from "../../src/app/api/agent/v1/tools/route";
import { POST as call } from "../../src/app/api/agent/v1/tools/[name]/route";

const assert = (c: unknown, m: string) => { if (!c) throw new Error(`PORTAL-KAM FAIL: ${m}`); console.log("  ok  " + m); };
const req = (p: string, key: string, body?: unknown) => new Request(`http://localhost${p}`, { method: body === undefined ? "GET" : "POST", headers: { authorization: `Bearer ${key}`, "content-type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body) });
const run = async (name: string, key: string, input: unknown) => { const r = await call(req(`/api/agent/v1/tools/${name}`, key, input), { params: Promise.resolve({ name }) }); const j = (await r.json()) as Record<string, any>; return { status: r.status, body: (j.result ?? j) as Record<string, any> }; }; // eslint-disable-line @typescript-eslint/no-explicit-any

async function main() {
  const stamp = Date.now().toString().slice(-6);
  const md = await prisma.employee.findFirstOrThrow({ where: { role: "MD", active: true } });
  const th = await prisma.legalEntity.findUniqueOrThrow({ where: { countryCode: "TH" } });
  const bot = (name: string, role: string) => createEmployee({ actorCode: md.code, entityCode: th.code, name: `TEST Probe ${name} ${stamp}`, role, kind: "SILICON" } as Parameters<typeof createEmployee>[0]);
  const [kamA, kamB, eng] = [await bot("KAM A", "SALES"), await bot("KAM B", "SALES"), await bot("engineer", "ENGINEER")];
  const [keyA, keyB, keyE] = [(await issueAgentKey({ actorCode: md.code, code: kamA.code })).key, (await issueAgentKey({ actorCode: md.code, code: kamB.code })).key, (await issueAgentKey({ actorCode: md.code, code: eng.code })).key];
  const cust = (n: string, more: object) => prisma.customer.create({ data: { code: `CTHPK${stamp}${n}`, name: `Probe Portal KAM ${n} ${stamp}`, entityId: th.id, ...more } as never });
  const c1 = await cust("1", { siliconId: kamA.id, portalSlug: `pk${stamp}` });
  const c2 = await cust("2", { siliconId: kamA.id, portalWithId: c1.id }); // shares c1's portal, same KAM
  const c3 = await cust("3", { siliconId: kamB.id, portalWithId: c1.id }); // shares c1's portal, another KAM's
  const c4 = await cust("4", { siliconId: kamB.id });
  const asset = (i: number, customerId: string) => ({ code: `ATHPK${stamp}${i}`, entityId: th.id, type: "VFD", serialNumber: `PK-${stamp}-${i}`, customerId, status: "IN_SERVICE" });
  await prisma.asset.createMany({ data: [asset(1, c1.id), asset(2, c2.id), asset(3, c4.id)] as never });
  const person = await prisma.contact.create({ data: { customerId: c1.id, name: "Probe purchaser" } as never });

  console.log("1. 钥匙上有这三个工具；只有客户自己的 KAM 进得去");
  const list = ((await (await tools(req("/api/agent/v1/tools", keyA))).json()) as { tools: { name: string; kind: string }[] }).tools;
  assert(["portal_view", "portal_request", "portal_cancel_request"].every((n) => list.some((t) => t.name === n)), "工具清单里有 portal_view / portal_request / portal_cancel_request");
  const view = await run("portal_view", keyA, { customer: c1.code });
  assert(view.status === 200 && view.body.door.endsWith(`/pk${stamp}`) && view.body.companies.length === 2 && view.body.companies.every((x: { code: string }) => x.code !== c3.code) && view.body.machines === 2, "KAM A 看到客户门户：入口地址、同门户且归它的两家公司、2 台设备；归别人的那家不在内");
  assert((await run("portal_view", keyA, { customer: `pk${stamp}` })).body.customer === c1.code, "用入口代码也能指到这家客户");
  const no = await run("portal_view", keyB, { customer: c1.code }), noE = await run("portal_request", keyE, { customer: c1.code, kind: "RFQ", items: [{ description: "x", qty: 1 }] });
  assert(no.status === 403 && /^CUSTOMER_NOT_YOURS/.test(no.body.error) && noE.status === 403, "别的 KAM、别的硅基员工进不去（403 CUSTOMER_NOT_YOURS）");

  console.log("2. 替客户生成询价需求");
  const bad = await run("portal_request", keyA, { customer: c1.code, kind: "RFQ", items: [{ description: "Bearing 6204", qty: 0 }] });
  assert(bad.status === 400 && /^INVALID_INPUT/.test(bad.body.error) && (await prisma.portalRequest.count({ where: { customerId: c1.id } })) === 0, "数量不对被拒绝，什么都没写");
  const rfq = await run("portal_request", keyA, { customer: c1.code, kind: "RFQ", refNo: ` RQ-${stamp} `, note: "urgent", items: [{ description: `Probe bearing ${stamp}`, partNo: `PKB-${stamp}`, brand: "Probe Maker A", qty: 4, unit: "pcs" }, { description: `Probe contactor ${stamp}`, qty: 2 }] });
  assert(rfq.status === 200 && rfq.body.status === "IN_HAND" && /^QTTH/.test(rfq.body.orderNo) && rfq.body.lines.length === 2 && rfq.body.lines.every((l: { sku?: string }) => !!l.sku) && rfq.body.refNo === `RQ-${stamp}`, `逐行录入的询价 → 订单 ${rfq.body.orderNo}，两行都有料号，客户的编号照写`);
  const order = await prisma.serviceOrder.findUniqueOrThrow({ where: { no: rfq.body.orderNo }, include: { createdBy: { select: { code: true } }, inquiries: { select: { no: true, kind: true } } } });
  assert(order.customerId === c1.id && order.mode === "DOMESTIC_TRADE" && order.createdBy?.code === kamA.code && order.customerRef === `RQ-${stamp}`, "订单是这家客户的国内贸易单，开单人是 KAM 自己");
  assert(rfq.body.inquiryNo && order.inquiries.some((q) => q.no === rfq.body.inquiryNo), `库里没有的东西上了 ${rfq.body.inquiryNo}`);
  const r1 = await prisma.portalRequest.findUniqueOrThrow({ where: { id: rfq.body.requestId } });
  assert(r1.byStaff === `${kamA.code} ${kamA.name}` && r1.contactId === null && requestFrom(r1) === `${KAM_MARK} · ${kamA.name}`, `需求上写明是谁办的：${KAM_MARK} · KAM 的名字，不是客户的人`);
  assert((await myRequests({ id: person.id, customerId: c1.id, customerIds: [c1.id] })).some((x) => x.id === r1.id), "客户自己的人在门户里看得到这条需求");
  assert((await prisma.auditLog.count({ where: { action: "PORTAL_KAM_REQUEST", target: r1.id, actorId: kamA.id } })) === 1, "审计记在 KAM 名下");

  console.log("3. 替客户报修；文件");
  const strange = await run("portal_request", keyA, { customer: c1.code, kind: "REPAIR", assetCodes: [`ATHPK${stamp}1`, `ATHPK${stamp}3`], note: "trips" });
  assert(strange.status === 404 && strange.body.error === `ASSET_NOT_THIS_CUSTOMER:ATHPK${stamp}3`, "别家客户的设备报不了修");
  const rep = await run("portal_request", keyA, { customer: c1.code, kind: "REPAIR", assetCodes: [`ATHPK${stamp}1`, `ATHPK${stamp}2`], note: "trips on start", pickup: { place: "Gate 2", who: "Somchai", phone: "0800000000" } });
  const r2 = rep.status === 200 ? await prisma.portalRequest.findUniqueOrThrow({ where: { id: rep.body.requestId } }) : null;
  assert(r2?.status === "NEW" && r2.kind === "REPAIR" && rep.body.machines.length === 2 && (r2.pickup as { place?: string }).place === "Gate 2", "同门户两家公司的设备一起报修 → 新需求，带取件信息");
  assert((await run("portal_request", keyA, { customer: c1.code, kind: "OTHER", files: [{ name: "x.pdf", url: "https://elsewhere.example/x.pdf" }] })).body.error === "FILE_NOT_OURS:x.pdf", "外面的链接不收");
  assert((await run("portal_request", keyA, { customer: c1.code, kind: "PO", files: [] })).status === 400, "订单没有文件、没有编号不收");
  await mkdir(UPLOADS_DIR, { recursive: true }); const stored = `a-probe-${stamp}.pdf`; await writeFile(path.join(UPLOADS_DIR, stored), "%PDF-1.4 probe");
  const paper = await run("portal_request", keyA, { customer: c2.code, kind: "OTHER", note: "catalogue", files: [{ name: "catalogue.pdf", url: `/api/uploads/${stored}` }] });
  assert(paper.status === 200 && paper.body.customer === c2.code && paper.body.status === "NEW", "自己上传的文件能替另一家同门户公司交上去");

  console.log("4. 只能收回自己写的");
  const theirs = await prisma.portalRequest.create({ data: { customerId: c1.id, contactId: person.id, kind: "FILES", topic: "OTHER", status: "NEW", files: [] } });
  assert((await run("portal_cancel_request", keyA, { id: theirs.id })).body.error === "REQUEST_NOT_YOURS", "客户自己的人写的需求，KAM 收不回");
  assert((await run("portal_cancel_request", keyB, { id: r2!.id })).status === 403, "别的 KAM 收不回");
  const gone = await run("portal_cancel_request", keyA, { id: r2!.id });
  assert(gone.status === 200 && (await prisma.portalRequest.findUniqueOrThrow({ where: { id: r2!.id } })).status === "CANCELLED", "自己写的、还没人动过的，可以收回");
  const after = await run("portal_view", keyA, { customer: c1.code });
  assert(after.body.requests.length === 4 && after.body.requests.filter((x: { mine: boolean }) => x.mine).length === 3 && after.body.openOrders.some((o: { no: string }) => o.no === order.no), "门户视图里：4 条需求，3 条是它替客户写的，订单在办");

  await rm(path.join(UPLOADS_DIR, stored), { force: true });
  console.log("PORTAL-KAM PROBE PASSED");
}
main().catch((e) => { console.error(e); process.exit(1); }).finally(() => prisma.$disconnect());
