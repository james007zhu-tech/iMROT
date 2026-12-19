/**
 * 流程简化 第 3 步 (开发说明 §3.4 / §4.3, 朱总 2026-12-19): the quote writes itself.
 *   · our own repair — the INTH is issued with its 预估成本 → one line a machine, cost = the estimate, price = cost ÷ (1 − floor);
 *   · partner repair — the partner enters its quote in the portal → that quote is the cost (nobody "confirms" it first:
 *     Sales sees the partner's figures on the quote page when checking), price = cost ÷ (1 − floor).
 * The floor is the mode's own (REPAIR 50 %, PARTNER_REPAIR 33 % unless the MD set another). The result is a draft
 * (待销售核验): the order does not move and nothing reaches the customer until Sales saves the quote. A quote a person
 * wrote is never replaced — the system redrafts only what it drafted itself (`quoteSource`), and only before it is sent.
 */
import { prisma } from "@/lib/db";
import { audit } from "@/server/audit";
import { marginFloor } from "@/server/modes";
import { partnerCostByAsset, setQuoteLines } from "@/server/slm-docs";
import { scopeText, type TickedItem } from "@/lib/price-list";

const BEFORE_QUOTE = ["RECEIVED", "ASSIGNED", "DIAGNOSING"];
/** the lowest price that keeps the floor: cost ÷ (1 − floor), rounded up to a whole unit of the currency */
export const floorPrice = (cost: number, floor: number) => (floor < 1 ? Math.ceil(Math.round((cost / (1 - floor)) * 100) / 100) : cost);

async function desk() {
  const e = await prisma.employee.findFirst({ where: { active: true, role: "MD" }, orderBy: { code: "asc" } });
  if (!e) throw new Error("NO_SERVICE_DESK");
  return e;
}

type Draft = { assetCode: string; cost: number; /** what the customer's line says (价目表: the ticked items in words); default "Repair" */ en?: string; th?: string };
/** May the system (re)draft this order's quote? Yes while nobody has priced it and it has not gone out. */
async function draftable(orderNo: string, source: "INTH" | "PRTH") {
  const o = await prisma.serviceOrder.findUnique({ where: { no: orderNo }, include: { _count: { select: { lines: true } }, customer: { select: { salesId: true } } } });
  if (!o || o.mode !== (source === "INTH" ? "REPAIR" : "PARTNER_REPAIR")) return null;
  if (!BEFORE_QUOTE.includes(o.status) || o.quoteSentAt || o.lockedAt) return null;
  if (o._count.lines > 0 && o.quoteSource !== source) return null; // a person's quote stands
  return o;
}
async function write(o: NonNullable<Awaited<ReturnType<typeof draftable>>>, source: "INTH" | "PRTH", drafts: Draft[], ref: string) {
  if (!drafts.length) return null;
  const d = await desk(), floor = await marginFloor(o.mode);
  const lines = drafts.map((x) => ({ assetCode: x.assetCode, description: x.en ?? "Repair", descriptionLocal: x.th ?? "ค่าซ่อม", qty: 1, unit: "set", unitCost: x.cost, unitPrice: floorPrice(x.cost, floor) }));
  await setQuoteLines({ serviceOrderNo: o.no, actorCode: d.code, lines, hold: true });
  // 派给该客户的销售: the order is theirs to check and send
  await prisma.serviceOrder.update({ where: { id: o.id }, data: { quoteSource: source, ...(o.salesId ? {} : o.customer.salesId ? { salesId: o.customer.salesId } : {}) } });
  await audit(d.id, "QUOTE_AUTO_DRAFTED", o.no, { by: "system", source, ref, floor, lines: lines.map((l) => ({ asset: l.assetCode, cost: l.unitCost, price: l.unitPrice })) });
  return { orderNo: o.no, total: lines.reduce((s, l) => s + l.unitPrice, 0), lines: lines.length };
}

