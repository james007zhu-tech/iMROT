/**
 * 在已有 QTTH 下新增设备 (朱总 2026-12-22): until the order is invoiced; people and 硅基员工 alike.
 *   set -a && . ./.env && set +a && BUSINESS_CLOSURE=on npx tsx scripts/dev/probe-add-machines.ts
 */
import { prisma } from "../../src/lib/db";
import { onboardAsset } from "../../src/server/alm";
import { createCustomerAtIntake } from "../../src/server/crm";
import { createServiceOrder, addMachinesToOrder } from "../../src/server/slm";
import { receiveEquipment } from "../../src/server/slm-docs";
import { createEmployee } from "../../src/server/opd";
import { callTool } from "../../src/server/agent-api";

const assert = (ok: unknown, what: string) => { if (!ok) throw new Error(`ADD-MACHINES FAIL: ${what}`); console.log(`  ok  ${what}`); };
const fails = async (f: () => Promise<unknown>) => f().then(() => "ran", (e) => (e as Error).message.split(":")[0]);
const stamp = String(Date.now()).slice(-6);

async function main() {
  const md = await prisma.employee.findFirstOrThrow({ where: { role: "MD", active: true, kind: "CARBON" } });
  const th = await prisma.legalEntity.findUniqueOrThrow({ where: { countryCode: "TH" } });
  const bot = (n: string) => createEmployee({ actorCode: md.code, entityCode: th.code, name: `TEST Probe KAM ${n} ${stamp}`, role: "SALES", kind: "SILICON" } as Parameters<typeof createEmployee>[0]);
  const A = await bot("AM-A"), B = await bot("AM-B");
  const who = (e: { id: string; code: string; name: string }) => ({ id: e.id, code: e.code, name: e.name, role: "SALES", extraRoles: [], position: null, keyId: "probe" });
  const call = (e: typeof A, name: string, input: Record<string, unknown>) => callTool(who(e) as never, name, input) as Promise<{ result: { ok: boolean; summary: string; href: string } }>;
  const c = await createCustomerAtIntake({ actorCode: md.code, name: `Probe AddMachines ${stamp} Customer Co., Ltd.` });
  const c2 = await createCustomerAtIntake({ actorCode: md.code, name: `Probe AddMachines Other ${stamp} Co., Ltd.` });
  await prisma.customer.update({ where: { id: c.id }, data: { salesId: md.id, siliconId: A.id } });
  await prisma.customer.update({ where: { id: c2.id }, data: { salesId: md.id, siliconId: A.id } });
  const mk = (n: string, cust = c.id, type = "VFD") => onboardAsset({ createdByEmployeeCode: md.code, type: type as never, serialNumber: `AM${stamp}-${n}`, customerId: cust });
  const m1 = await mk("1"), m2 = await mk("2"), m3 = await mk("3"), m4 = await mk("4"), m5 = await mk("5"), other = await mk("9", c2.id);
  const o = await createServiceOrder({ createdByEmployeeCode: md.code, customerId: c.id, mode: "REPAIR", assetCodes: [m1.code], reportedSymptom: "trips on start" } as never);
  const o2 = await createServiceOrder({ createdByEmployeeCode: md.code, customerId: c.id, mode: "REPAIR", assetCodes: [m5.code], reportedSymptom: "another job" } as never);
  const on = async (no: string) => (await prisma.serviceOrderAsset.findMany({ where: { serviceOrder: { no } }, include: { asset: { select: { code: true } } } })).map((x) => x.asset.code).sort();
  const orders = () => prisma.serviceOrder.count({ where: { customerId: c.id } });

  console.log("1. 后到的设备加到已有的 QTTH，接收单跟过来，不新开单");
  const er = await receiveEquipment({ actorCode: md.code, items: [{ assetCode: m2.code, fault: "no display" }] });
  const before = await orders();
  const r = await addMachinesToOrder({ no: o.no, actorCode: md.code, assetCodes: [m2.code.toLowerCase()] });
  const ev = await prisma.assetEvent.findFirstOrThrow({ where: { sourceDocNo: er.sourceDocNo!, asset: { code: m2.code } } });
  assert(r.added.join() === m2.code && r.adopted.includes(er.sourceDocNo!) && ev.serviceOrderId === o.id && (await on(o.no)).join() === [m1.code, m2.code].sort().join() && (await orders()) === before, "碳基员工加一台：挂上了，接收单归到这张单，业务单数量没变");
  assert((await prisma.document.findUniqueOrThrow({ where: { no: er.sourceDocNo! } })).serviceOrderId === o.id && (await prisma.auditLog.count({ where: { action: "ORDER_MACHINE_ADDED", target: o.no } })) === 1, "接收单的单据也挂到这张单上；有审计");
  const again = await addMachinesToOrder({ no: o.no, actorCode: md.code, assetCodes: [m2.code] });
  assert(again.added.length === 0 && (await on(o.no)).length === 2, "同一台再加一次：不重复");

  console.log("2. 硅基员工：接口加设备；收货时直接指定挂到已有的单");
  const t = await call(A, "add_machines_to_order", { no: o.no, assetCodes: [m3.code] });
  assert(t.result.ok && (await on(o.no)).includes(m3.code), "硅基员工用接口加了一台");
  const rb = await call(A, "receive_batch", { assetCodes: [m4.code], orderNo: o.no });
  const er4 = await prisma.assetEvent.findFirstOrThrow({ where: { asset: { code: m4.code }, type: "RECEIVED_WORKSHOP" } });
  assert(rb.result.ok && (await on(o.no)).includes(m4.code) && er4.serviceOrderId === o.id && (await orders()) === before, "收货时带上已有单号：开了接收单，设备挂到那张单，没有新开业务单");
  assert((await fails(() => call(B, "add_machines_to_order", { no: o.no, assetCodes: [m3.code] }))) === "AGENT_NOT_YOUR_ORDER", "别的硅基 KAM 不能动这张单");

  console.log("3. 拒绝的情况");
  assert((await fails(() => addMachinesToOrder({ no: o.no, actorCode: md.code, assetCodes: [other.code] }))) === "ASSET_OTHER_CUSTOMER", "别的客户的设备不能加");
  assert((await fails(() => addMachinesToOrder({ no: o.no, actorCode: md.code, assetCodes: [m5.code] }))) === "ASSET_ON_OPEN_ORDER", "已经挂在另一张未结业务单上的设备不能加");
  assert((await fails(() => addMachinesToOrder({ no: o.no, actorCode: md.code, assetCodes: ["ATH00000000"] }))) === "ASSET_NOT_FOUND" && (await fails(() => addMachinesToOrder({ no: "QTTH000000000", actorCode: md.code, assetCodes: [m1.code] }))) === "ORDER_NOT_FOUND" && (await fails(() => addMachinesToOrder({ no: o.no, actorCode: md.code, assetCodes: [] }))) === "ORDER_NEEDS_MACHINE", "不存在的设备、不存在的单、没给设备");
  const fin = await prisma.employee.findFirstOrThrow({ where: { role: "FINANCE", active: true } });
  const finExtra = (fin.extraRoles as string[] | null) ?? [];
  if (!finExtra.some((x) => ["MD", "SALES", "ENGINEER"].includes(x))) assert((await fails(() => addMachinesToOrder({ no: o.no, actorCode: fin.code, assetCodes: [m1.code] }))) === "NO_PERMISSION", "财务不能加设备");

  console.log("4. 开了发票之后不能再加");
  const m6 = await mk("6");
  const inv = await prisma.invoice.create({ data: { no: `TEST-IVTH9${stamp}01`, serviceOrderId: o2.id, currency: "THB", amountDue: 100, issuedAt: new Date() } as never });
  assert((await fails(() => addMachinesToOrder({ no: o2.no, actorCode: md.code, assetCodes: [m6.code] }))) === "ORDER_ALREADY_INVOICED", "有请款单的业务单不能再加设备");
  await prisma.invoice.update({ where: { id: inv.id }, data: { cancelledAt: new Date() } });
  const ok = await addMachinesToOrder({ no: o2.no, actorCode: md.code, assetCodes: [m6.code] });
  assert(ok.added.join() === m6.code, "请款单作废后又可以加");
  await prisma.serviceOrder.update({ where: { id: o2.id }, data: { status: "CLOSED" } });
  const m7 = await mk("7");
  assert((await fails(() => addMachinesToOrder({ no: o2.no, actorCode: md.code, assetCodes: [m7.code] }))) === "ORDER_CLOSED", "已关闭的业务单不能加");
  console.log("ADD-MACHINES OK");
}
main().catch((e) => { console.error(e); process.exit(1); }).finally(() => prisma.$disconnect());
