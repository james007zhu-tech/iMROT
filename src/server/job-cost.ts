import { Prisma } from "@prisma/client";
import { prisma } from "@/lib/db";
import { can } from "@/lib/caps";
import { actorWith } from "./guard";
import { audit } from "./audit";
import { rateFor } from "./fx";
import { fifoOf } from "./fifo";

/**
 * 开票前成本认可 (朱总 2026-11-18). Sales may estimate a cost on the quote; what the invoice stands on is the real cost,
 * read from the system and recognised by finance or the MD:
 *   parts     — every OBTH issued to the order, at the latest receipt cost of that part before the issue (else its last cost)
 *   purchases — POTH written for the order: partner repair in full, and lines that never pass through stock (no part number)
 *   labour    — the hours on the order's RPTH / PMTH (hours written on the report, else start → finish), at the engineer's
 *               monthly gross ÷ 30 ÷ 8
 *   expenses  — approved expense claims booked to the order, without input VAT
 * Nothing here is typed by hand.
 */
export type CostRow = { ref: string; what: string; qty: number; unit: string; unitCost: number | null; amount: number; note?: string };
export type OrderCost = { parts: CostRow[]; purchases: CostRow[]; labour: CostRow[]; expenses: CostRow[]; partsTotal: number; purchasesTotal: number; labourTotal: number; expensesTotal: number; hours: number; total: number; missing: string[] };
const r2 = (n: number) => Math.round(n * 100) / 100;

