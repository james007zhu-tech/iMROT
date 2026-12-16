/**
 * 谁来修 (朱总 2026-12-16) against a real database:
 *  1. a repair opened without a mode (the portal, an API call) gets the suggested mode — a motor goes to a partner — and
 *     stays open: the quote does not go out until a person confirms who repairs it
 *  2. 维修 → 合作维修 on the same order before the quote: same number, reason required, open parts inquiries cancelled
 *  3. after the quote went out only the MD changes it; an earlier margin approval no longer stands
 *  4. 合作维修 → 维修 refused while a purchase order to the partner stands; refused once an invoice stands
 *   npx tsx scripts/dev/probe-repair-mode.ts
 */
import { prisma } from "../../src/lib/db";
import { onboardAsset } from "../../src/server/alm";
import { createServiceOrder } from "../../src/server/slm";
import { setQuoteLines as realSetQuoteLines } from "../../src/server/slm-docs";
import { createEmployee } from "../../src/server/opd";
import { allocateNumber } from "../../src/lib/numbering-db";
import { modeChangeState, repairModeHint, setRepairMode } from "../../src/server/repair-mode";

const assert = (c: unknown, m: string) => { if (!c) throw new Error(`MODE FAIL: ${m}`); console.log("  ok  " + m); };
const refused = async (fn: () => Promise<unknown>, re: RegExp, m: string) => { try { await fn(); assert(false, m); } catch (e) { assert(re.test((e as Error).message), `${m} (${(e as Error).message.split("\n")[0].slice(0, 90)})`); } };

