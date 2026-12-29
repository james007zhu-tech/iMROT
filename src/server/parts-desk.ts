/**
 * 备件询价走默认供应商 (朱总 2026-12-29, AGENTS.md rules 129–133).
 *  - 129 a PARTS inquiry (the short parts of an INTH, a trade customer's inquiry) is shown to the default parts supplier
 *        in its portal by itself; other suppliers may still quote on it — the comparison stays open.
 *  - 130 the paper without a sign-in: /partner/open/<token> shows the lines and exports them. Nothing of the customer,
 *        nothing of our prices; quoting needs the portal sign-in.
 *  - 131 the supplier's portal quote is taken as the cost at once when no other quote was chosen (currency by today's rate).
 *  - 132 the customer's PO: the draft POTH goes to the chosen supplier, and for 24 hours purchasing looks for a better
 *        qualified offer (芒果 keeps the clock and does not search — 朱总 2026-12-29); every POTH still waits for the MD.
 *  - 133 the supplier tells us in its portal when the goods ship and under which waybill.
 * The supplier never sees who the goods are for: no customer, no order number, no note of ours.
 */
import { Prisma } from "@prisma/client";
import { prisma } from "@/lib/db";
import { can, hasRole } from "@/lib/caps";
import { actorWith } from "@/server/guard";
import { audit } from "@/server/audit";
import { defaultPartsSupplier, selectSupplierQuote, shareToken, writeSupplierQuote } from "@/server/purchasing";

type Me = { id: string; login: string; name: string; supplierId: string };
const clean = (v?: string | null) => (v ?? "").trim() || undefined;
const PORTAL = () => `https://${process.env.PORTAL_HOST || "portal.ducheng-industrial.com"}`;
export const COMPARE_HOURS = 24;
async function desk() {
  const e = await prisma.employee.findFirst({ where: { active: true, role: "MD" }, orderBy: { code: "asc" } });
  if (!e) throw new Error("NO_SERVICE_DESK");
  return e;
}
export type PartsLine = { lineNo: number; vendorPartNo?: string; description: string; qty: number; unit?: string };
const linesOf = (v: Prisma.JsonValue): PartsLine[] => ((v as unknown as PartsLine[] | null) ?? []).map((l) => ({ lineNo: l.lineNo, vendorPartNo: l.vendorPartNo, description: l.description, qty: Number(l.qty), unit: l.unit }));