export async function orderCost(orderId: string): Promise<OrderCost> {
  const order = await prisma.serviceOrder.findUniqueOrThrow({ where: { id: orderId }, select: { no: true, currency: true } });
  const missing: string[] = [];
  const toOrder = async (amount: number, currency: string, on: Date) => {
    if (currency === order.currency) return amount;
    const [a, b] = await Promise.all([rateFor(currency, on), rateFor(order.currency, on)]);
    if (!a || !b) { missing.push(`${currency}→${order.currency}`); return 0; }
    return r2((amount * a.rateToCny) / b.rateToCny);
  };

  const out = await prisma.stockMovement.findMany({ where: { serviceOrderId: orderId, direction: "OUT", kind: "PART", partId: { not: null }, reversalOf: null, reversedBy: null }, include: { part: { select: { id: true, sku: true, name: true, lastCost: true } } }, orderBy: [{ movedAt: "asc" }, { lineNo: "asc" }] });
  // 领料成本按先进先出 (N-41): what each issue actually cost — the batches it was taken from, split when it crossed two.
  // Parts handed back to stock (退料) come off, at the cost they went out at.
  const fifo = await fifoOf([...new Set(out.map((m) => m.partId!))]);
  const parts: CostRow[] = [];
  for (const m of out) {
    const f = fifo.get(m.partId!), o = f?.out.get(m.id);
    if (!o || o.alloc.some((a) => a.inNo == null && !(a.cost > 0))) missing.push(`${m.no} ${m.part?.sku ?? ""}`);
    parts.push({ ref: m.no, what: `${m.part?.sku ?? ""} ${m.part?.name ?? ""}`.trim(), qty: Number(m.qty), unit: "pcs", unitCost: o ? o.unit : null, amount: o?.amount ?? 0, note: o?.alloc.map((a) => `${a.inNo ?? "—"} ${a.qty} × ${a.cost.toFixed(2)}`).join(" + ") });
  }
  const backs = await prisma.stockMovement.findMany({ where: { serviceOrderId: orderId, direction: "IN", kind: "PART", partId: { not: null }, purchaseOrderId: null, reversalOf: null, reversedBy: null }, include: { part: { select: { sku: true, name: true } } }, orderBy: { movedAt: "asc" } });
  const fifoBack = backs.length ? await fifoOf([...new Set(backs.map((m) => m.partId!))]) : new Map();
  for (const m of backs) { const o = fifoBack.get(m.partId!)?.back.get(m.id); parts.push({ ref: m.no, what: `↩ ${m.part?.sku ?? ""} ${m.part?.name ?? ""}`.trim(), qty: -Number(m.qty), unit: "pcs", unitCost: o ? o.unit : null, amount: -(o?.amount ?? 0), note: o?.alloc.map((a: { inNo: string | null; qty: number; cost: number }) => `${a.inNo ?? "—"} ${a.qty} × ${a.cost.toFixed(2)}`).join(" + ") }); }

  const pos = await prisma.purchaseOrder.findMany({ where: { serviceOrderId: orderId, status: { in: ["SENT", "PARTIAL", "RECEIVED"] } }, include: { supplier: { select: { name: true } } }, orderBy: { orderedAt: "asc" } });
  const purchases: CostRow[] = [];
  for (const po of pos) {
    for (const l of po.lines as { description: string; partSku?: string; qty: number; unit?: string; unitPrice: number }[]) {
      if (po.kind !== "SUBCONTRACT" && l.partSku) continue; // stock parts are counted when they are issued (OBTH)
      const amount = await toOrder(r2(l.qty * l.unitPrice), po.currency, po.orderedAt);
      purchases.push({ ref: po.no, what: `${l.description} · ${po.supplier.name}`, qty: l.qty, unit: l.unit ?? "pcs", unitCost: r2(amount / (l.qty || 1)), amount, note: po.currency !== order.currency ? `${po.currency} ${r2(l.qty * l.unitPrice).toFixed(2)}` : undefined });
    }
  }

  const jobs = await prisma.repairJob.findMany({ where: { serviceOrderId: orderId }, include: { engineer: { select: { id: true, code: true, name: true } } }, orderBy: { startedAt: "asc" } });
  const labour: CostRow[] = [];
  for (const j of jobs) {
    const h = j.laborHours != null ? Number(j.laborHours) : j.startedAt && j.finishedAt ? Math.max(0, Math.round(((j.finishedAt.getTime() - j.startedAt.getTime()) / 3600000) * 100) / 100) : 0;
    if (h <= 0) { missing.push(`${j.no} 0h`); continue; }
    const sal = await prisma.salaryRecord.findFirst({ where: { employeeId: j.engineer.id, effectiveFrom: { lte: j.finishedAt ?? j.startedAt ?? new Date() } }, orderBy: { effectiveFrom: "desc" }, select: { grossMonthly: true, currency: true } });
    const rate = sal ? await toOrder(r2(Number(sal.grossMonthly) / 30 / 8), sal.currency, j.finishedAt ?? new Date()) : null;
    if (rate == null) missing.push(`${j.engineer.code} salary`);
    labour.push({ ref: j.no, what: `${j.engineer.code} ${j.engineer.name}`, qty: h, unit: "h", unitCost: rate, amount: r2(h * (rate ?? 0)), note: j.laborHours != null ? undefined : "start→finish" });
  }

  const claims = await prisma.expenseClaim.findMany({ where: { serviceOrderNo: order.no, status: { in: ["APPROVED", "PAID"] } }, orderBy: { createdAt: "asc" } });
  const expenses: CostRow[] = [];
  for (const c of claims) {
    const net = await toOrder(r2(Number(c.amount) - Number(c.vatAmount ?? 0)), c.currency, c.createdAt);
    expenses.push({ ref: c.receiptNo ?? c.id.slice(-6), what: [c.description, c.vendor].filter(Boolean).join(" · "), qty: 1, unit: "", unitCost: net, amount: net });
  }
  const sum = (rows: CostRow[]) => r2(rows.reduce((s, r) => s + r.amount, 0));
  const partsTotal = sum(parts), purchasesTotal = sum(purchases), labourTotal = sum(labour), expensesTotal = sum(expenses);
  return { parts, purchases, labour, expenses, partsTotal, purchasesTotal, labourTotal, expensesTotal, hours: r2(labour.reduce((s, r) => s + r.qty, 0)), total: r2(partsTotal + purchasesTotal + labourTotal + expensesTotal), missing };
}

/**
 * 逐行「预估 → 真实」 (派修单 v5 P0-2, MD Q7). Every quote line gets its real cost before the invoice:
 *   · a line with a part number — what was issued to the order for that part (OBTH); nothing issued → the system
 *     cost the quote already carried (last purchase price);
 *   · a line Sales estimated — finance or the MD says which system record replaces the estimate: the hours on the
 *     reports, one purchase line, one expense claim, or "nothing was spent". Until every estimate is replaced the
 *     cost cannot be recognised and no invoice is written.
 */
export type LineCost = { lineNo: number; description: string; est: boolean; quoted: number | null; real: number | null; source: string; choice?: string;
  /** finance / the MD decides this line's source (a Sales estimate, or a cost written on the quote without any paper behind it) */
  ask?: boolean;
  /** the real cost is the figure the quote carried — no system record stands behind it, so it is added to the records' total */
  stands?: boolean };
/**
 * 报价时写的成本算进总成本 (朱总 2026-11-28: "总成本应该是认可后的报销金额加上 90947 之和，而不仅仅是报销部分").
 * The by-line table and the total said two different things: a line whose real cost was the quote's own figure showed
 * that figure, yet the total held the system's records only. Now the total is the records plus every such line:
 *   · a line without a part number whose cost the MD / finance wrote on the quote — it stands ("keep") unless finance
 *     says it is one of the records above (then that record replaces it, so nothing is counted twice) or nothing (0);
 *   · a line with a part number that was never issued to the order — the system cost the quote carried.
 */