async function main() {
  const md = await prisma.employee.findUniqueOrThrow({ where: { code: "ECTH26001" } });
  const entity = await prisma.legalEntity.findUniqueOrThrow({ where: { countryCode: "TH" } });
  const stamp = Date.now().toString().slice(-6);
  const sales = await createEmployee({ actorCode: md.code, entityCode: "DCiT", name: `Mode Probe Sales ${stamp}`, role: "SALES", email: `mode${stamp}@dcit.test`, password: "probe123" });
  const customer = await prisma.$transaction(async (tx) => {
    const code = await allocateNumber(tx, { prefix: "C", createdByEmployeeCode: md.code, entityId: entity.id });
    return tx.customer.create({ data: { code, entityId: entity.id, name: `Mode Probe ${stamp}`, taxId: `01055${Date.now().toString().slice(-8)}`, branchCode: "00000", paymentTermDays: 30, salesId: sales.id } });
  });
  const model = await prisma.model.findFirstOrThrow();
  const motor = await onboardAsset({ createdByEmployeeCode: md.code, type: "MOTOR", serialNumber: `MODE-M-${stamp}`, customerId: customer.id, origin: "TAKEOVER" });
  const vfd = await onboardAsset({ createdByEmployeeCode: md.code, type: "VFD", serialNumber: `MODE-V-${stamp}`, modelId: model.id, customerId: customer.id, origin: "TAKEOVER" });
  const line = (code: string) => [{ assetCode: code, description: "Repair", descriptionLocal: "ซ่อม", qty: 1, unitPrice: 10000, unitCost: 6000 }];

  console.log("1. 没写模式的报修：按依据填，等人确认");
  const h = await repairModeHint({ assetIds: [motor.id], symptom: "电机线圈烧毁" });
  assert(h.suggest === "PARTNER_REPAIR" && h.strong, `a burnt motor: suggested ${h.suggest}, strong`);
  const p = await createServiceOrder({ createdByEmployeeCode: md.code, customerId: customer.id, assetCodes: [motor.code], kind: "REPAIR", reportedSymptom: "电机线圈烧毁" });
  let row = await prisma.serviceOrder.findUniqueOrThrow({ where: { id: p.id } });
  assert(row.mode === "PARTNER_REPAIR" && row.modeSetAt === null, `${p.no} opened as PARTNER_REPAIR, not confirmed`);
  await refused(() => realSetQuoteLines({ serviceOrderNo: p.no, actorCode: md.code, lines: line(motor.code) }), /MODE_NOT_SET/, "the quote does not go out before someone confirms");
  const held = await realSetQuoteLines({ serviceOrderNo: p.no, actorCode: md.code, lines: line(motor.code), hold: true });
  assert(held, "a draft (hold) can still be saved");
  let st = await modeChangeState(p.no, sales);
  assert(st.unset && st.mayConfirm, "the order page asks: 谁来修还没确认");
  await setRepairMode({ no: p.no, actorCode: sales.code, mode: "PARTNER_REPAIR" });
  row = await prisma.serviceOrder.findUniqueOrThrow({ where: { id: p.id } });
  assert(!!row.modeSetAt && row.modeSetBy === sales.code, "confirmed by sales, no reason needed");
  await refused(() => setRepairMode({ no: p.no, actorCode: sales.code, mode: "PARTNER_REPAIR" }), /MODE_SAME/, "confirming twice is refused");

  console.log("2. 维修 → 合作维修，同一张单，报价之前");
  const r = await createServiceOrder({ createdByEmployeeCode: md.code, customerId: customer.id, assetCodes: [vfd.code], mode: "REPAIR", kind: "REPAIR", reportedSymptom: "OC fault" });
  row = await prisma.serviceOrder.findUniqueOrThrow({ where: { id: r.id } });
  assert(row.mode === "REPAIR" && row.modeSetBy === md.code, `${r.no} REPAIR, chosen by a person`);
  const inq = await prisma.$transaction(async (tx) => {
    const no = await allocateNumber(tx, { prefix: "PR", createdByEmployeeCode: md.code, entityId: entity.id });
    return tx.purchaseInquiry.create({ data: { no, entityId: entity.id, serviceOrderId: r.id, requestedById: md.id, kind: "PARTS", lines: [{ lineNo: 1, description: "IGBT", qty: 1, unit: "pcs" }] } });
  });
  st = await modeChangeState(r.no, sales);
  assert(st.mayChange && !st.mdOnly && st.dropping.includes(inq.no), `sales may change it; ${inq.no} would be cancelled`);
  await refused(() => setRepairMode({ no: r.no, actorCode: sales.code, mode: "PARTNER_REPAIR", reason: "  " }), /MODE_REASON_REQUIRED/, "a change needs a reason");
  const ch = await setRepairMode({ no: r.no, actorCode: sales.code, mode: "PARTNER_REPAIR", reason: "probe: inspection says partner work" });
  row = await prisma.serviceOrder.findUniqueOrThrow({ where: { id: r.id } });
  const inqNow = await prisma.purchaseInquiry.findUniqueOrThrow({ where: { id: inq.id } });
  assert(ch.changed && row.no === r.no && row.mode === "PARTNER_REPAIR" && row.partnerReason?.startsWith("probe"), "same order, now PARTNER_REPAIR with the reason as partner reason");
  assert(inqNow.status === "CANCELLED", `${inq.no} cancelled, not deleted`);
  assert(!!(await prisma.auditLog.findFirst({ where: { action: "ORDER_MODE_CHANGED", target: r.no } })), "audited");
  await setRepairMode({ no: r.no, actorCode: sales.code, mode: "REPAIR", reason: "probe: back to our bench" });
  row = await prisma.serviceOrder.findUniqueOrThrow({ where: { id: r.id } });
  assert(row.mode === "REPAIR" && row.partnerReason === null, "and back to REPAIR");

  console.log("3. 报价发出之后：只有 MD 能改，之前的毛利批复作废");
  await realSetQuoteLines({ serviceOrderNo: r.no, actorCode: md.code, lines: [{ assetCode: vfd.code, description: "Repair", descriptionLocal: "ซ่อม", qty: 1, unitPrice: 10000, unitCost: 6000 }] });
  row = await prisma.serviceOrder.findUniqueOrThrow({ where: { id: r.id } });
  assert(row.status === "QUOTE_PENDING" && !!row.quoteSentAt && row.marginApproval === "PENDING", `quote out at 40 % margin under the 50 % floor: ${row.marginApproval}`);
  await prisma.serviceOrder.update({ where: { id: r.id }, data: { marginApproval: "APPROVED", marginApprovedById: md.id, marginApprovedAt: new Date() } });
  await refused(() => setRepairMode({ no: r.no, actorCode: sales.code, mode: "PARTNER_REPAIR", reason: "late" }), /MODE_MD_AFTER_QUOTE/, "sales may not change it after the quote went out");
  const m = await setRepairMode({ no: r.no, actorCode: md.code, mode: "PARTNER_REPAIR", reason: "probe: MD at margin approval" });
  row = await prisma.serviceOrder.findUniqueOrThrow({ where: { id: r.id } });
  assert(m.changed && row.mode === "PARTNER_REPAIR" && row.marginApproval === "NOT_NEEDED" && !row.marginApprovedById, `the MD changed it; 40 % now clears the 33 % floor: ${row.marginApproval}`);
  await setRepairMode({ no: r.no, actorCode: md.code, mode: "REPAIR", reason: "probe: back" });
  row = await prisma.serviceOrder.findUniqueOrThrow({ where: { id: r.id } });
  assert(row.marginApproval === "PENDING", "back to REPAIR: under the floor again, waits for the MD");

  console.log("4. 不能再改的时候");
  await setRepairMode({ no: r.no, actorCode: md.code, mode: "PARTNER_REPAIR", reason: "probe" });
  const sup = await prisma.supplier.findFirst();
  if (sup) {
    const po = await prisma.$transaction(async (tx) => {
      const no = await allocateNumber(tx, { prefix: "PO", createdByEmployeeCode: md.code, entityId: entity.id });
      return tx.purchaseOrder.create({ data: { no, entityId: entity.id, supplierId: sup.id, serviceOrderId: r.id, kind: "SUBCONTRACT", createdById: md.id, lines: [], subtotal: 0, vatRate: 0.07, vatAmount: 0, total: 0 } as never });
    }).catch((e) => { console.log(`  (skipped the PO case: ${(e as Error).message.split("\n").slice(-1)[0].slice(0, 100)})`); return null; });
    if (po) {
      await refused(() => setRepairMode({ no: r.no, actorCode: md.code, mode: "REPAIR", reason: "probe" }), /MODE_PARTNER_PO/, "a PO to the partner stands: cancel it first");
      await prisma.purchaseOrder.update({ where: { id: po.id }, data: { status: "CANCELLED" } });
    }
  }
  await prisma.serviceOrder.update({ where: { id: r.id }, data: { status: "INVOICED" } });
  await refused(() => setRepairMode({ no: r.no, actorCode: md.code, mode: "REPAIR", reason: "probe" }), /MODE_AFTER_INVOICE/, "invoiced: the mode stays");
  console.log("REPAIR-MODE PROBE PASSED");
}
main().then(() => process.exit(0)).catch((e) => { console.error(e); process.exit(1); });
