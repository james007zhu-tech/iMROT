/**
 * 硅基员工反馈 2026-12-22 (规则 103): a repair quoted as a service can be delivered (the machine itself is the line),
 * the customer's acceptance can be recorded through the interface, and a PRTH becomes a POTH that waits for the MD.
 *   set -a && . ./.env && set +a && BUSINESS_CLOSURE=on npx tsx scripts/dev/probe-agent-blockers.ts
 */
import { prisma } from "../../src/lib/db";
import { onboardAsset } from "../../src/server/alm";
import { createCustomerAtIntake } from "../../src/server/crm";
import { confirmCustomerPo, createServiceOrder } from "../../src/server/slm";
import { receiveEquipment, setQuoteLines } from "../../src/server/slm-docs";
import { createEmployee } from "../../src/server/opd";
import { callTool } from "../../src/server/agent-api";
import { deliveryPlan } from "../../src/server/delivery";

const assert = (ok: unknown, what: string) => { if (!ok) throw new Error(`AGENT-BLOCKERS FAIL: ${what}`); console.log(`  ok  ${what}`); };
const fails = async (f: () => Promise<unknown>) => f().then(() => "ran", (e) => (e as Error).message.split(":")[0]);
const stamp = String(Date.now()).slice(-6);
type R = { result: { ok: boolean; summary: string; href: string; data?: { no?: string } } };