export const KEEP = "keep";
export const standingTotal = (lines: LineCost[]) => r2(lines.reduce((s, l) => s + (l.stands && l.real != null ? l.real : 0), 0));
export type CostChoice = { id: string; label: string; amount: number };
export function costChoices(c: OrderCost): CostChoice[] {
  return [
    ...(c.labour.length ? [{ id: "labour", label: `${c.labour.map((r) => r.ref).join(" ")} · ${c.hours} h`, amount: c.labourTotal }] : []),
    ...c.purchases.map((r, i) => ({ id: `po:${r.ref}:${i}`, label: `${r.ref} · ${r.what}`, amount: r.amount })),
    ...c.expenses.map((r, i) => ({ id: `exp:${r.ref}:${i}`, label: `${r.ref} · ${r.what}`, amount: r.amount })),
    { id: "none", label: "0", amount: 0 },
  ];
}
export async function lineCosts(orderId: string, c: OrderCost, map: Record<string, string> = {}): Promise<LineCost[]> {
  const lines = await prisma.quoteLine.findMany({ where: { serviceOrderId: orderId }, orderBy: { lineNo: "asc" }, include: { part: { select: { sku: true } } } });
  const choices = costChoices(c);
  return lines.map((l) => {
    const quoted = l.unitCost != null ? r2(Number(l.unitCost) * Number(l.qty)) : null;
    if (!l.costEst) {
      const issued = l.part ? c.parts.filter((p) => p.what.startsWith(l.part!.sku)) : [];
      if (issued.length) return { lineNo: l.lineNo, description: l.description, est: false, quoted, real: r2(issued.reduce((s, p) => s + p.amount, 0)), source: [...new Set(issued.map((p) => p.ref))].join(" ") };
      if (!quoted) return { lineNo: l.lineNo, description: l.description, est: false, quoted, real: quoted, source: "SYSTEM" };
      if (l.part) return { lineNo: l.lineNo, description: l.description, est: false, quoted, real: quoted, source: "NO_ISSUE", stands: true };
      const id = map[String(l.lineNo)] ?? KEEP, pick = id === KEEP ? null : choices.find((x) => x.id === id);
      return pick ? { lineNo: l.lineNo, description: l.description, est: false, quoted, real: pick.amount, source: pick.label, choice: pick.id, ask: true }
        : { lineNo: l.lineNo, description: l.description, est: false, quoted, real: quoted, source: "QUOTE", choice: KEEP, ask: true, stands: true };
    }
    const pick = choices.find((x) => x.id === map[String(l.lineNo)]);
    return { lineNo: l.lineNo, description: l.description, est: true, quoted, real: pick ? pick.amount : null, source: pick ? pick.label : "", choice: pick?.id, ask: true };
  });
}

/** 开票即结算 (朱总 2026-11-18 11:59): once a tax invoice stands on the order, its cost is frozen — nothing more is booked to it. */
export async function assertNotSettled(order: { id: string; no: string } | null | undefined) {
  if (!order) return;
  // (2026-11-29) billed on the IVTH first: that IVTH settles the order just as the tax invoice did
  if (await isSettled(order.id)) throw new Error(`ORDER_SETTLED:${order.no}`);
}
// (2026-11-29) the IVTH may now go out before the tax invoice: the first of the two settles the order.
// (2026-11-30) Not so on an export order: its PFTH is the proforma the customer agrees to and pays the advance on —
// it stands before anything is bought or issued, so it settles nothing (the count of 11-29 took it for an invoice and
// stopped the POTH and the OBTH of every export order once the customer had confirmed). There the lock at shipment is
// what closes the costs.
export const isSettled = async (orderId: string) => !(await costOpen(orderId)) && (await prisma.taxInvoice.count({ where: { serviceOrderId: orderId, voidedAt: null } })) + (await prisma.invoice.count({ where: { serviceOrderId: orderId, cancelledAt: null, serviceOrder: { mode: { not: "INTERNATIONAL_TRADE" } } } })) > 0;

/**
 * 成本认可在关单前 (朱总 2026-12-18; first for 带票交付, 2026-12-15): an invoice no longer settles an order by itself — its
 * partner POTH, stock issues and hours may still come — until finance (or the MD) recognises its cost. Orders invoiced
 * the old way had their cost recognised first, so they stay settled.
 */