// ── our side ──
/** Make one supplier the default for parts (or take the mark away). One per entity: the others lose it. */
export async function setPartsDefault(input: { supplierCode: string; actorCode: string; on: boolean }) {
  const actor = await prisma.employee.findUniqueOrThrow({ where: { code: input.actorCode } });
  if (!hasRole(actor, "MD", "PURCHASING")) throw new Error("NO_PERMISSION");
  const s = await prisma.supplier.findUniqueOrThrow({ where: { code: input.supplierCode }, select: { id: true, code: true, entityId: true } });
  await prisma.$transaction([
    ...(input.on ? [prisma.supplier.updateMany({ where: { partsDefault: true, id: { not: s.id }, OR: [{ entityId: s.entityId }, { entityId: null }] }, data: { partsDefault: false } })] : []),
    prisma.supplier.update({ where: { id: s.id }, data: { partsDefault: input.on } }),
  ]);
  await audit(actor.id, "PARTS_DEFAULT_SET", s.code ?? s.id, { on: input.on });
}
/** The link of a PARTS inquiry (made now when the paper is older than the rule), and whose portal shows it. */
export async function shareOf(no: string) {
  const q = await prisma.purchaseInquiry.findUniqueOrThrow({ where: { no }, select: { id: true, kind: true, shareToken: true, askedSupplierId: true, compareBy: true } });
  if (q.kind !== "PARTS") return null;
  const token = q.shareToken ?? (await prisma.purchaseInquiry.update({ where: { id: q.id }, data: { shareToken: shareToken() }, select: { shareToken: true } })).shareToken!;
  const asked = q.askedSupplierId ? await prisma.supplier.findUnique({ where: { id: q.askedSupplierId }, select: { code: true, name: true, portalSlug: true } }) : null;
  return { link: `${PORTAL()}/partner/open/${token}`, path: `/partner/open/${token}`, asked, compareBy: q.compareBy };
}
/** Show an inquiry to a supplier in its portal: the default one, or the one named. */
export async function askSupplier(input: { inquiryNo: string; actorCode: string; supplierCode?: string }) {
  const actor = await actorWith(input.actorCode, can.purchase);
  const q = await prisma.purchaseInquiry.findUniqueOrThrow({ where: { no: input.inquiryNo }, select: { id: true, no: true, kind: true, status: true, entityId: true } });
  if (q.kind !== "PARTS") throw new Error(`NOT_A_PARTS_INQUIRY:${q.no}`);
  if (q.status === "CANCELLED" || q.status === "ORDERED") throw new Error(`INQUIRY_CLOSED:${q.no}`);
  const s = input.supplierCode ? await prisma.supplier.findUnique({ where: { code: input.supplierCode.trim().toUpperCase() }, select: { id: true, code: true } }) : await defaultPartsSupplier(q.entityId);
  if (!s) throw new Error("NO_DEFAULT_PARTS_SUPPLIER");
  await prisma.purchaseInquiry.update({ where: { id: q.id }, data: { askedSupplierId: s.id } });
  await audit(actor.id, "PARTS_INQUIRY_ASKED", q.no, { supplier: s.code });
  return s.code;
}
/** For the MD's notices: PARTS inquiries shown to a supplier that has not answered yet — each with its link. */
export async function partsWaiting() {
  const rows = await prisma.purchaseInquiry.findMany({ where: { kind: "PARTS", status: "OPEN", askedSupplierId: { not: null } }, orderBy: { createdAt: "desc" }, take: 50, select: { no: true, createdAt: true, askedSupplierId: true, shareToken: true, quotes: { select: { supplierId: true } } } });
  const waiting = rows.filter((q) => !q.quotes.some((x) => x.supplierId === q.askedSupplierId));
  const names = new Map((waiting.length ? await prisma.supplier.findMany({ where: { id: { in: waiting.map((q) => q.askedSupplierId!) } }, select: { id: true, name: true } }) : []).map((x) => [x.id, x.name]));
  return waiting.map((q) => ({ no: q.no, createdAt: q.createdAt, supplier: names.get(q.askedSupplierId!) ?? "", link: q.shareToken ? `${PORTAL()}/partner/open/${q.shareToken}` : null }));
}

// ── the paper without a sign-in ──
/** What anybody holding the link sees: the number, the day, the lines. Never the customer, the order, a note or a price. */
export async function openInquiry(token: string) {
  if (!/^[A-Za-z0-9_-]{16,64}$/.test(token)) return null;
  const q = await prisma.purchaseInquiry.findUnique({ where: { shareToken: token }, select: { no: true, kind: true, status: true, createdAt: true, neededBy: true, lines: true } });
  if (!q || q.kind !== "PARTS" || q.status === "CANCELLED") return null;
  return { no: q.no, createdAt: q.createdAt, neededBy: q.neededBy, closed: q.status === "ORDERED", lines: linesOf(q.lines) };
}

