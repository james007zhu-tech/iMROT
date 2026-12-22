/**
 * 门户改造 (朱总 2026-12-22, 规则 105): one namespace of door codes for customers and suppliers; what the MD writes
 * from inside a customer's door carries his name, never a customer's person.
 *   set -a && . ./.env && set +a && BUSINESS_CLOSURE=on npx tsx scripts/dev/probe-portal-doors.ts
 */
import { prisma } from "../../src/lib/db";
import { createCustomerAtIntake } from "../../src/server/crm";
import { setPortalEntry } from "../../src/server/portal";
import { setSupplierDoor } from "../../src/server/partner-portal";
import { sendFiles, myRequests, myRequest } from "../../src/server/portal-desk";
import { ADMIN_MARK, doorCodeFree, doorShutHere, onPortalHost, requestFrom } from "../../src/lib/portal";

const assert = (ok: unknown, what: string) => { if (!ok) throw new Error(`PORTAL-DOORS FAIL: ${what}`); console.log(`  ok  ${what}`); };
const fails = async (f: () => Promise<unknown>) => f().then(() => "ran", (e) => (e as Error).message.split(":")[0]);
const stamp = String(Date.now()).slice(-6);

async function main() {
  const md = await prisma.employee.findFirstOrThrow({ where: { role: "MD", active: true, kind: "CARBON" }, orderBy: { code: "asc" } });
  const sales = await prisma.employee.findFirstOrThrow({ where: { role: "SALES", active: true, kind: "CARBON" } });
  const c = await createCustomerAtIntake({ actorCode: md.code, name: `Probe Door ${stamp} Customer Co., Ltd.` });
  const s = await prisma.supplier.create({ data: { code: `STHD${stamp}`.slice(0, 12), name: `Probe Door ${stamp} Partner Co., Ltd.`, isPartner: true, currency: "THB" } as never });
  const s2 = await prisma.supplier.create({ data: { code: `STHE${stamp}`.slice(0, 12), name: `Probe Door2 ${stamp} Partner Co., Ltd.`, isPartner: true, currency: "THB" } as never });
  const a = `pc${stamp}`, b = `ps${stamp}`;

  console.log("1. 入口名：客户和供应商共用一套，不能重复，不能撞系统页面");
  await setPortalEntry({ customerCode: c.code, actorCode: md.code, slug: a });
  assert((await fails(() => setSupplierDoor({ supplierCode: s.code!, actorCode: md.code, slug: a }))) === "PORTAL_SLUG_TAKEN", "客户用了的入口名，供应商不能再用");
  assert((await setSupplierDoor({ supplierCode: s.code!, actorCode: md.code, slug: b.toUpperCase() })) === b, "供应商入口设好（大写自动变小写）");
  assert((await fails(() => setSupplierDoor({ supplierCode: s2.code!, actorCode: md.code, slug: b }))) === "PORTAL_SLUG_TAKEN" && (await fails(() => setPortalEntry({ customerCode: c.code, actorCode: md.code, slug: b }))) === "PORTAL_SLUG_TAKEN", "供应商用了的，别的供应商和客户都不能再用");
  for (const bad of ["portal", "partnerx", "api", "login2", "door", "a", "9abc", "has space"]) assert((await fails(() => setSupplierDoor({ supplierCode: s2.code!, actorCode: md.code, slug: bad }))) === "PORTAL_SLUG_BAD", `不能用的入口名被拒：${bad}`);
  assert((await fails(() => setSupplierDoor({ supplierCode: s2.code!, actorCode: sales.code, slug: `px${stamp}` }))) === "NO_PERMISSION", "只有 MD 能设入口");
  assert(doorCodeFree("dhth") && doorCodeFree("thth") && doorCodeFree("zcth") && doorCodeFree("dingheng"), "dhth / thth / zcth 可用");

  console.log("2. 哪个域名算门户；旧地址开关");
  const env = { ...process.env };
  delete process.env.PORTAL_ONLY; delete process.env.PORTAL_HOST;
  assert(onPortalHost("portal.ducheng-industrial.com") && onPortalHost("customer.ducheng-industrial.com") && !onPortalHost("opth.ducheng-industrial.com") && !doorShutHere("opth.ducheng-industrial.com"), "开关没开：portal. 和旧的 customer. 都算门户，opth 下的旧门也还开着");
  process.env.PORTAL_ONLY = "on";
  assert(onPortalHost("portal.ducheng-industrial.com:443") && !onPortalHost("customer.ducheng-industrial.com") && doorShutHere("opth.ducheng-industrial.com") && doorShutHere("customer.ducheng-industrial.com") && !doorShutHere("portal.ducheng-industrial.com") && !doorShutHere("localhost:3100"), "开关打开：只有 portal. 算门户，旧地址一律停用（本机测试除外）");
  process.env.PORTAL_ONLY = env.PORTAL_ONLY; if (env.PORTAL_ONLY === undefined) delete process.env.PORTAL_ONLY;

  console.log("3. 管理员代办：记录上写总经理的名字，不写客户的人");
  const me = { id: `admin:${md.code}`, customerId: c.id, customerIds: [c.id], admin: `${md.code} ${md.name}` };
  const r = await sendFiles(me, { files: [{ name: "rfq.pdf", url: `/api/uploads/p-door-${stamp}.pdf` }] as never, note: "price for 2 bearings", topic: "OTHER" });
  const rid = (r as { id?: string; request?: { id: string } }).id ?? (r as { request: { id: string } }).request?.id ?? (await prisma.portalRequest.findFirstOrThrow({ where: { customerId: c.id }, orderBy: { at: "desc" } })).id;
  const row = await prisma.portalRequest.findUniqueOrThrow({ where: { id: rid }, include: { contact: true } });
  assert(row.contactId === null && row.byStaff === `${md.code} ${md.name}` && requestFrom(row) === `${ADMIN_MARK} · ${md.name}`, `代办的申请：没有客户联系人，显示「${ADMIN_MARK} · 总经理姓名」`);
  assert((await myRequests(me)).some((x) => x.id === rid) && !!(await myRequest(me, rid)), "在这家客户的门户里看得到这条申请");
  console.log("PORTAL-DOORS OK");
}
main().catch((e) => { console.error(e); process.exit(1); }).finally(() => prisma.$disconnect());
