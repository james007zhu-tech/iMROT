/**
 * 芒果 (ESTH26000) against a real database (朱总 2026-12-12: "一本账" · "在符合规则的情况下就往前走" · "给 Agent 一个特殊编号
 * ESTH26000"): its file; a purchase order that keeps to the chosen quote is approved by 芒果 in its own name and the one
 * who asked gets a receipt; one above the quote stays for the MD with the reason on the MD's line; the MD's decision
 * closes that line with who did it; 芒果 never refuses; 付款方式 outside the rule holds the signature and stamp until the
 * MD lets them go.
 *   npx tsx scripts/dev/probe-agent.ts
 */
import { prisma } from "../../src/lib/db";
import { MANGO_CODE } from "../../src/lib/agent";
import { mango } from "../../src/server/mango";
import { runGuardrails, releaseTerms, poGuardFor, termsGuardFor } from "../../src/server/guardrails";
import { syncPerson, sweep } from "../../src/server/agent";
import { createServiceOrder } from "../../src/server/slm";
import { addSupplierQuote, askPoApproval, createPurchaseOrder, createSupplier, decidePurchaseOrder, selectSupplierQuote } from "../../src/server/purchasing";
import { sealState } from "../../src/server/seal";
import { allocateNumber } from "../../src/lib/numbering-db";
import { setQuoteLines } from "./_probe";

const assert = (c: unknown, m: string) => { if (!c) throw new Error(`AGENT FAIL: ${m}`); console.log("  ok  " + m); };
async function refused(f: () => Promise<unknown>, re: RegExp, m: string) {
  try { await f(); } catch (e) { assert(re.test((e as Error).message), `${m} (${(e as Error).message})`); return; }
  throw new Error(`AGENT FAIL: ${m} — was not refused`);
}
const PERSON = { id: true, code: true, role: true, extraRoles: true, approver: true, managerId: true, name: true, nameLocal: true } as const;

