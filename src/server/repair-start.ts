/**
 * 流程简化 第 5 步 (开发说明 §5.1, 朱总 2026-12-19) — our own repair, after the customer accepted:
 *   · the RPTH is opened by the system, one a machine, with what the INTH already says (number reserved, not started);
 *   · the parts the INTH asked for are checked against the store: issued / in stock / short — and where a short part
 *     stands on its way in (the engineer confirms the list → PRTH → purchasing → POTH → the MD → arrival);
 *   · 开始维修 only when every part is in hand;
 *   · the engineer finishing the report (the final-test video is on it) is the signature: the DNTH and the IVTH are
 *     written by the system and go with the machine. The tax invoice stays finance's (已定规则).
 */
import type { Prisma } from "@prisma/client";
import { prisma } from "@/lib/db";
import { hasRole } from "@/lib/caps";
import { audit } from "@/server/audit";
import { allocateNumber } from "@/lib/numbering-db";
import { findPart, stockOnHand } from "@/server/scm";

type Need = { kind: string; partSku?: string; description: string; qty: number; unit?: string };
export type MaterialRow = { assetCode: string; sku?: string; description: string; qty: number; unit: string; issued: number; onHand: number; state: "ISSUED" | "IN_STOCK" | "SHORT" | "NO_SKU" };
/** where the short parts stand: CONFIRM (the engineer has not sent the list yet) → INQUIRY → TO_ORDER → MD_APPROVE → ARRIVING */
export type ShortStage = "CONFIRM" | "INQUIRY" | "TO_ORDER" | "MD_APPROVE" | "ARRIVING";

/** The parts of the order's issued INTHs against the store. `ready` = nothing a part number can be checked for is missing. */
export async function materialsOf(orderNo: string): Promise<{ rows: MaterialRow[]; ready: boolean; short: MaterialRow[]; stage: ShortStage | null; ref: string | null }> {
  const o = await prisma.serviceOrder.findUniqueOrThrow({ where: { no: orderNo }, select: { id: true,
    inspections: { where: { draft: false }, orderBy: { no: "asc" }, select: { no: true, needs: true, asset: { select: { code: true } } } },
    inquiries: { where: { kind: "PARTS", status: { not: "CANCELLED" } }, orderBy: { createdAt: "desc" }, select: { no: true, status: true } },
    purchaseOrders: { where: { kind: "PARTS", status: { not: "CANCELLED" } }, orderBy: { createdAt: "desc" }, select: { no: true, status: true, approvalAskedAt: true, approvedAt: true } } } });
  const standing = new Set((await prisma.document.findMany({ where: { no: { in: o.inspections.map((x) => x.no) }, voidedAt: null }, select: { no: true } })).map((x) => x.no));
  const rows: MaterialRow[] = [];
  const left = new Map<string, number>(); // what each part still has to give: issued to this order + on hand, shared by its rows
  for (const insp of o.inspections) {
    if (!standing.has(insp.no)) continue;
    for (const n of ((insp.needs as Need[] | null) ?? []).filter((x) => x.kind === "PART")) {
      const part = n.partSku ? await findPart(n.partSku).catch(() => null) : null;
      if (!part) { rows.push({ assetCode: insp.asset.code, sku: n.partSku || undefined, description: n.description, qty: Number(n.qty), unit: n.unit ?? "pcs", issued: 0, onHand: 0, state: "NO_SKU" }); continue; }
      if (!left.has(part.sku)) {
        const out = await prisma.stockMovement.aggregate({ _sum: { qty: true }, where: { partId: part.id, direction: "OUT", serviceOrderId: o.id, reversedBy: null, reversalOf: null } });
        left.set(`${part.sku}|issued`, Number(out._sum.qty ?? 0)); left.set(part.sku, await stockOnHand(part.sku));
      }
      const want = Number(n.qty), issued = Math.min(want, left.get(`${part.sku}|issued`) ?? 0);
      left.set(`${part.sku}|issued`, (left.get(`${part.sku}|issued`) ?? 0) - issued);
      const onHand = left.get(part.sku) ?? 0, take = Math.min(want - issued, Math.max(0, onHand));
      left.set(part.sku, onHand - take);
      rows.push({ assetCode: insp.asset.code, sku: part.sku, description: n.description, qty: want, unit: n.unit ?? part.unit ?? "pcs", issued, onHand: Math.max(0, onHand), state: issued >= want ? "ISSUED" : issued + take >= want ? "IN_STOCK" : "SHORT" });
    }
  }
  const short = rows.filter((r) => r.state === "SHORT");
  let stage: ShortStage | null = null, ref: string | null = null;
  if (short.length) {
    const po = o.purchaseOrders.find((p) => p.status !== "RECEIVED"), inq = o.inquiries[0];
    if (po) { stage = po.status === "DRAFT" ? "MD_APPROVE" : "ARRIVING"; ref = po.no; }
    else if (inq && inq.status === "OPEN") { stage = "INQUIRY"; ref = inq.no; }
    else if (inq && inq.status === "COMPARED") { stage = "TO_ORDER"; ref = inq.no; }
    else stage = "CONFIRM";
  }
  return { rows, ready: short.length === 0, short, stage, ref };
}