// ── the supplier's side ──
const MINE = (me: Me): Prisma.PurchaseInquiryWhereInput => ({ askedSupplierId: me.supplierId, kind: "PARTS", status: { not: "CANCELLED" } });
const PICK = { id: true, no: true, status: true, createdAt: true, neededBy: true, lines: true, quotes: { orderBy: { createdAt: "desc" as const } }, orders: { where: { status: { in: ["SENT", "PARTIAL", "RECEIVED"] as ("SENT" | "PARTIAL" | "RECEIVED")[] } }, select: { no: true, status: true, supplierId: true, orderedAt: true, expectedAt: true, currency: true, subtotal: true, shipment: true, lines: true } } };
export type Shipment = { etaAt?: string; shippedAt?: string; carrier?: string; trackingNo?: string; note?: string; by: string; at: string };
function view(q: Prisma.PurchaseInquiryGetPayload<{ select: typeof PICK }>, me: Me) {
  const mine = q.quotes.filter((x) => x.supplierId === me.supplierId), quote = mine.find((x) => x.selected) ?? mine[0] ?? null;
  const orders = q.orders.filter((o) => o.supplierId === me.supplierId).map((o) => ({ no: o.no, status: o.status, orderedAt: o.orderedAt, expectedAt: o.expectedAt, currency: o.currency, subtotal: Number(o.subtotal), shipment: o.shipment as unknown as Shipment | null, lines: (o.lines as unknown as { lineNo: number; description: string; qty: number; unit?: string; unitPrice: number; receivedQty?: number }[]) ?? [] }));
  const state = orders.length ? "ORDERED" : q.status === "ORDERED" ? "CLOSED" : quote ? "QUOTED" : "TO_QUOTE";
  return { no: q.no, state, createdAt: q.createdAt, neededBy: q.neededBy, lines: linesOf(q.lines), orders,
    quote: quote ? { currency: quote.currency, subtotal: Number(quote.subtotal), leadTimeDays: quote.leadTimeDays, validUntil: quote.validUntil, quoteNo: quote.quoteNo, note: quote.solution, at: quote.createdAt, lines: quote.lines as unknown as { lineNo: number; unitPrice: number }[] } : null };
}
export type PartsInquiry = ReturnType<typeof view>;
export async function partsInquiries(me: Me) {
  return (await prisma.purchaseInquiry.findMany({ where: MINE(me), orderBy: { createdAt: "desc" }, take: 200, select: PICK })).map((q) => view(q, me));
}
export async function partsInquiry(me: Me, no: string) {
  const q = await prisma.purchaseInquiry.findFirst({ where: { AND: [MINE(me), { no }] }, select: PICK });
  return q ? view(q, me) : null;
}
/** The number of the inquiry behind a link, when it is this supplier's — so the link can lead straight to the form after sign-in. */
export async function partsNoOfToken(me: Me, token: string) {
  return (await prisma.purchaseInquiry.findFirst({ where: { AND: [MINE(me), { shareToken: token }] }, select: { no: true } }))?.no ?? null;
}

/**
 * The supplier's prices, one a line; a line it cannot supply is left out. The quote replaces its earlier portal entry.
 * Taken as the cost at once when nobody chose another quote (rule 131) — the customer's quote is then drafted by the
 * rules that already stand (a trade order with no quote lines yet).
 */
export async function submitPartsQuote(me: Me, no: string, input: { lines: { lineNo: number; unitPrice?: number; cannot?: boolean }[]; leadTimeDays?: number; validDays?: number; quoteNo?: string; note?: string }) {
  const q = await prisma.purchaseInquiry.findFirst({ where: { AND: [MINE(me), { no }] }, include: { quotes: true } });
  if (!q) throw new Error("PARTNER_INQUIRY_UNKNOWN");
  if (q.status === "ORDERED") throw new Error("PARTNER_QUOTE_FIXED");
  const asked = linesOf(q.lines);
  const priced = input.lines.filter((l) => !l.cannot && asked.some((a) => a.lineNo === l.lineNo));
  for (const l of priced) if (l.unitPrice == null || !Number.isFinite(l.unitPrice) || l.unitPrice <= 0) throw new Error(`PARTS_QUOTE_PRICE:${l.lineNo}`);
  if (!priced.length) throw new Error("QUOTE_NEEDS_LINE");
  const days = input.leadTimeDays;
  if (days == null || !Number.isInteger(days) || days <= 0 || days > 365) throw new Error("PARTNER_QUOTE_DAYS");
  const valid = input.validDays != null && Number.isInteger(input.validDays) && input.validDays > 0 && input.validDays <= 365 ? new Date(Date.now() + input.validDays * 86_400_000) : undefined;
  const supplier = await prisma.supplier.findUniqueOrThrow({ where: { id: me.supplierId }, select: { currency: true } });
  const d = await desk();
  const old = q.quotes.filter((x) => x.supplierId === me.supplierId && x.portalLogin), wasChosen = old.some((x) => x.selected);
  const made = await writeSupplierQuote({ inquiryNo: q.no, actorCode: d.code, supplierId: me.supplierId, quoteNo: clean(input.quoteNo), quoteDate: new Date(), validUntil: valid, currency: supplier.currency ?? "THB", leadTimeDays: days, solution: clean(input.note),
    lines: priced.map((p) => { const a = asked.find((x) => x.lineNo === p.lineNo)!; return { lineNo: a.lineNo, vendorPartNo: a.vendorPartNo, description: a.description, qty: a.qty, unit: a.unit ?? "pcs", unitPrice: p.unitPrice! }; }) }, me.login);
  if (old.length) await prisma.supplierQuote.deleteMany({ where: { id: { in: old.map((x) => x.id) } } });
  await audit(d.id, "PARTS_QUOTE_ENTERED", q.no, { by: me.login, subtotal: Number(made.subtotal), currency: made.currency, lines: priced.length, cannot: asked.length - priced.length, replaced: old.length });
  // rule 131: the first answer (or the same supplier's new one) is the cost; a quote somebody else's hand chose stays chosen
  const others = q.quotes.some((x) => x.selected && x.supplierId !== me.supplierId);
  let taken = false;
  if (!others && (q.status === "OPEN" || wasChosen)) taken = await selectSupplierQuote({ inquiryNo: q.no, quoteId: made.id, actorCode: d.code }).then(() => true).catch((e) => { console.warn(`[parts] ${q.no} not taken as cost: ${(e as Error).message.slice(0, 160)}`); return false; });
  return { id: made.id, subtotal: Number(made.subtotal), currency: made.currency, taken };
}

