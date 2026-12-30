/**
 * 重复单留痕作废 against a real database (朱总 2026-12-30, ruling C): Sales asks, the MD decides; voided is CANCELLED with
 * its number, reason and pointer kept; never an order that went as far as a supplier, a delivery, an invoice or money.
 *   npx tsx scripts/dev/probe-order-void.ts
 */
import { prisma } from "../../src/lib/db";
import { allocateNumber } from "../../src/lib/numbering-db";
import { callTool } from "../../src/server/agent-api";
import { onboardAsset } from "../../src/server/alm";
import { openSteps, forgetFlow } from "../../src/server/flow";
import { noticesFor } from "../../src/server/notify";
import { askVoidOrder, decideVoidOrder, voidBlocks } from "../../src/server/order-void";
import { createServiceOrder } from "../../src/server/slm";

const assert = (c: unknown, m: string) => { if (!c) throw new Error(`ORDER-VOID FAIL: ${m}`); console.log("  ok  " + m); };
const fails = async (f: () => Promise<unknown>) => f().then(() => "ran", (e) => (e as Error).message);

async function main() {
  const md = await prisma.employee.findFirstOrThrow({ where: { role: "MD", active: true }, orderBy: { code: "asc" } });
  const sales = await prisma.employee.findFirstOrThrow({ where: { role: "SALES", active: true, kind: "CARBON" } });
  const eng = await prisma.employee.findFirstOrThrow({ where: { role: "ENGINEER", active: true, kind: "CARBON" } });
  const stamp = Date.now().toString().slice(-7);
  const mk = async (n: string) => prisma.$transaction(async (tx) => tx.customer.create({ data: { code: await allocateNumber(tx, { prefix: "C", createdByEmployeeCode: md.code, entityId: md.entityId }), entityId: md.entityId, name: `Probe Void ${stamp} ${n} Co., Ltd.`, salesId: sales.id } }));
  const c = await mk("A"), other = await mk("B");
  const order = async (customerId: string, n: number) => { const m = await onboardAsset({ createdByEmployeeCode: md.code, type: "VFD", serialNumber: `PV${stamp}-${n}`, customerId }); return createServiceOrder({ createdByEmployeeCode: md.code, customerId, mode: "REPAIR", assetCodes: [m.code], reportedSymptom: "trips on start" } as Parameters<typeof createServiceOrder>[0]); };
  const kept = await order(c.id, 1), dup = await order(c.id, 2), dup2 = await order(c.id, 3), foreign = await order(other.id, 4);

  console.log("1. Sales asks; nothing changes until the MD decides");
  assert((await fails(() => askVoidOrder({ no: dup.no, actorCode: eng.code, reason: "entered twice" }))) === "NO_PERMISSION", "an engineer may not ask");
  assert((await fails(() => askVoidOrder({ no: dup.no, actorCode: sales.code, reason: " " }))) === "ORDER_VOID_REASON_REQUIRED", "the reason is required");
  assert((await fails(() => askVoidOrder({ no: dup.no, actorCode: sales.code, reason: "entered twice", duplicateOf: foreign.no }))).startsWith("ORDER_VOID_KEPT_OTHER_CUSTOMER"), "the kept order must be the same customer's");
  assert((await fails(() => askVoidOrder({ no: dup.no, actorCode: sales.code, reason: "entered twice", duplicateOf: dup.no }))).startsWith("ORDER_VOID_KEPT_UNKNOWN"), "an order is not a duplicate of itself");
  const a = await askVoidOrder({ no: dup.no, actorCode: sales.code, reason: "entered twice from the same e-mail", duplicateOf: kept.no });
  let o = await prisma.serviceOrder.findUniqueOrThrow({ where: { no: dup.no } });
  assert(a.state === "ASKED" && o.status === "RECEIVED" && !o.voidedAt && (o.voidAsk as { by?: string }).by === sales.code, "asked: the order stands as it was, the ask is on it");
  assert((await noticesFor(md, new Date(), { all: true })).some((n) => n.kind === "voidAsk" && n.ref === dup.no), "the MD is told");
  assert((await fails(() => decideVoidOrder({ no: dup.no, actorCode: sales.code, approve: true }))) === "ORDER_VOID_MD_ONLY", "Sales cannot approve its own ask");

  console.log("2. the MD approves: cancelled, kept, pointing at the order that stays");
  const d = await decideVoidOrder({ no: dup.no, actorCode: md.code, approve: true });
  o = await prisma.serviceOrder.findUniqueOrThrow({ where: { no: dup.no } });
  assert(d.state === "VOIDED" && o.status === "CANCELLED" && !!o.voidedAt && o.duplicateOfNo === kept.no && o.voidReason === "entered twice from the same e-mail", "voided: CANCELLED, with the reason and the pointer");
  assert((await prisma.serviceOrder.count({ where: { no: dup.no } })) === 1 && (await prisma.auditLog.count({ where: { action: "ORDER_VOIDED", target: dup.no } })) === 1, "the order and its number are still there; the audit log has it");
  forgetFlow();
  const rows = await openSteps();
  assert(!rows.some((r) => r.no === dup.no) && rows.some((r) => r.no === kept.no), "it has left the open work; the kept order is still on the board");
  assert(!(await noticesFor(md, new Date(), { all: true })).some((n) => n.kind === "voidAsk" && n.ref === dup.no), "the MD's notice is gone");
  assert((await fails(() => askVoidOrder({ no: dup.no, actorCode: sales.code, reason: "again please" }))).startsWith("ORDER_VOID_BLOCKED:ALREADY_CANCELLED"), "a voided order is not voided twice");
  assert((await fails(() => askVoidOrder({ no: dup2.no, actorCode: sales.code, reason: "duplicate", duplicateOf: dup.no }))).startsWith("ORDER_VOID_KEPT_CANCELLED"), "a cancelled order cannot be the one kept");

  console.log("3. the MD refuses; the MD's own ask is carried out at once; a 硅基员工 asks through the API");
  await askVoidOrder({ no: dup2.no, actorCode: sales.code, reason: "looks like a duplicate" });
  assert((await decideVoidOrder({ no: dup2.no, actorCode: md.code, approve: false })).state === "REFUSED" && (await prisma.serviceOrder.findUniqueOrThrow({ where: { no: dup2.no } })).voidAsk == null, "refused: the ask is taken off, the order goes on");
  const who = { id: sales.id, code: sales.code, role: sales.role, name: sales.name } as Parameters<typeof callTool>[0];
  const t = (await callTool(who, "ask_void_order", { no: dup2.no, reason: "confirmed duplicate with the customer", duplicateOf: kept.no })) as { result: { state: string } };
  assert(t.result.state === "ASKED", "the tool asks; nothing is voided by a bot");
  assert((await askVoidOrder({ no: dup2.no, actorCode: md.code, reason: "confirmed duplicate", duplicateOf: kept.no })).state === "VOIDED", "the MD's own ask is carried out at once");

  console.log("4. an order that went further is not voided");
  await prisma.purchaseOrder.create({ data: { no: `TEST-POTH${stamp}`, entityId: md.entityId, kind: "PARTS", status: "SENT", supplierId: (await prisma.supplier.findFirstOrThrow()).id, serviceOrderId: (await prisma.serviceOrder.findUniqueOrThrow({ where: { no: foreign.no } })).id, createdById: md.id, lines: [], subtotal: 0, vatRate: 7, vatAmount: 0, total: 0 } as never });
  const f = await prisma.serviceOrder.findUniqueOrThrow({ where: { no: foreign.no } });
  assert((await voidBlocks(f)).join() === "PO_WITH_SUPPLIER" && (await fails(() => askVoidOrder({ no: foreign.no, actorCode: md.code, reason: "wrong customer" }))) === "ORDER_VOID_BLOCKED:PO_WITH_SUPPLIER", "a purchase order with a supplier blocks the void — even for the MD");
  await prisma.purchaseOrder.delete({ where: { no: `TEST-POTH${stamp}` } });
  console.log("ORDER-VOID OK");
}
main().catch((e) => { console.error(e.message ?? e); process.exitCode = 1; }).finally(() => prisma.$disconnect());