/**
 * The customer accepted an own repair: one RPTH a machine, opened by the system on the INTH's findings — the number
 * exists, the report waits (`pendingStart`). The engineer is the order's (else the inspector). Machines that already
 * have an open or finished report are left alone.
 */
export async function openRepairJobs(orderNo: string): Promise<string[]> {
  const o = await prisma.serviceOrder.findUniqueOrThrow({ where: { no: orderNo }, include: { assets: true, repairJobs: { select: { assetId: true, kind: true } }, documents: { where: { type: "ER", voidedAt: null }, select: { id: true } },
    inspections: { where: { draft: false }, orderBy: { no: "desc" } } } });
  if (o.mode !== "REPAIR" || o.status !== "IN_PROGRESS") return [];
  const made: string[] = [];
  for (const link of o.assets) {
    if (o.repairJobs.some((j) => j.assetId === link.assetId && j.kind !== "MAINTENANCE")) continue;
    const insp = o.inspections.find((i) => i.assetId === link.assetId);
    const engineerId = o.assigneeId ?? insp?.engineerId;
    if (!engineerId) continue;
    const eng = await prisma.employee.findUniqueOrThrow({ where: { id: engineerId }, select: { id: true, code: true } });
    const location = o.documents.length ? "WORKSHOP" as const : "SITE" as const;
    const needs = ((insp?.needs as Need[] | null) ?? []).filter((n) => n.kind === "PART" && n.partSku);
    const no = await prisma.$transaction(async (tx) => {
      const no = await allocateNumber(tx, { prefix: "RP", createdByEmployeeCode: eng.code, entityId: o.entityId });
      await tx.repairJob.create({ data: { no, serviceOrderId: o.id, assetId: link.assetId, engineerId: eng.id, kind: "REPAIR", location, startedAt: new Date(), pendingStart: true,
        confirmedFault: insp?.findings ?? null, rootCause: insp?.probableCause ?? null, workPerformed: insp?.repairPlan ?? null,
        partsReplaced: needs.map((n) => ({ partSku: n.partSku!, name: n.description, qty: Number(n.qty) })) as Prisma.InputJsonValue } });
      await tx.document.create({ data: { no, type: "RP", entityId: o.entityId, countryCode: no.slice(2, 4), customerId: o.customerId, serviceOrderId: o.id, createdById: eng.id, templateCode: location === "SITE" ? "10" : "09" } });
      await audit(eng.id, "REPAIR_OPENED", no, { by: "system", order: o.no, from: insp?.no ?? null }, tx);
      return no;
    });
    made.push(no);
  }
  return made;
}

async function mayWork(actorCode: string, o: { id: string; assigneeId: string | null }, engineerId?: string | null) {
  const actor = await prisma.employee.findUniqueOrThrow({ where: { code: actorCode } });
  if (!(hasRole(actor, "MD") || actor.repairLead || actor.id === engineerId || actor.id === o.assigneeId)) throw new Error("NO_PERMISSION");
  return actor;
}

/**
 * 缺料清单由工程师确认后交给采购: the short parts of the INTH become one PRTH (物料询价). `drop` = rows the engineer
 * takes off (by their place in the short list). Nothing is raised while an inquiry or an order for the parts is under way.
 */
export async function askForParts(input: { orderNo: string; actorCode: string; drop?: number[] }): Promise<string> {
  const o = await prisma.serviceOrder.findUniqueOrThrow({ where: { no: input.orderNo }, select: { id: true, no: true, mode: true, status: true, assigneeId: true } });
  await mayWork(input.actorCode, o);
  if (o.mode !== "REPAIR" || o.status !== "IN_PROGRESS") throw new Error(`PARTS_ASK_NOT_NOW:${o.no}`);
  const m = await materialsOf(o.no);
  if (m.stage !== "CONFIRM") throw new Error(m.ref ? `PARTS_ALREADY_ASKED:${m.ref}` : "PARTS_NOTHING_SHORT");
  const lines = m.short.filter((_, i) => !(input.drop ?? []).includes(i)).map((r, i) => ({ lineNo: i + 1, partSku: r.sku, description: r.description, qty: Math.max(0, r.qty - r.issued - r.onHand) || r.qty, unit: r.unit, assetCode: r.assetCode }));
  if (!lines.length) throw new Error("PARTS_NOTHING_SHORT");
  const inq = await (await import("@/server/purchasing")).createInquiry({ actorCode: input.actorCode, serviceOrderNo: o.no, lines, note: "short parts of the repair, confirmed by the engineer" });
  return inq.no;
}