async function main() {
  process.env.AGENT = "on";
  const md = await prisma.employee.findFirstOrThrow({ where: { role: "MD", active: true }, select: PERSON });
  const entity = await prisma.legalEntity.findUniqueOrThrow({ where: { countryCode: "TH" } });
  const stamp = Date.now().toString().slice(-6);

  console.log("1. 芒果的档案");
  const [m1, m2] = [await mango(), await mango()];
  const file = await prisma.employee.findUniqueOrThrow({ where: { code: MANGO_CODE } });
  assert(m1.id === m2.id && file.kind === "SILICON" && !file.active && file.passwordHash === "!", `${MANGO_CODE}: silicon-based, one file, never signs in`);
  await refused(() => decidePurchaseOrder({ no: "POTH-NONE", actorCode: MANGO_CODE, approve: false, note: "x" }), /AGENT_APPROVES_ONLY/, "芒果 never refuses — a refusal is a person's");

  // a purchaser who asks, the MD who decides what 芒果 leaves
  const pur = await prisma.employee.findFirst({ where: { active: true, kind: "CARBON", entityId: entity.id, OR: [{ role: "PURCHASING" }, { extraRoles: { has: "PURCHASING" } }] }, select: PERSON })
    ?? await prisma.employee.create({ data: { code: `ECTH97${stamp.slice(-3)}`, name: "TEST probe purchaser", role: "PURCHASING", entityId: entity.id, email: `probe-pur-${stamp}@dcit.test`, passwordHash: "!" }, select: PERSON });

  console.log("2. 采购单与选定的报价一致 → 芒果批准，问的人收到回执");
  const customer = await prisma.$transaction(async (tx) => {
    const code = await allocateNumber(tx, { prefix: "C", createdByEmployeeCode: md.code, entityId: entity.id });
    return tx.customer.create({ data: { code, entityId: entity.id, name: `Agent Probe ${stamp} Co.`, taxId: `01055${Date.now().toString().slice(-8)}`, branchCode: "00000", paymentTermDays: 30 } });
  });
  const part = await prisma.part.create({ data: { binLocation: "T-01", sku: `AGT-${stamp}`, vendorPartNo: `AGT-${stamp}`, name: "Probe contactor 3P 40A", lastCost: 1000 } });
  const order = await createServiceOrder({ createdByEmployeeCode: md.code, customerId: customer.id, mode: "DOMESTIC_TRADE", replacesEquipment: false, requestLines: [{ sku: part.sku, description: part.name, qty: 4, unit: "pcs" }] });
  const inq = await prisma.purchaseInquiry.findFirstOrThrow({ where: { serviceOrderId: order.id } });
  const sup = await createSupplier({ actorCode: md.code, name: `Agent Probe Supplier ${stamp}`, country: "TH" } as Parameters<typeof createSupplier>[0]);
  await addSupplierQuote({ inquiryNo: inq.no, actorCode: pur.code, supplierId: sup.id, currency: "THB", lines: [{ lineNo: 1, description: part.name, qty: 4, unitPrice: 1000 }] });
  const quote = await prisma.supplierQuote.findFirstOrThrow({ where: { inquiryId: inq.id, supplierId: sup.id } });
  await selectSupplierQuote({ inquiryNo: inq.no, quoteId: quote.id, actorCode: pur.code });
  await setQuoteLines({ serviceOrderNo: order.no, actorCode: md.code, lines: [{ partSku: part.sku, description: part.name, qty: 4, unit: "pcs", unitPrice: 1600, unitCost: 1000 }] });
  assert((await prisma.serviceOrder.findUniqueOrThrow({ where: { id: order.id } })).marginApproval === "NOT_NEEDED", "the order's margin clears the trade floor");
  const po1 = await createPurchaseOrder({ actorCode: pur.code, supplierId: sup.id, inquiryNo: inq.no, serviceOrderNo: order.no, currency: "THB", lines: [{ partSku: part.sku, description: part.name, qty: 4, unit: "pcs", unitPrice: 1000 }] });
  assert((await poGuardFor(po1.no)).length === 0, `${po1.no} keeps to the chosen quote: nothing holds it`);
  await askPoApproval({ no: po1.no, actorCode: pur.code });
  const acts = await runGuardrails();
  const a1 = await prisma.purchaseOrder.findUniqueOrThrow({ where: { no: po1.no } });
  assert(acts.some((a) => a.no === po1.no && a.approved) && a1.approvedAt && a1.approvedBy === MANGO_CODE, `${po1.no} approved by ${a1.approvedBy}, nobody clicked`);
  const row = await prisma.auditLog.findFirst({ where: { target: po1.no, action: "PO_APPROVED" }, include: { actor: { select: { code: true } } } });
  assert(row?.actor.code === MANGO_CODE && /芒果按规则批准/.test(String((row.detail as { note?: string } | null)?.note)), "the audit log says 芒果 did it, and by which rule");

  console.log("3. 高于报价 → 留给朱总，朱总那一行写着原因");
  const po2 = await createPurchaseOrder({ actorCode: pur.code, supplierId: sup.id, inquiryNo: inq.no, serviceOrderNo: order.no, currency: "THB", allowRepeat: true, lines: [{ partSku: part.sku, description: part.name, qty: 4, unit: "pcs", unitPrice: 1100 }] });
  await askPoApproval({ no: po2.no, actorCode: pur.code });
  await runGuardrails();
  assert(!(await prisma.purchaseOrder.findUniqueOrThrow({ where: { no: po2.no } })).approvedAt, `${po2.no} 10 % above the quote is not approved by 芒果`);
  await syncPerson(md);
  const line = await prisma.duty.findFirst({ where: { employeeId: md.id, key: `poApprove:${po2.no}`, closedAt: null } });
  const why = (line?.why ?? []) as { k: string; v?: string }[];
  assert(line && line.lane === "ACT" && why.some((w) => w.k === "hold" && /^overQuote:10/.test(w.v ?? "")), `the MD's line for ${po2.no}: one tap, held because "overQuote:${why.find((w) => w.k === "hold")?.v?.split(":")[1]}"`);
  const open = await prisma.duty.findMany({ where: { employeeId: md.id, closedAt: null }, orderBy: [{ score: "desc" }], select: { score: true } });
  assert(open.every((d, i) => i === 0 || open[i - 1].score >= d.score), `the MD's ${open.length} open lines stand best first`);

  console.log("4. 朱总批了 → 那一行关掉，写着谁办的；问的人收到回执");
  await decidePurchaseOrder({ no: po2.no, actorCode: md.code, approve: true, note: "probe: price agreed" });
  await syncPerson(md);
  const closed = await prisma.duty.findUniqueOrThrow({ where: { id: line!.id } });
  assert(closed.closedAt && closed.closedHow === "PO_APPROVED" && closed.closedBy, `closed: ${closed.closedHow} by ${closed.closedBy}`);
  await sweep();
  const receipts = await prisma.duty.findMany({ where: { employeeId: pur.id, kind: "rcpt_poApproved", ref: { in: [po1.no, po2.no] } } });
  assert(pur.code === md.code || (receipts.length === 2 && receipts.some((r) => r.who === "芒果") && receipts.every((r) => r.lane === "KNOW")), `the purchaser heard of both (${receipts.map((r) => `${r.ref} ← ${r.who}`).join(", ")})`);

  console.log("5. 付款方式超出规则 → 签章等朱总放行");
  await prisma.serviceOrder.update({ where: { id: order.id }, data: { tradeTerms: { paymentDays: 60 } } }); // the quote's own days, as an export order carries them
  const off = await termsGuardFor(order.id);
  assert(off.includes("longer:60:30"), `60 days against the customer's 30: ${off.join(" ")}`);
  const qt = await prisma.document.findFirstOrThrow({ where: { serviceOrderId: order.id, type: "QT" } });
  const held = await sealState(qt.no);
  assert(!held.ok && held.reason === "SEAL_WAITS_TERMS", `${qt.no}: no signature and stamp yet (${held.ok ? "" : held.reason})`);
  await syncPerson(md);
  assert(await prisma.duty.findFirst({ where: { employeeId: md.id, key: `termsRelease:${order.no}`, closedAt: null } }), "the MD has a line to let these terms go");
  await refused(() => releaseTerms({ no: order.no, actorCode: pur.code }), /MD_ONLY/, "only the MD lets terms go");
  await releaseTerms({ no: order.no, actorCode: md.code, note: "probe: long-standing customer" });
  const after = await sealState(qt.no);
  assert(after.ok || after.reason !== "SEAL_WAITS_TERMS", `released: the terms hold it no longer (${after.ok ? "sealable" : after.reason})`);
  await syncPerson(md);
  assert(!(await prisma.duty.findFirst({ where: { employeeId: md.id, key: `termsRelease:${order.no}`, closedAt: null } })), "and the MD's line is closed");

  await prisma.serviceOrder.update({ where: { id: order.id }, data: { status: "CANCELLED" } });
  console.log("AGENT OK");
}

main().catch((e) => { console.error(e); process.exitCode = 1; }).finally(() => prisma.$disconnect());