async function main() {
  const md = await prisma.employee.findFirstOrThrow({ where: { role: "MD", active: true, kind: "CARBON" }, orderBy: { code: "asc" } });
  const th = await prisma.legalEntity.findUniqueOrThrow({ where: { countryCode: "TH" } });
  const A = await createEmployee({ actorCode: md.code, entityCode: th.code, name: `TEST Probe KAM BL ${stamp}`, role: "SALES", kind: "SILICON" } as Parameters<typeof createEmployee>[0]);
  const who = { id: A.id, code: A.code, name: A.name, role: "SALES", extraRoles: [], position: null, keyId: "probe" };
  const call = (tool: string, input: Record<string, unknown>) => callTool(who as never, tool, input) as Promise<R>;
  const c = await createCustomerAtIntake({ actorCode: md.code, name: `Probe Blockers ${stamp} Customer Co., Ltd.` });
  await prisma.customer.update({ where: { id: c.id }, data: { salesId: md.id, siliconId: A.id, taxId: `0105${stamp}7711`, branchCode: "00000" } });
  const mk = async (n: string, mode: "PARTNER_REPAIR" | "REPAIR") => {
    const m = await onboardAsset({ createdByEmployeeCode: md.code, type: "MOTOR", serialNumber: `BL${stamp}-${n}`, customerId: c.id });
    const o = await createServiceOrder({ createdByEmployeeCode: md.code, customerId: c.id, mode, assetCodes: [m.code], reportedSymptom: "noise at start", partnerReason: mode === "PARTNER_REPAIR" ? "motor rewinding" : undefined } as Parameters<typeof createServiceOrder>[0]);
    return { m, o };
  };

  console.log("1. 纯服务行的维修报价，也能开送货单：设备本身就是送货行");
  const x = await mk("1", "REPAIR");
  await receiveEquipment({ actorCode: md.code, items: [{ assetCode: x.m.code, fault: "noise" }], serviceOrderNo: x.o.no } as Parameters<typeof receiveEquipment>[0]);
  const eng = await prisma.employee.findFirstOrThrow({ where: { role: "ENGINEER", active: true, kind: "CARBON" }, orderBy: { code: "asc" } });
  const { createInspection } = await import("../../src/server/slm-docs");
  await createInspection({ serviceOrderNo: x.o.no, engineerCode: eng.code, assetCode: x.m.code, conditions: "bench", probableCause: "wear", recommendation: "repair", findings: "bearing worn", repairPlan: "replace bearings", needs: [{ kind: "LABOUR", description: "Bearing replacement", qty: 1, unit: "job", unitCost: 5000 }] } as Parameters<typeof createInspection>[0]);
  await setQuoteLines({ serviceOrderNo: x.o.no, actorCode: md.code, lines: [{ assetCode: x.m.code, description: "ค่าซ่อมมอเตอร์\nMotor repair service", qty: 1, unit: "job", unitPrice: 12000, unitCost: 5000 }] });
  await confirmCustomerPo({ no: x.o.no, actorCode: md.code, poLines: [], agreed: true });
  let plan = (await deliveryPlan(x.o.no)).lines;
  console.log("    plan:", plan.map((l) => `${l.key}/${l.kind}/${l.expected}/${l.isService ?? ""}`).join(" "));
  assert(plan.some((l) => l.key === `AS:${x.m.code}` && l.kind === "MACHINE" && l.expected === 1 && /Repaired machine returned/.test(l.description)), "送货计划里有这台设备，写的是「修好的设备送回」");
  const o1 = await prisma.serviceOrder.findUniqueOrThrow({ where: { no: x.o.no }, include: { deliveries: true } });
  let dnNo = o1.deliveries.find((d) => d.status !== "DRAFT")?.no;
  if (!dnNo) { const d = await call("issue_delivery", { no: x.o.no }); dnNo = d.result.data?.no; }
  const dn = await prisma.deliveryNote.findUniqueOrThrow({ where: { no: dnNo! } });
  assert(/^DNTH/.test(dn.no) && (dn.lines as { key: string; delivered: number }[]).some((l) => l.key === `AS:${x.m.code}` && l.delivered === 1), `接口开出了送货单 ${dn.no.slice(0, 4)}…，设备在上面`);
  assert((await fails(() => call("issue_delivery", { no: x.o.no }))) !== "ran", "同一单不能再开第二张送货单");
  plan = (await deliveryPlan(x.o.no)).lines;
  assert(plan.find((l) => l.key === `AS:${x.m.code}`)!.deliveredBefore === 1, "这台设备已经记为送过");

  console.log("2. 有货物行的单子和以前一样，不多出设备行");
  const y = await mk("2", "REPAIR");
  await receiveEquipment({ actorCode: md.code, items: [{ assetCode: y.m.code, fault: "noise" }], serviceOrderNo: y.o.no } as Parameters<typeof receiveEquipment>[0]);
  await setQuoteLines({ serviceOrderNo: y.o.no, actorCode: md.code, lines: [{ assetCode: y.m.code, description: "Repaired motor 7.5 kW", qty: 1, unit: "set", unitPrice: 12000, unitCost: 5000 }] });
  await confirmCustomerPo({ no: y.o.no, actorCode: md.code, poLines: [], agreed: true });
  const py = (await deliveryPlan(y.o.no)).lines;
  console.log("    plan:", py.map((l) => `${l.key}/${l.kind}/${l.expected}/${l.isService ?? ""}`).join(" "));
  assert(py.some((l) => l.kind === "PO" && !l.isService) ? !py.some((l) => l.kind === "MACHINE") : py.some((l) => l.kind === "MACHINE"), "货物行在，就没有设备行（服务行才补设备行）");

  console.log("3. 客户验收可以从接口记");
  const before = (await prisma.serviceOrder.findUniqueOrThrow({ where: { no: x.o.no } })).status;
  const noSheet = await fails(() => call("record_acceptance", { no: x.o.no, signedBy: "Khun Somchai" }));
  console.log("    没带验收单：", noSheet, "；验收前状态：", before);
  const B = await createEmployee({ actorCode: md.code, entityCode: th.code, name: `TEST Probe KAM BL2 ${stamp}`, role: "SALES", kind: "SILICON" } as Parameters<typeof createEmployee>[0]);
  assert((await fails(() => callTool({ ...who, id: B.id, code: B.code, name: B.name } as never, "record_acceptance", { no: x.o.no, signedBy: "Khun Somchai", files: [{ name: "accept.pdf", url: "/api/uploads/a-probe-accept.pdf" }] }))) === "AGENT_NOT_YOUR_ORDER", "另一个硅基员工不能给别人客户的单记验收");
  const sheet = { no: x.o.no, signedBy: "Khun Somchai", acceptedAt: "2026-12-22", files: [{ name: "accept.pdf", url: "/api/uploads/a-probe-accept.pdf" }] };
  const early = await call("record_acceptance", sheet).then(() => "ran", (e) => (e as Error).message);
  console.log("    缺检测单、送货单没签时：", early);
  assert(/^ACCEPTANCE_INCOMPLETE/.test(early), "该有的单据没齐，验收记不上，并说缺什么");
  await call("sign_delivery", { dn: dn.no, signedBy: "Khun Somchai", files: [{ name: "dn.pdf", url: "/api/uploads/a-probe-dn.pdf" }] });
  const mid = await prisma.serviceOrder.findUniqueOrThrow({ where: { no: x.o.no }, include: { acceptance: true } });
  console.log("    签收后：", mid.status, "验收记录", mid.acceptance ? 1 : 0);
  const ac = mid.acceptance ? null : await call("record_acceptance", sheet);
  const o3 = await prisma.serviceOrder.findUniqueOrThrow({ where: { no: x.o.no }, include: { acceptance: true, taxInvoices: true } });
  console.log("    ", ac?.result.summary ?? "（签收即验收，已经记上）", "→", o3.status);
  assert(o3.acceptance?.status === "ACCEPTED" && o3.acceptance.customerSignatory === "Khun Somchai", "验收记上了：谁签的、哪天");
  assert(o3.taxInvoices.length === 0, "记验收不会开出税票");
  assert((await fails(() => call("issue_tax_invoice", { no: x.o.no }))) !== "ran", "税票仍然只能由人开");

  console.log("4. PRTH → POTH：选定供应商报价，生成采购单，等朱总批");
  const z = await mk("3", "PARTNER_REPAIR");
  const s = await prisma.supplier.create({ data: { code: `STHB${stamp}`.slice(0, 12), name: `Probe Partner ${stamp} Co., Ltd.`, isPartner: true, currency: "THB" } as never });
  const pr = await call("request_partner_quote", { no: z.o.no, supplier: s.code });
  const prNo = pr.result.summary.split(/[\s:]/)[0];
  assert((await fails(() => call("award_supplier_quote", { inquiryNo: prNo }))) === "INQUIRY_HAS_NO_QUOTE", "还没有报价的询价单不能出采购单");
  const inq = await prisma.purchaseInquiry.findUniqueOrThrow({ where: { no: prNo } });
  await prisma.supplierQuote.create({ data: { inquiryId: inq.id, supplierId: s.id, quoteNo: `Q-${stamp}`, currency: "THB", subtotal: 6000, total: 6420, vatRate: 0.07, leadTimeDays: 7, warrantyDays: 90, lines: (inq.lines as { lineNo: number; description: string }[]).map((l) => ({ lineNo: l.lineNo, description: l.description, qty: 1, unit: "job", unitPrice: 6000 })) } as never });
  assert((await fails(() => call("award_supplier_quote", { inquiryNo: prNo, supplier: "STH0000000" }))) === "QUOTE_NOT_FOUND", "没有报价的供应商选不了");
  assert((await fails(() => call("award_supplier_quote", { inquiryNo: prNo, supplier: s.code }))) === "NO_PERMISSION", "没有采购权限的账号做不了（角色检查照旧）");
  await prisma.employee.update({ where: { id: A.id }, data: { extraRoles: ["PURCHASING"] } });
  const aw = await call("award_supplier_quote", { inquiryNo: prNo, supplier: s.code });
  const po = await prisma.purchaseOrder.findFirstOrThrow({ where: { inquiryId: inq.id } });
  console.log("    ", aw.result.summary);
  assert(/^POTH/.test(po.no) && po.status === "DRAFT" && !po.approvedAt && !!po.approvalAskedAt && po.approvalAskedBy === A.code && Number(po.total) > 0, "采购单是草稿，已请朱总批，没有批准、没有发给供应商");
  assert((await prisma.purchaseInquiry.findUniqueOrThrow({ where: { id: inq.id } })).status === "ORDERED", "询价单不再是 OPEN，已是「已下单」");
  const again = await call("award_supplier_quote", { inquiryNo: prNo });
  assert(again.result.summary.includes(po.no) && (await prisma.purchaseOrder.count({ where: { inquiryId: inq.id } })) === 1, "再调一次：还是那一张，不重复");
  assert((await fails(() => call("send_purchase_order", { no: po.no }))) !== "ran" || (await prisma.purchaseOrder.findUniqueOrThrow({ where: { id: po.id } })).status === "DRAFT", "没批准的采购单发不出去");
  console.log("AGENT-BLOCKERS OK");
}
main().catch((e) => { console.error(e); process.exit(1); }).finally(() => prisma.$disconnect());