/** 开始维修: only with every part in hand. From here the report is the engineer's to write. */
export async function startRepair(input: { orderNo: string; assetCode: string; actorCode: string }) {
  const o = await prisma.serviceOrder.findUniqueOrThrow({ where: { no: input.orderNo }, select: { id: true, no: true, status: true, assigneeId: true } });
  const asset = await prisma.asset.findUniqueOrThrow({ where: { code: input.assetCode }, select: { id: true } });
  const job = await prisma.repairJob.findFirst({ where: { serviceOrderId: o.id, assetId: asset.id, pendingStart: true, finishedAt: null }, orderBy: { no: "desc" } });
  if (!job) throw new Error(`REPAIR_NOTHING_TO_START:${input.assetCode}`);
  const actor = await mayWork(input.actorCode, o, job.engineerId);
  if (o.status !== "IN_PROGRESS") throw new Error(`REPAIR_START_NOT_NOW:${o.no}`);
  const m = await materialsOf(o.no);
  if (!m.ready) throw new Error(`REPAIR_WAITS_PARTS:${m.short.map((r) => `${r.sku ?? r.description} ×${r.qty}`).join("、")}`);
  const started = await prisma.repairJob.update({ where: { id: job.id }, data: { pendingStart: false, startedAt: new Date() } });
  await audit(actor.id, "REPAIR_STARTED", job.no, { order: o.no, parts: m.rows.length });
  return started;
}

/**
 * The engineer finished (signed) the report: when every machine of the order has its finished report, the DNTH is
 * issued for everything due and the IVTH with it. What cannot be written is said, never forced (`notes`). Orders on
 * the older pick-up route (`simpleFlow`) keep it.
 */
export async function afterRepairSigned(orderNo: string, engineerCode: string): Promise<{ dn: string | null; iv: string | null; notes: string[] }> {
  const out = { dn: null as string | null, iv: null as string | null, notes: [] as string[] };
  const o = await prisma.serviceOrder.findUniqueOrThrow({ where: { no: orderNo }, include: { assets: true, repairJobs: { select: { assetId: true, kind: true, finishedAt: true } }, deliveries: { select: { no: true, status: true } }, invoices: { select: { no: true, cancelledAt: true } }, customer: { select: { invoiceWithDelivery: true } } } });
  if (o.mode !== "REPAIR" || o.simpleFlow || !["IN_PROGRESS", "ACCEPTANCE_PENDING"].includes(o.status)) return out;
  const done = (id: string) => o.repairJobs.some((j) => j.assetId === id && j.kind !== "MAINTENANCE" && j.finishedAt) && !o.repairJobs.some((j) => j.assetId === id && j.kind !== "MAINTENANCE" && !j.finishedAt);
  if (!o.assets.length || !o.assets.every((l) => done(l.assetId))) return out; // other machines of the order are still on the bench
  return deliverAndInvoice(o.no, engineerCode);
}

/** The DNTH for everything due, and the IVTH with it (随货请款). Also the end of a partner repair (server/partner-flow.ts). */
export async function deliverAndInvoice(orderNo: string, engineerCode: string): Promise<{ dn: string | null; iv: string | null; notes: string[] }> {
  const out = { dn: null as string | null, iv: null as string | null, notes: [] as string[] };
  const o = await prisma.serviceOrder.findUniqueOrThrow({ where: { no: orderNo }, include: { deliveries: { select: { no: true, status: true } }, invoices: { select: { no: true, cancelledAt: true } }, customer: { select: { invoiceWithDelivery: true } } } });
  if (o.simpleFlow || !["IN_PROGRESS", "ACCEPTANCE_PENDING"].includes(o.status)) return out;
  const live = o.deliveries.find((d) => d.status === "ISSUED" || d.status === "SIGNED");
  if (live) out.dn = live.no;
  else try {
    const { deliveryPlan, issueDelivery } = await import("@/server/delivery");
    const plan = await deliveryPlan(o.no);
    const delivered = Object.fromEntries(plan.lines.filter((l) => !l.isService).map((l) => [l.key, Math.max(0, l.expected - l.deliveredBefore)]));
    const dn = await issueDelivery({ serviceOrderNo: o.no, actorCode: engineerCode, deliverOn: new Date(), delivered });
    out.dn = dn.no;
  } catch (e) { out.notes.push(`DNTH:${(e as Error).message.slice(0, 120)}`); }
  const iv = o.invoices.find((i) => !i.cancelledAt);
  if (iv) out.iv = iv.no;
  else try {
    const desk = await prisma.employee.findFirstOrThrow({ where: { active: true, role: "MD" }, orderBy: { code: "asc" } });
    // 随货请款: the IVTH goes out with the DNTH, before the customer's signature — the system says so on the order as the MD's own permission would
    if (!o.customer.invoiceWithDelivery && !o.invoiceEarlyAt) await prisma.serviceOrder.update({ where: { id: o.id }, data: { invoiceEarlyAt: new Date(), invoiceEarlyById: desk.id, invoiceEarlyReason: "流程简化 §5.1：维修报告签字后，请款单随送货单一起出" } });
    const made = await (await import("@/server/to")).issueInvoiceFirst({ serviceOrderNo: o.no, actorCode: desk.code });
    out.iv = made.no;
    await audit(desk.id, "IV_AUTO_WITH_DELIVERY", made.no, { by: "system", order: o.no, dn: out.dn });
  } catch (e) { out.notes.push(`IVTH:${(e as Error).message.slice(0, 120)}`); }
  return out;
}