async function costOpen(orderId: string) {
  const o = await prisma.serviceOrder.findUnique({ where: { id: orderId }, select: { id: true, no: true, costConfirmedAt: true, costActual: true } });
  if (!o?.costConfirmedAt) return true;
  // recognised, but something was booked between the recognition and the invoice: finance recognises it again before the close
  return assertCostConfirmed(o).then(() => false, () => true);
}

/** What must be decided before the cost can be called clear: claims still waiting, purchase orders not yet approved and sent. */
export async function openCostItems(order: { id: string; no: string }): Promise<string[]> {
  const [claims, pos] = await Promise.all([
    prisma.expenseClaim.count({ where: { serviceOrderNo: order.no, status: "PENDING" as never } }).catch(() => 0),
    prisma.purchaseOrder.findMany({ where: { serviceOrderId: order.id, status: { in: ["DRAFT"] as never } }, select: { no: true } }),
  ]);
  return [...(claims ? [`expense ×${claims}`] : []), ...pos.map((p) => p.no)];
}

/**
 * Finance or the MD recognises the cost the system shows. Clear: every estimate replaced, nothing still open, and a gap
 * in the system's own data (a part without a cost, a report without hours, no salary on file) is named in a note.
 */
export async function confirmOrderCost(input: { no: string; actorCode: string; map?: Record<string, string>; note?: string }) {
  const actor = await actorWith(input.actorCode, can.invoice, "COST_FINANCE_MD");
  const order = await prisma.serviceOrder.findUniqueOrThrow({ where: { no: input.no }, select: { id: true, no: true, costTotal: true, status: true, invoicedEarlyAt: true } });
  // invoiced before acceptance: the cost is recognised once the order is accepted — until then POTH and issues still come
  if (order.invoicedEarlyAt && !["ACCEPTED", "INVOICED", "CLOSED"].includes(order.status)) throw new Error(`COST_AFTER_ACCEPTANCE:${order.no}`);
  await assertNotSettled(order);
  const open = await openCostItems(order);
  if (open.length) throw new Error(`COST_OPEN_ITEMS:${open.join("、")}`);
  const c = await orderCost(order.id);
  const lines = await lineCosts(order.id, c, input.map ?? {});
  const left = lines.filter((l) => l.est && l.real == null).map((l) => l.lineNo);
  if (left.length) throw new Error(`COST_EST_LEFT:${left.join("、")}`);
  const used = lines.filter((l) => l.choice && l.choice !== "none" && l.choice !== KEEP).map((l) => l.choice!);
  if (new Set(used).size !== used.length) throw new Error("COST_CHOICE_TWICE");
  const standing = standingTotal(lines), total = r2(c.total + standing); // the records, plus the quote's own figures that stand
  if (c.missing.length && !input.note?.trim()) throw new Error(`COST_GAPS_NEED_NOTE:${c.missing.join("、")}`);
  await prisma.serviceOrder.update({ where: { id: order.id }, data: { costActual: total, costDetail: { ...c, recordsTotal: c.total, standing, total, lines, map: input.map ?? {}, note: input.note?.trim() || null } as unknown as Prisma.InputJsonValue, costConfirmedAt: new Date(), costConfirmedBy: actor.code } });
  await audit(actor.id, "COST_CONFIRMED", order.no, { total, records: c.total, standing, parts: c.partsTotal, purchases: c.purchasesTotal, labour: c.labourTotal, hours: c.hours, expenses: c.expensesTotal, quoted: order.costTotal != null ? Number(order.costTotal) : null, missing: c.missing, note: input.note?.trim() || null, lines: lines.map((l) => ({ n: l.lineNo, est: l.est, quoted: l.quoted, real: l.real, source: l.source })) });
  return { ...c, recordsTotal: c.total, standing, total };
}

/** Before the order is closed (2026-12-18; before the invoice until then): recognised, and still what the system shows (a later issue or purchase asks again). */
export async function assertCostConfirmed(order: { id: string; no: string; costConfirmedAt: Date | null; costActual: Prisma.Decimal | null }) {
  if (!order.costConfirmedAt) throw new Error(`COST_NOT_CONFIRMED:${order.no}`);
  const kept = (await prisma.serviceOrder.findUniqueOrThrow({ where: { id: order.id }, select: { costDetail: true } })).costDetail as { map?: Record<string, string> } | null;
  const c = await orderCost(order.id);
  const now = r2(c.total + standingTotal(await lineCosts(order.id, c, kept?.map ?? {})));
  if (Math.abs(now - Number(order.costActual ?? 0)) > 0.005) throw new Error(`COST_CHANGED:${now.toFixed(2)}`);
}