/** Rule 133: when the goods leave and how — the supplier's own words on its own order. */
export async function saveShipment(me: Me, poNo: string, input: { etaAt?: string; shippedAt?: string; carrier?: string; trackingNo?: string; note?: string }) {
  const po = await prisma.purchaseOrder.findFirst({ where: { no: poNo, supplierId: me.supplierId, kind: "PARTS", status: { in: ["SENT", "PARTIAL"] } }, select: { id: true, no: true, expectedAt: true } });
  if (!po) throw new Error("PARTNER_ORDER_UNKNOWN");
  const day = (v?: string) => { const s = clean(v); if (!s) return undefined; const t = new Date(`${s}T00:00:00Z`); if (!/^\d{4}-\d{2}-\d{2}$/.test(s) || Number.isNaN(t.getTime())) throw new Error("SHIPMENT_DATE"); return s; };
  const s: Shipment = { etaAt: day(input.etaAt), shippedAt: day(input.shippedAt), carrier: clean(input.carrier)?.slice(0, 80), trackingNo: clean(input.trackingNo)?.slice(0, 80), note: clean(input.note)?.slice(0, 300), by: me.login, at: new Date().toISOString() };
  if (!s.etaAt && !s.shippedAt && !s.trackingNo) throw new Error("SHIPMENT_EMPTY");
  await prisma.purchaseOrder.update({ where: { id: po.id }, data: { shipment: s as unknown as Prisma.InputJsonValue, ...(s.etaAt ? { expectedAt: new Date(`${s.etaAt}T00:00:00Z`) } : {}) } });
  await audit((await desk()).id, "PO_SHIPMENT_TOLD", po.no, { by: me.login, etaAt: s.etaAt, shippedAt: s.shippedAt, carrier: s.carrier, trackingNo: s.trackingNo });
  return s;
}