/** After an INTH is issued (or corrected): the order's quote, from every issued INTH of the order that carries an estimate. */
export async function quoteFromInspections(orderNo: string, ref: string) {
  const o = await draftable(orderNo, "INTH");
  if (!o) return null;
  const found = await prisma.inspection.findMany({ where: { serviceOrderId: o.id, draft: false, estimatedCost: { not: null } }, orderBy: { no: "asc" }, select: { no: true, estimatedCost: true, asset: { select: { code: true } } } });
  const standing = new Set((await prisma.document.findMany({ where: { no: { in: found.map((x) => x.no) }, voidedAt: null }, select: { no: true } })).map((x) => x.no));
  const per = new Map<string, number>();
  for (const i of found) if (standing.has(i.no)) per.set(i.asset.code, Number(i.estimatedCost)); // a machine's latest report
  return write(o, "INTH", [...per].map(([assetCode, cost]) => ({ assetCode, cost })), ref);
}

/**
 * After the partner enters its quote in the portal: that quote is taken as the cost (it is the only partner on this
 * PRTH), its warranty becomes ours when we have promised none, and the order's quote is drafted.
 */
export async function quoteFromPartner(inquiryNo: string, quoteId: string) {
  const inq = await prisma.purchaseInquiry.findUnique({ where: { no: inquiryNo }, select: { id: true, no: true, kind: true, status: true, lines: true, serviceOrder: { select: { id: true, no: true, warrantyDays: true } }, quotes: { select: { id: true, warrantyDays: true, manualPending: true, lines: true } } } });
  if (!inq?.serviceOrder || inq.kind !== "SUBCONTRACT" || inq.status === "ORDERED" || inq.status === "CANCELLED") return null;
  const o = await draftable(inq.serviceOrder.no, "PRTH");
  if (!o) return null;
  const q = inq.quotes.find((x) => x.id === quoteId);
  if (!q) return null;
  if (q.manualPending) return null; // 手填项 wait for purchasing / the MD (confirmPartnerItems)
  await prisma.$transaction(async (tx) => {
    await tx.supplierQuote.updateMany({ where: { inquiryId: inq.id }, data: { selected: false } });
    await tx.supplierQuote.update({ where: { id: q.id }, data: { selected: true } });
    await tx.purchaseInquiry.update({ where: { id: inq.id }, data: { status: "COMPARED" } });
    if (q.warrantyDays != null && (o.warrantyDays == null || o.quoteSource === "PRTH")) await tx.serviceOrder.update({ where: { id: o.id }, data: { warrantyDays: q.warrantyDays } });
  });
  const costs = await partnerCostByAsset(prisma, o.id);
  // 价目表: the customer's line says what will be done (the ticked items in words) — never the partner, its list or its prices
  const il = (inq.lines as { lineNo: number; assetCode?: string }[] | null) ?? [], ql = (q.lines as { lineNo: number; items?: TickedItem[] }[] | null) ?? [];
  const words = new Map<string, { en: string; th: string }>();
  for (const l of ql) { const code = il.find((x) => x.lineNo === l.lineNo)?.assetCode; if (code && l.items?.length) words.set(code, scopeText(l.items)); }
  return write(o, "PRTH", [...costs].filter(([, c]) => c > 0).map(([assetCode, cost]) => ({ assetCode, cost, ...(words.get(assetCode) ?? {}) })), inq.no);
}

/** May the partner still change the quote it entered? Until we have ordered, or the customer's quote has left the draft the system made. */
export async function partnerQuoteOpen(inquiryId: string): Promise<boolean> {
  const inq = await prisma.purchaseInquiry.findUnique({ where: { id: inquiryId }, select: { status: true, quotes: { where: { selected: true }, select: { id: true } }, serviceOrder: { select: { no: true } } } });
  if (!inq || inq.status === "ORDERED" || inq.status === "CANCELLED") return false;
  if (!inq.quotes.length) return true;
  return !!inq.serviceOrder && !!(await draftable(inq.serviceOrder.no, "PRTH"));
}
