/**
 * request_partner_quote (硅基员工反馈 2026-12-21): a bot writes the PRTH of a partner-repair order for one partner.
 *   set -a && . ./.env && set +a && BUSINESS_CLOSURE=on npx tsx scripts/dev/probe-partner-quote.ts
 */
import { prisma } from "../../src/lib/db";
import { onboardAsset } from "../../src/server/alm";
import { createCustomerAtIntake } from "../../src/server/crm";
import { createServiceOrder } from "../../src/server/slm";
import { createEmployee } from "../../src/server/opd";
import { callTool } from "../../src/server/agent-api";
import { partnerInquiries } from "../../src/server/partner-portal";

const assert = (ok: unknown, what: string) => { if (!ok) throw new Error(`PARTNER-QUOTE FAIL: ${what}`); console.log(`  ok  ${what}`); };
const fails = async (f: () => Promise<unknown>) => f().then(() => "ran", (e) => (e as Error).message.split(":")[0]);
const stamp = String(Date.now()).slice(-6);

async function main() {
  const md = await prisma.employee.findFirstOrThrow({ where: { role: "MD", active: true } });
  const th = await prisma.legalEntity.findUniqueOrThrow({ where: { countryCode: "TH" } });
  const bot = (n: string) => createEmployee({ actorCode: md.code, entityCode: th.code, name: `TEST Probe KAM ${n} ${stamp}`, role: "SALES", kind: "SILICON" } as Parameters<typeof createEmployee>[0]);
  const A = await bot("PQ-A"), B = await bot("PQ-B");
  const who = (e: { id: string; code: string; name: string }) => ({ id: e.id, code: e.code, name: e.name, role: "SALES", extraRoles: [], position: null, keyId: "probe" });
  const mkPartner = async (n: string, isPartner = true) => { const s = await prisma.supplier.create({ data: { code: `STHQ${n}${stamp}`.slice(0, 12), name: `Probe Quote ${n} ${stamp} Co., Ltd.`, isPartner, currency: "THB" } as never }); const l = await prisma.supplierLogin.create({ data: { supplierId: s.id, name: `Khun ${n}`, login: `${s.code}-1`, passwordHash: "x" } }); return { s, me: { id: l.id, login: l.login, name: l.name, supplierId: s.id } }; };
  const P1 = await mkPartner("A"), P2 = await mkPartner("B"), V = await mkPartner("V", false);
  const alias = `PQ别名${stamp}`;
  const c = await createCustomerAtIntake({ actorCode: md.code, name: `Probe PartnerQuote ${stamp} Customer Co., Ltd.` });
  await prisma.customer.update({ where: { id: c.id }, data: { salesId: md.id, siliconId: A.id, aliases: [alias] } });
  await prisma.plant.create({ data: { customerId: c.id, code: `P9`, name: `Plant Mixing ${stamp}` } as never });
  const mk = async (n: string, mode: "PARTNER_REPAIR" | "REPAIR") => { const m = await onboardAsset({ createdByEmployeeCode: md.code, type: "MOTOR", serialNumber: `PQ${stamp}-${n}`, customerId: c.id }); const o = await createServiceOrder({ createdByEmployeeCode: md.code, customerId: c.id, mode, assetCodes: [m.code], reportedSymptom: "noise at start", partnerReason: mode === "PARTNER_REPAIR" ? "motor rewinding" : undefined } as never); return { m, o }; };
  const x = await mk("1", "PARTNER_REPAIR"), y = await mk("2", "PARTNER_REPAIR"), z = await mk("3", "REPAIR");
  const call = (e: typeof A, input: Record<string, unknown>) => callTool(who(e) as never, "request_partner_quote", input) as Promise<{ result: { ok: boolean; summary: string; href: string } }>;
  const prOf = (no: string) => prisma.purchaseInquiry.findMany({ where: { serviceOrder: { no }, kind: "SUBCONTRACT" } });

  console.log("1. 拒绝的情况");
  assert((await fails(() => call(B, { no: x.o.no, supplier: P1.s.code }))) === "AGENT_NOT_YOUR_ORDER", "另一个硅基 KAM 不能给别人客户的单建询价");
  assert((await fails(() => call(A, { no: z.o.no, supplier: P1.s.code }))) === "NOT_PARTNER_ORDER", "自修单不能建合作维修询价");
  assert((await fails(() => call(A, { no: x.o.no, supplier: V.s.code }))) === "NOT_A_PARTNER", "不是合作维修伙伴的供应商不行");
  assert((await fails(() => call(A, { no: x.o.no, supplier: "STH0000000" }))) === "SUPPLIER_NOT_FOUND", "没有这个供应商");
  for (const note of [`for ${c.name}`, `${alias} 的电机`, `plant mixing ${stamp} line 2`]) assert((await fails(() => call(A, { no: x.o.no, supplier: P1.s.code, note }))) === "PARTNER_NOTE_NAMES_CUSTOMER", `备注里带客户信息被拒：${note.slice(0, 14)}…`);
  assert((await prOf(x.o.no)).length === 0, "以上都没有留下询价单");

  console.log("2. 建单，合作伙伴门户里马上看到");
  const r = await call(A, { no: x.o.no, supplier: P1.s.code.toLowerCase(), neededBy: "2026-12-28", note: "urgent, please quote within 2 days" });
  const [pr] = await prOf(x.o.no);
  assert(r.result.ok && pr && pr.supplierId === P1.s.id && pr.status === "OPEN" && r.result.summary.startsWith(pr.no) && pr.neededBy?.toISOString() === "2026-12-27T17:00:00.000Z", "一张 PRTH，挂在这位合作伙伴名下，要货日期按泰国时间");
  const lines = pr.lines as { description: string; assetCode?: string }[];
  const text = JSON.stringify([lines, pr.note]);
  assert(lines.length === 1 && lines[0].assetCode === x.m.code && lines[0].description.includes(`PQ${stamp}-1`) && !text.includes(c.name) && !text.includes(alias) && !text.includes(c.code), "一台一行：序列号和故障；没有客户名、别名、客户编号");
  const seen = await partnerInquiries(P1.me), other = await partnerInquiries(P2.me);
  assert(seen.some((q) => q.no === pr.no) && !other.some((q) => q.no === pr.no), "这位合作伙伴的门户里有它，另一位看不到");
  assert(!!(await prisma.document.findUnique({ where: { no: pr.no } })) && (await prisma.purchaseInquiry.findUniqueOrThrow({ where: { id: pr.id }, include: { requestedBy: true } })).requestedBy.code === A.code, "单号有登记，申请人是这个硅基员工");

  console.log("3. 重复和换人");
  const again = await call(A, { no: x.o.no, supplier: P1.s.code });
  assert(again.result.summary.includes("already open") && (await prOf(x.o.no)).length === 1, "同一位再建一次：还是那一张，不重复");
  assert((await fails(() => call(A, { no: x.o.no, supplier: P2.s.code }))) === "SUBCONTRACT_INQUIRY_OPEN" && (await prOf(x.o.no))[0].supplierId === P1.s.id, "已经给了一位，不能再给另一位");
  const { createSubcontractInquiry } = await import("../../src/server/srm");
  const bare = await createSubcontractInquiry({ no: y.o.no, actorCode: md.code });
  const took = await call(A, { no: y.o.no, supplier: P2.s.code });
  const now = await prOf(y.o.no);
  assert(now.length === 1 && now[0].no === bare.no && now[0].supplierId === P2.s.id && took.result.summary.includes(bare.no) && (await prisma.auditLog.count({ where: { action: "PARTNER_INQUIRY_ASSIGNED", target: bare.no } })) === 1, "先建好但没选合作伙伴的那张：归到这位名下，有审计");
  console.log("PARTNER-QUOTE OK");
}
main().catch((e) => { console.error(e); process.exit(1); }).finally(() => prisma.$disconnect());
