/**
 * 采购的钥匙进供应商的门户 (朱总 2026-12-26: "司马要有供应商的portal的权限"). Our purchasing 硅基员工 (a SILICON file with
 * the PURCHASING role — 司马) works in a supplier's portal with its own key: it sees what the supplier sees there — the
 * inquiries written for it, what it quoted, its orders, its monthly statements — and enters the supplier's quote for
 * it (a price told by phone or LINE), through the portal's own functions (server/partner-portal). Suppliers have no
 * owner as customers have, so purchasing is the permission: any active supplier.
 *   · What it does says so: the portal's "sign-in" on the quote is its employee code and the name reads
 *     由 DCiT 采购代办 · <name> (`lib/portal.BUYER_MARK`) — never the name of a person of the supplier. Audited
 *     `PARTNER_BUYER_QUOTE` in its own name.
 *   · It stays the supplier's side: nothing of the customer is shown (the portal's own views carry none).
 *   · A monthly statement is signed by the supplier itself — never for them (as for the MD who enters by the door).
 */
import { prisma } from "@/lib/db";
import { hasRole } from "@/lib/caps";
import { audit } from "@/server/audit";
import { BUYER_MARK } from "@/lib/portal";
import { REPAIR_CHOICES, CHOICE_TEXT } from "@/lib/price-list";
import { currentPriceList } from "@/server/price-list";
import { statementsOf } from "@/server/partner-statement";
import { partnerInquiries, partnerInquiry, submitPartnerQuote, type PartnerItemsLine } from "@/server/partner-portal";

const PORTAL = () => `https://${process.env.PORTAL_HOST || "portal.ducheng-industrial.com"}`;
const day = (d: Date | null | undefined) => (d ? d.toISOString().slice(0, 10) : null);

/** The purchaser and the supplier whose portal it enters. */
export async function buyerDoor(actorCode: string, supplier: string) {
  const actor = await prisma.employee.findUnique({ where: { code: actorCode } });
  if (!actor?.active || actor.kind !== "SILICON" || !hasRole(actor, "PURCHASING")) throw new Error("PORTAL_PURCHASING_ONLY");
  const key = supplier.trim();
  const s = await prisma.supplier.findFirst({ where: { OR: [{ code: key.toUpperCase() }, { portalSlug: key.toLowerCase() }] }, select: { id: true, code: true, name: true, nameLocal: true, active: true, currency: true, portalSlug: true } });
  if (!s) throw new Error(`SUPPLIER_NOT_FOUND:${key}`);
  if (!s.active) throw new Error(`SUPPLIER_INACTIVE:${s.code}`);
  return { actor, supplier: s, me: { id: `buyer:${actor.code}`, login: actor.code, name: `${BUYER_MARK} · ${actor.name}`, supplierId: s.id }, door: s.portalSlug ? `${PORTAL()}/${s.portalSlug}` : null };
}

type Row = Awaited<ReturnType<typeof partnerInquiries>>[number];
const brief = (r: Row) => ({ no: r.no, state: r.state, created: day(r.createdAt), neededBy: day(r.neededBy), machines: r.lines.length, quote: r.quote ? { subtotal: r.quote.subtotal, currency: r.quote.currency, leadTimeDays: r.quote.leadTimeDays, enteredBy: r.quote.byPortal ?? "DCiT colleague", waitsForOurCheck: r.quote.manualPending === true } : null,
  orders: r.orders.map((o) => ({ no: o.no, status: o.status, expected: day(o.expectedAt), machines: o.machines.length, done: o.machines.filter((m) => m.done || m.back).length, redo: o.machines.filter((m) => m.check === "REDO").length })) });

/** The supplier's home as it stands in its portal: asked, in its hands, handed back — each with its count and amount — and the statements. */
export async function buyerPortalView(actorCode: string, supplier: string) {
  const { supplier: s, me, door } = await buyerDoor(actorCode, supplier);
  const [rows, statements, accounts, list] = await Promise.all([partnerInquiries(me), statementsOf(s.id), prisma.supplierLogin.count({ where: { supplierId: s.id, passwordHash: { not: null } } }), currentPriceList(s.id)]);
  const back = (r: Row) => { const ms = r.orders.filter((o) => o.sent).flatMap((o) => o.machines); return ms.length > 0 && ms.every((m) => m.back); };
  const asking = rows.filter((r) => r.state !== "ORDERED"), orders = rows.filter((r) => r.state === "ORDERED"), open = orders.filter((r) => !back(r)), delivered = orders.filter(back);
  const col = (l: Row[]) => ({ count: l.length, amount: Math.round(l.reduce((n, r) => n + (r.quote?.subtotal ?? 0), 0) * 100) / 100, inquiries: l.slice(0, 40).map(brief) });
  return { supplier: s.code, name: s.name, door, portalAccounts: accounts, currency: s.currency ?? "THB", priceList: list ? { version: list.version, validFrom: day(list.validFrom), items: list.items.length } : null,
    asking: col(asking), openOrders: col(open), delivered: col(delivered),
    statements: statements.map((x) => ({ period: x.period, no: x.no, state: x.state, machines: x.lines.length, total: x.total, currency: x.currency })) };
}

