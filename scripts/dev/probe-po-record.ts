/**
 * PO 留痕 against a real database (朱总 2026-12-30): the customer's PO goes on file whether or not the order may start;
 * recording it starts nothing and passes no gate; a confirmed order takes the formal PO as a 补录.
 *   npx tsx scripts/dev/probe-po-record.ts
 */
import { prisma } from "../../src/lib/db";
import { allocateNumber } from "../../src/lib/numbering-db";
import { callTool } from "../../src/server/agent-api";
import { poOnFile, recordCustomerPo } from "../../src/server/po-record";
import { confirmCustomerPo, createServiceOrder, poLinesFromQuote } from "../../src/server/slm";
import { setQuoteLines } from "./_probe";

const assert = (c: unknown, m: string) => { if (!c) throw new Error(`PO-RECORD FAIL: ${m}`); console.log("  ok  " + m); };
const fails = async (f: () => Promise<unknown>) => f().then(() => "ran", (e) => (e as Error).message);

async function main() {
  const md = await prisma.employee.findFirstOrThrow({ where: { role: "MD", active: true }, orderBy: { code: "asc" } });
  const eng = await prisma.employee.findFirstOrThrow({ where: { role: "ENGINEER", active: true, kind: "CARBON" } });
  const stamp = Date.now().toString().slice(-7);
  const c = await prisma.$transaction(async (tx) => tx.customer.create({ data: { code: await allocateNumber(tx, { prefix: "C", createdByEmployeeCode: md.code, entityId: md.entityId }), entityId: md.entityId, name: `Probe PO ${stamp} Co., Ltd.` } }));
  const part = await prisma.part.create({ data: { binLocation: "T-01", sku: `PO-${stamp}`, vendorPartNo: `PO-${stamp}`, name: "Bearing 6205" } });
  const file = (n: string) => ({ name: `${n}.pdf`, url: `/api/uploads/po-${stamp}-${n}.pdf` });

  console.log("1. a stamped PO arrives for an order that may not start yet");
  const o = await createServiceOrder({ createdByEmployeeCode: md.code, customerId: c.id, mode: "DOMESTIC_TRADE", requestLines: [{ sku: part.sku, qty: 4, unit: "pcs" }] });
  await setQuoteLines({ serviceOrderNo: o.no, actorCode: md.code, lines: [{ partSku: part.sku, description: "Bearing 6205", qty: 4, unit: "pcs", unitPrice: 300 }] });
  const before = await prisma.serviceOrder.findUniqueOrThrow({ where: { no: o.no } });
  const lines = await poLinesFromQuote(o.no);
  const refused = await fails(() => confirmCustomerPo({ no: o.no, actorCode: md.code, customerRef: `213CGDD${stamp}`, poLines: lines }));
  assert(refused !== "ran", `confirming is refused as before (${refused.slice(0, 40)})`);
  assert((await fails(() => recordCustomerPo({ no: o.no, actorCode: eng.code, customerRef: "X" }))) === "NO_PERMISSION", "an engineer may not put a PO on file");
  assert((await fails(() => recordCustomerPo({ no: o.no, actorCode: md.code }))) === "PO_NUMBER_OR_FILE_REQUIRED", "a PO needs its number or its original");
  assert((await fails(() => recordCustomerPo({ no: o.no, actorCode: md.code, customerRef: "X", dueOn: "next week" }))).startsWith("PO_DUE_DATE_BAD"), "a delivery date that is not a date is refused");
  const r = await recordCustomerPo({ no: o.no, actorCode: md.code, customerRef: ` 213CGDD${stamp} `, dueOn: "2027-01-15", attachments: [file("stamped")], note: "stamped original" });
  const after = await prisma.serviceOrder.findUniqueOrThrow({ where: { no: o.no } });
  assert(r.recorded === "ON_FILE" && after.customerRef === `213CGDD${stamp}` && !!after.poReceivedAt && after.poDueOn?.toISOString() === "2027-01-14T17:00:00.000Z", "the PO is on file: number verbatim, received now, due 15 Jan (Bangkok)");
  assert(r.files.length === 1 && r.files[0].kind === "PO", "its original is kept with the order");
  assert(after.status === before.status && after.poLines == null && after.marginApproval === before.marginApproval, `nothing started, no gate passed: status ${after.status}, margin ${after.marginApproval}`);
  assert(r.blockedBy.length > 0 && r.blockedBy.some((b) => b.startsWith("REPLACE_UNANSWERED") || b.startsWith("QUOTE_COST")), `the answer says what stands between the PO and the work (${r.blockedBy.join(" | ")})`);
  assert((await fails(() => confirmCustomerPo({ no: o.no, actorCode: md.code, poLines: lines }))) !== "ran", "the order still cannot be confirmed: the gates stand");
  assert((await prisma.auditLog.count({ where: { action: "PO_ON_FILE", target: o.no } })) === 1, "written in the audit log");
  const again = await recordCustomerPo({ no: o.no, actorCode: md.code, attachments: [file("stamped"), file("page2")] });
  assert(again.files.length === 2 && again.customerRef === `213CGDD${stamp}`, "a second page is added; the same file is not kept twice; the number stays");

  console.log("2. the gates are cleared: the order is confirmed as usual, with the PO already on file");
  await setQuoteLines({ serviceOrderNo: o.no, actorCode: md.code, lines: [{ partSku: part.sku, description: "Bearing 6205", qty: 4, unit: "pcs", unitPrice: 300, unitCost: 150 }] });
  await prisma.serviceOrder.update({ where: { no: o.no }, data: { replacesEquipment: false, status: "QUOTE_PENDING", quoteSentAt: new Date() } });
  assert((await poOnFile(o.no))!.blockedBy.length === 0, "nothing blocks any more");
  const started = await confirmCustomerPo({ no: o.no, actorCode: md.code, poLines: await poLinesFromQuote(o.no) });
  assert(started.status === "IN_PROGRESS" && started.customerRef === `213CGDD${stamp}`, "confirmed and started; the number put on file is the order's PO number");

  console.log("3. 补录: a formal PO arrives for an order that is already confirmed");
  assert((await fails(() => confirmCustomerPo({ no: o.no, actorCode: md.code, customerRef: "NEW", poLines: lines }))).startsWith("PO_ALREADY_CONFIRMED"), "confirming again is refused as before");
  const sup = await recordCustomerPo({ no: o.no, actorCode: md.code, customerRef: `PO-FORMAL-${stamp}`, attachments: [file("formal")] });
  const o3 = await prisma.serviceOrder.findUniqueOrThrow({ where: { no: o.no } });
  assert(sup.recorded === "SUPPLEMENTED" && sup.replaced === `213CGDD${stamp}` && o3.customerRef === `PO-FORMAL-${stamp}` && o3.status === "IN_PROGRESS", "the formal number is added, the old one is answered as replaced, the order stays where it is");
  const log = await prisma.auditLog.findFirstOrThrow({ where: { action: "PO_SUPPLEMENTED", target: o.no } });
  assert((log.detail as { before?: string }).before === `213CGDD${stamp}`, "the number that stood before is kept in the audit log");

  console.log("4. through the Agent API");
  const who = { id: md.id, code: md.code, role: md.role, name: md.name } as Parameters<typeof callTool>[0];
  const t = (await callTool(who, "record_customer_po", { no: o.no, dueOn: "2027-02-01", attachments: [file("agent")] })) as { result: { recorded: string; started: boolean; dueOn: string; files: unknown[] } };
  assert(t.result.recorded === "SUPPLEMENTED" && t.result.started === false && t.result.dueOn === "2027-02-01", `the tool answers what is on file and that nothing was started (due ${t.result.dueOn})`);

  console.log("4b. the customer's four numbers: written and corrected with a trail");
  const { setCustomerNumbers } = await import("../../src/server/corrections");
  assert((await fails(() => setCustomerNumbers({ no: o.no, actorCode: eng.code, srmNo: "S1" }))) === "NO_PERMISSION", "an engineer may not");
  assert((await fails(() => setCustomerNumbers({ no: o.no, actorCode: md.code, rfqNo: "待补" }))).startsWith("CUSTOMER_NO_PLACEHOLDER"), "a placeholder is not a number");
  const n1 = await setCustomerNumbers({ no: o.no, actorCode: md.code, prNo: ` CGSQ${stamp} `, rfqNo: `XJ${stamp}`, srmNo: `SRM-${stamp}` });
  assert(n1.prNo === `CGSQ${stamp}` && n1.rfqNo === `XJ${stamp}` && n1.srmNo === `SRM-${stamp}` && n1.poNo === `PO-FORMAL-${stamp}`, "request, inquiry and SRM numbers are on the order; the PO number is untouched");
  const n2 = (await callTool(who, "set_customer_numbers", { no: o.no, rfqNo: `XJ${stamp}-B`, srmNo: "" })) as { result: { rfqNo: string; srmNo: string | null; prNo: string; changed: Record<string, { from: string | null; to: string | null }> } };
  assert(n2.result.rfqNo === `XJ${stamp}-B` && n2.result.srmNo === null && n2.result.prNo === `CGSQ${stamp}` && n2.result.changed.rfqNo.from === `XJ${stamp}`, "one is corrected, one cleared, the rest stays; the answer says what stood before");
  assert((await prisma.auditLog.count({ where: { action: "ORDER_CUSTOMER_NUMBERS_SET", target: o.no } })) === 2, "both changes are in the audit log");

  console.log("5. a closed order takes nothing");
  await prisma.serviceOrder.update({ where: { no: o.no }, data: { status: "CANCELLED" } });
  assert((await fails(() => recordCustomerPo({ no: o.no, actorCode: md.code, customerRef: "LATE" }))).startsWith("ORDER_CLOSED"), "refused");
  console.log("PO-RECORD OK");
}
main().catch((e) => { console.error(e.message ?? e); process.exitCode = 1; }).finally(() => prisma.$disconnect());