// ── the customer's PO came in: 24 hours to compare (rule 132) ──
/** Start the clock on the order's PARTS inquiries: purchasing (people and silicon colleagues with their keys) asks around; 芒果 only keeps the clock. Safe to call twice. */
export async function startCompare(orderNo: string, now = new Date()) {
  const inqs = await prisma.purchaseInquiry.findMany({ where: { serviceOrder: { no: orderNo }, kind: "PARTS", status: { in: ["OPEN", "COMPARED", "ORDERED"] }, compareBy: null }, select: { id: true, no: true } });
  if (!inqs.length) return [];
  const by = new Date(now.getTime() + COMPARE_HOURS * 3_600_000);
  await prisma.purchaseInquiry.updateMany({ where: { id: { in: inqs.map((q) => q.id) } }, data: { compareBy: by } });
  for (const q of inqs) { await audit((await desk()).id, "PARTS_COMPARE_STARTED", q.no, { by: by.toISOString() }); }
  return inqs.map((q) => q.no);
}
/** Inquiries whose 24 hours are running or just over, for purchasing's notices. */
export async function comparesOpen(now = new Date()) {
  const rows = await prisma.purchaseInquiry.findMany({ where: { kind: "PARTS", compareBy: { not: null }, orders: { some: { status: "DRAFT", approvedAt: null } } }, orderBy: { compareBy: "asc" }, take: 50, select: { no: true, compareBy: true, orders: { where: { status: "DRAFT" }, select: { no: true, approvalAskedAt: true } } } });
  return rows.map((q) => ({ no: q.no, compareBy: q.compareBy!, over: q.compareBy!.getTime() <= now.getTime(), orders: q.orders.map((o) => o.no), asked: q.orders.every((o) => !!o.approvalAskedAt) }));
}
/** The 24 hours are over and nobody handed the draft POTH on: the MD is asked now, in 芒果's name. Approval stays the MD's (or the guardrail's). */
export async function closeCompares(now = new Date()) {
  const due = (await comparesOpen(now)).filter((c) => c.over && !c.asked);
  if (!due.length) return 0;
  const d = await desk();
  for (const c of due) for (const no of c.orders) {
    const po = await prisma.purchaseOrder.findUnique({ where: { no } });
    if (!po || po.kind !== "PARTS" || po.status !== "DRAFT" || po.approvalAskedAt || po.approvedAt) continue;
    await prisma.purchaseOrder.update({ where: { id: po.id }, data: { approvalAskedAt: now, approvalAskedBy: "SYSTEM", approvalNote: null } });
    await audit(d.id, "PO_APPROVAL_ASKED", po.no, { by: "system", why: "compare-24h-over", inquiry: c.no, total: Number(po.total), currency: po.currency });
  }
  return due.length;
}

/**
 * 采购的活 (朱总 2026-12-29: "让采购去询价，他们也有 token 也有方法和经验"): the PARTS inquiries that wait on purchasing —
 * those nobody has quoted on, and those in the 24 hours after the customer's PO — with the goods, the quotes so far and
 * the draft POTH. For the purchasing colleagues' keys (tool `purchasing_worklist`). No customer and no order in it.
 */
export async function purchasingWork(now = new Date()) {
  const rows = await prisma.purchaseInquiry.findMany({ where: { kind: "PARTS", OR: [{ status: "OPEN" }, { compareBy: { not: null }, orders: { some: { status: "DRAFT", approvedAt: null } } }] }, orderBy: { createdAt: "desc" }, take: 60,
    select: { no: true, status: true, createdAt: true, neededBy: true, lines: true, askedSupplierId: true, shareToken: true, compareBy: true, quotes: { select: { supplier: { select: { code: true, name: true } }, currency: true, subtotal: true, leadTimeDays: true, selected: true, portalLogin: true } }, orders: { where: { status: "DRAFT" }, select: { no: true, approvalAskedAt: true } } } });
  const asked = new Map((await prisma.supplier.findMany({ where: { id: { in: rows.map((q) => q.askedSupplierId).filter((x): x is string => !!x) } }, select: { id: true, code: true } })).map((x) => [x.id, x.code]));
  return rows.map((q) => ({ no: q.no, status: q.status, raisedAt: q.createdAt, neededBy: q.neededBy, lines: linesOf(q.lines), shownTo: q.askedSupplierId ? asked.get(q.askedSupplierId) ?? null : null, openLink: q.shareToken ? `${PORTAL()}/partner/open/${q.shareToken}` : null,
    quotes: q.quotes.map((x) => ({ supplier: x.supplier.code, name: x.supplier.name, currency: x.currency, subtotal: Number(x.subtotal), leadTimeDays: x.leadTimeDays, chosen: x.selected, byPortal: !!x.portalLogin })),
    compare: q.compareBy ? { until: q.compareBy, over: q.compareBy.getTime() <= now.getTime(), draftOrders: q.orders.map((o) => o.no), handedToMd: q.orders.length > 0 && q.orders.every((o) => !!o.approvalAskedAt) } : null }));
}