/** One inquiry as the supplier sees it — the machines, the hand-over, its quote, its orders — and how to quote it. */
export async function buyerPortalInquiry(actorCode: string, supplier: string, no: string) {
  const { supplier: s, me } = await buyerDoor(actorCode, supplier);
  const q = await partnerInquiry(me, no.trim().toUpperCase());
  if (!q) throw new Error(`PARTNER_INQUIRY_UNKNOWN:${no.trim()}`);
  const list = await currentPriceList(s.id);
  return { supplier: s.code, no: q.no, state: q.state, created: day(q.createdAt), neededBy: day(q.neededBy), note: q.note,
    machines: q.lines.map((l) => ({ lineNo: l.lineNo, description: l.description, assetCode: l.assetCode, ratedKw: l.assetCode ? q.kw[l.assetCode] ?? null : null, photos: l.assetCode ? (q.photos[l.assetCode] ?? []).length : 0 })),
    handover: q.handover ? { at: q.handover.at, place: q.handover.place, receivedBy: q.handover.receivedBy, confirmedByPartner: !!q.handover.ack } : null,
    quote: q.quote ? { subtotal: q.quote.subtotal, currency: q.quote.currency, leadTimeDays: q.quote.leadTimeDays, warrantyDays: q.quote.warrantyDays, findings: q.quote.solution, enteredBy: q.quote.byPortal ?? "DCiT colleague", accepted: q.quote.selected, waitsForOurCheck: q.quote.manualPending === true, lines: q.quote.lines.map((l) => ({ lineNo: l.lineNo, price: l.unitPrice, items: l.items?.map((i) => ({ item: i.choice, label: i.label, price: i.price, typedByHand: i.manual })) })) } : null,
    orders: q.orders.map((o) => ({ no: o.no, status: o.status, expected: day(o.expectedAt), machines: o.machines.map((m) => ({ assetCode: m.assetCode, serial: m.serial, atPartner: m.here, done: m.done, back: m.back, check: m.check, redoNote: m.redoNote })) })),
    howToQuote: list
      ? { byPriceList: true, listVersion: list.version, items: REPAIR_CHOICES.map((c) => ({ choice: c, name: CHOICE_TEXT[c].en })), freight: list.items.filter((i) => i.group === "freight").map((i) => ({ name: i.name, price: i.price })),
          say: "supplier_portal_quote with `items`: one entry a machine — {lineNo, spec: {powerKw, rpm, frame, bearingDe, bearingNde}, ticks: [{choice}], others: [{label, price}]} or {lineNo, cannot: true}; the price is what the list gives. A specification the list does not carry takes `typed` on its tick and waits for our check." }
      : { byPriceList: false, say: "supplier_portal_quote with `lines`: one entry a machine — {lineNo, price} or {lineNo, cannot: true}" } };
}

/** The supplier's quote, entered for it. Typed totals a machine (`lines`), or by its price list (`items`) when it has one on file. */
export async function buyerPortalQuote(input: { actorCode: string; supplier: string; no: string; lines?: { lineNo: number; price?: number; cannot?: boolean }[]; items?: PartnerItemsLine[]; freight?: string; leadTimeDays?: number; warrantyDays?: number; findings?: string; quoteNo?: string }) {
  const { actor, supplier: s, me } = await buyerDoor(input.actorCode, input.supplier);
  const no = input.no.trim().toUpperCase();
  if (!input.items?.length && !input.lines?.length) throw new Error("INVALID_INPUT:give `lines` (a price a machine) or `items` (by the price list)");
  const made = await submitPartnerQuote(me, no, { lines: (input.lines ?? []).map((l) => ({ lineNo: Number(l.lineNo), cannot: l.cannot === true, price: l.price == null ? undefined : Number(l.price) })) as never, items: input.items?.length ? input.items : undefined, freight: input.freight, leadTimeDays: input.leadTimeDays, warrantyDays: input.warrantyDays, findings: input.findings, quoteNo: input.quoteNo });
  await audit(actor.id, "PARTNER_BUYER_QUOTE", no, { supplier: s.code, subtotal: Number(made.subtotal), byList: !!input.items?.length, quote: made.id });
  const after = await partnerInquiry(me, no);
  return { supplier: s.code, no, state: after?.state, subtotal: Number(made.subtotal), currency: made.currency, leadTimeDays: made.leadTimeDays, warrantyDays: made.warrantyDays, waitsForOurCheck: made.manualPending === true,
    next: made.manualPending ? "prices typed by hand wait for purchasing or the MD to confirm them on the inquiry page" : "the customer's quote is drafted from it and waits for Sales" };
}
