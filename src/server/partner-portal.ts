/**
 * 供应商门户, 第二步 (朱总 2026-11-30 设计稿第四节; built 2026-12-02 — "TENGHUI 的门户做好了吗？").
 *
 * A partner (腾辉) signs in and sees the inquiries (PRTH) written for it: the machines — make, model, serial number,
 * what is wrong — and, once they were handed over, who gave and who took them. It confirms that it has the machines and
 * enters its own quote: a price a machine or "cannot repair", the days, the warranty, what it found. Until now a
 * colleague typed the partner's quote from a paper.
 *
 * What a partner never sees (11-08: the partner never meets the customer): the customer, its plant, its PO, our price
 * and margin, other suppliers, other orders. The inquiry's lines were written without them (createSubcontractInquiry);
 * this module shows nothing but those lines, the hand-over and the partner's own quote.
 *
 * Accounts are opened by the MD or purchasing (decision 6 of 11-30); the person sets their own password through a
 * one-time link — nobody at DCiT sets or sees it. Not built yet: progress on the POTH, delivery notes, invoices.
 */
import { partnerQuoteOpen, quoteFromPartner } from "@/server/auto-quote";
import { cycleOf, partnerDone } from "@/server/partner-flow";
import { intakeMediaOf } from "@/server/slm-docs";
import { createHash, randomBytes } from "node:crypto";
import { Prisma } from "@prisma/client";
import { prisma } from "@/lib/db";
import { can } from "@/lib/caps";
import { hashPassword } from "@/lib/password";
import { INVITE_DAYS, passwordProblem } from "@/lib/portal";
import { nextPartnerLogin, partnerQuoteLines, type PartnerQuoteLine } from "@/lib/partner";
import { actorWith } from "@/server/guard";
import { audit } from "@/server/audit";
import { writeSupplierQuote } from "@/server/purchasing";
import type { Handover } from "@/server/srm";

const sha = (v: string) => createHash("sha256").update(v).digest("hex");
const clean = (v?: string | null) => (v ?? "").trim() || undefined;
type Me = { id: string; login: string; name: string; supplierId: string };
export type HandoverAck = { by: string; name: string; at: string };
/** What the portal writes is attributed to the partner's sign-in name; the audit needs one of ours to hang it on. */
async function desk() {
  const e = await prisma.employee.findFirst({ where: { active: true, role: "MD" }, orderBy: { code: "asc" } });
  if (!e) throw new Error("NO_SERVICE_DESK");
  return e;
}

// ── accounts (our side) ──
async function invite(id: string) {
  const token = randomBytes(24).toString("base64url");
  await prisma.supplierLogin.update({ where: { id }, data: { inviteHash: sha(token), inviteUntil: new Date(Date.now() + INVITE_DAYS * 86400_000) } });
  return token;
}
/** Open an account for a person at a supplier, or issue a fresh link for one that exists (the old password stops working). */
export async function openPartnerLogin(input: { actorCode: string; supplierCode?: string; name?: string; phone?: string; loginId?: string }) {
  const actor = await actorWith(input.actorCode, can.purchase);
  if (input.loginId) {
    const l = await prisma.supplierLogin.findUniqueOrThrow({ where: { id: input.loginId }, include: { supplier: true } });
    await prisma.supplierLogin.update({ where: { id: l.id }, data: { passwordHash: null } });
    const token = await invite(l.id);
    await audit(actor.id, "PARTNER_ACCOUNT_REISSUED", l.supplier.code ?? l.supplier.name, { login: l.login });
    return { login: l.login, token, days: INVITE_DAYS };
  }
  const s = await prisma.supplier.findUniqueOrThrow({ where: { code: input.supplierCode ?? "" }, include: { logins: { select: { login: true } } } });
  if (!s.active) throw new Error("SUPPLIER_INACTIVE");
  if (!s.isPartner) throw new Error(`NOT_A_PARTNER:${s.code ?? s.name}`); // the portal shows partner-repair inquiries only, so far
  const name = clean(input.name);
  if (!name) throw new Error("PARTNER_LOGIN_NAME");
  const l = await prisma.supplierLogin.create({ data: { supplierId: s.id, name, phone: clean(input.phone), login: nextPartnerLogin(s.code!, s.logins.map((x) => x.login)) } });
  const token = await invite(l.id);
  await audit(actor.id, "PARTNER_ACCOUNT_OPENED", s.code!, { login: l.login, name });
  return { login: l.login, token, days: INVITE_DAYS };
}
/** Close: the name stays (what it entered stays attributed), the door no longer opens for it. */
export async function closePartnerLogin(input: { actorCode: string; loginId: string }) {
  const actor = await actorWith(input.actorCode, can.purchase);
  const l = await prisma.supplierLogin.findUniqueOrThrow({ where: { id: input.loginId }, include: { supplier: true } });
  await prisma.supplierLogin.update({ where: { id: l.id }, data: { passwordHash: null, inviteHash: null, inviteUntil: null } });
  await audit(actor.id, "PARTNER_ACCOUNT_CLOSED", l.supplier.code ?? l.supplier.name, { login: l.login });
}
export async function partnerInviteOf(token: string) {
  if (!token) return null;
  const l = await prisma.supplierLogin.findUnique({ where: { inviteHash: sha(token) }, include: { supplier: { select: { name: true, nameLocal: true, active: true } } } });
  return l && l.supplier.active && l.inviteUntil && l.inviteUntil > new Date() ? l : null;
}
export async function acceptPartnerInvite(token: string, password: string) {
  const l = await partnerInviteOf(token);
  if (!l) throw new Error("PORTAL_LINK_DEAD");
  const bad = passwordProblem(password, l.login);
  if (bad) throw new Error(bad);
  await prisma.supplierLogin.update({ where: { id: l.id }, data: { passwordHash: hashPassword(password), inviteHash: null, inviteUntil: null } });
  return { login: l.login };
}

// ── the partner's side ──
const MINE = (me: Me): Prisma.PurchaseInquiryWhereInput => ({ supplierId: me.supplierId, kind: "SUBCONTRACT", status: { not: "CANCELLED" } });
const PICK = { id: true, no: true, status: true, createdAt: true, neededBy: true, note: true, lines: true, handover: true, quotes: { orderBy: { createdAt: "desc" as const } }, orders: { where: { status: { not: "CANCELLED" as const } }, select: { no: true, status: true, expectedAt: true, warrantyDays: true, milestones: { orderBy: { at: "asc" as const }, select: { assetId: true, stage: true, at: true, note: true, attachments: true } } } }, serviceOrder: { select: { status: true, quoteSentAt: true, quoteSource: true, lockedAt: true } } };
/** The inquiries written for this partner, newest first — and nothing of who the machines belong to. */
export async function partnerInquiries(me: Me) {
  const rows = await prisma.purchaseInquiry.findMany({ where: MINE(me), orderBy: { createdAt: "desc" }, take: 100, select: PICK });
  return rows.map((q) => view(q, me));
}
export async function partnerInquiry(me: Me, no: string) {
  const q = await prisma.purchaseInquiry.findFirst({ where: { AND: [MINE(me), { no }] }, select: { ...PICK, serviceOrderId: true } });
  return q ? { ...view(q, me), photos: await photosOf(q) } : null;
}
/**
 * 带着接收时的照片出去，一一对应 (朱总 2026-12-03): the photos the partner sees with each machine of an inquiry — once
 * the machines are handed over, exactly what the hand-over recorded; before that (the inquiry was written first), each
 * machine's own intake photos. Machine photos only: never a paper of the customer.
 */
type Photo = { name: string; url: string };
async function photosOf(q: { handover: Prisma.JsonValue; lines: Prisma.JsonValue; serviceOrderId: string | null }): Promise<Record<string, Photo[]>> {
  const h = q.handover as unknown as Handover | null, out: Record<string, Photo[]> = {};
  if (h?.items?.length) { for (const it of h.items) out[it.assetCode] = (it.photos ?? []).map((p) => ({ name: p.name, url: p.url })); return out; }
  const codes = ((q.lines as { assetCode?: string }[] | null) ?? []).map((l) => l?.assetCode).filter((c): c is string => !!c);
  if (!codes.length) return out;
  const assets = await prisma.asset.findMany({ where: { code: { in: codes } }, select: { id: true, code: true } });
  const media = await intakeMediaOf(prisma, assets.map((a) => a.id), q.serviceOrderId);
  for (const a of assets) out[a.code] = (media.get(a.id)?.files ?? []).map((p) => ({ name: p.name, url: p.url }));
  return out;
}
/** May this partner read this stored file? Only a photo that stands with a machine on one of their own inquiries. */
export async function partnerMayRead(me: { supplierId: string }, name: string): Promise<boolean> {
  const url = `/api/uploads/${name}`;
  const mine = await prisma.purchaseInquiry.findMany({ where: { supplierId: me.supplierId, kind: "SUBCONTRACT", status: { not: "CANCELLED" } }, orderBy: { createdAt: "desc" }, take: 300, select: { handover: true, lines: true, serviceOrderId: true } });
  for (const q of mine) if (Object.values(await photosOf(q)).some((list) => list.some((p) => p.url === url))) return true;
  // what the partner itself attached to its progress on its own orders
  for (const m of await prisma.subcontractMilestone.findMany({ where: { purchaseOrder: { supplierId: me.supplierId, kind: "SUBCONTRACT" }, attachments: { not: Prisma.AnyNull } }, orderBy: { createdAt: "desc" }, take: 400, select: { attachments: true } })) if (((m.attachments as { url?: string }[] | null) ?? []).some((f) => f.url === url)) return true;
  return false;
}
type Row = Prisma.PurchaseInquiryGetPayload<{ select: typeof PICK }>;
function view(q: Row, me: Me) {
  const h = q.handover as unknown as (Handover & { ack?: HandoverAck }) | null;
  const lines = (q.lines as unknown as { lineNo: number; description: string; qty: number; unit?: string; assetCode?: string }[]) ?? [];
  const mine = q.quotes.filter((x) => x.supplierId === me.supplierId);
  const quote = mine.find((x) => x.selected) ?? mine[0] ?? null;
  // what stands between this inquiry and the next step, from the partner's chair
  // 流程简化 第 3 步: the quote is taken into our draft as it is entered — "accepted" only once that draft has gone on (Sales sent the customer's quote)
  const so = q.serviceOrder, still = !!so && ["RECEIVED", "ASSIGNED", "DIAGNOSING"].includes(so.status) && !so.quoteSentAt && !so.lockedAt && so.quoteSource === "PRTH";
  const taken = !!quote?.selected && !still;
  const state = q.status === "ORDERED" ? "ORDERED" : taken ? "ACCEPTED" : quote ? "QUOTED" : h && !h.ack ? "TO_CONFIRM" : "TO_QUOTE";
  return {
    no: q.no, status: q.status, state, createdAt: q.createdAt, neededBy: q.neededBy, note: q.note, lines,
    handover: h ? { at: h.at, place: h.place, deliveredBy: h.deliveredBy, receivedBy: h.receivedBy, ack: h.ack ?? null, items: h.items.map((i) => ({ assetCode: i.assetCode, serial: i.serial, accessories: i.accessories, condition: i.condition })) } : null,
    quote: quote ? { id: quote.id, selected: taken, byPortal: quote.portalLogin, currency: quote.currency, subtotal: Number(quote.subtotal), leadTimeDays: quote.leadTimeDays, warrantyDays: quote.warrantyDays, solution: quote.solution, lines: quote.lines as unknown as { lineNo: number; unitPrice: number }[], at: quote.createdAt } : null,
    // 流程简化 §5.2: an order that is sent is the partner's to work on — each machine with where it stands (its own stages only)
    orders: q.orders.map((o) => ({ no: o.no, status: o.status, expectedAt: o.expectedAt, warrantyDays: o.warrantyDays, sent: o.status === "SENT" || o.status === "PARTIAL" || o.status === "RECEIVED",
      machines: (h?.items ?? []).map((it) => { const ms = o.milestones.filter((m) => m.assetId === it.assetId), c = cycleOf(ms.map((m) => m.stage)); const mine = ms.slice(ms.length - c.length);
        return { assetCode: it.assetCode, serial: it.serial, here: c.length > 0 && !c.includes("RETURNED"), done: partnerDone(ms.map((m) => m.stage)), back: c.includes("RETURNED"),
          steps: mine.filter((m) => m.stage !== "SENT" && m.stage !== "RETURNED" && !m.stage.startsWith("RETEST")).map((m) => ({ stage: m.stage, at: m.at, note: (m.note ?? "").replace(/\s*— .*$/, ""), files: ((m.attachments as { name: string; url: string }[] | null) ?? []).map((f) => ({ name: f.name, url: f.url })) })) }; }) })),
  };
}
export type PartnerInquiry = ReturnType<typeof view>;

/**
 * No hand-over was written by us (the PRTH came from the ERTH by itself): it is written now from what the ERTH holds —
 * each machine with its serial number, its intake photos and accessories — received by the partner's own sign-in.
 * Nothing happens when one exists, or when a machine has no ERTH photo to go with (then a colleague enters it by hand).
 */
async function handoverByPartner(me: Me, inquiryId: string) {
  const q = await prisma.purchaseInquiry.findUnique({ where: { id: inquiryId }, select: { no: true, handover: true, lines: true, status: true, serviceOrder: { select: { no: true, mode: true, lockedAt: true } } } });
  if (!q || q.handover || !q.serviceOrder || q.serviceOrder.mode !== "PARTNER_REPAIR" || q.serviceOrder.lockedAt || !["OPEN", "COMPARED"].includes(q.status)) return;
  const codes = ((q.lines as { assetCode?: string }[] | null) ?? []).map((l) => l?.assetCode).filter((c): c is string => !!c);
  if (!codes.length) return;
  const [d, supplier] = await Promise.all([desk(), prisma.supplier.findUniqueOrThrow({ where: { id: me.supplierId }, select: { name: true } })]);
  const acc = new Map<string, string>();
  for (const e of await prisma.assetEvent.findMany({ where: { type: "RECEIVED_WORKSHOP", asset: { code: { in: codes } } }, orderBy: { createdAt: "asc" }, select: { payload: true, asset: { select: { code: true } } } })) acc.set(e.asset.code, String((e.payload as { accessories?: string } | null)?.accessories ?? ""));
  await (await import("@/server/srm")).handOverToPartner({ no: q.serviceOrder.no, actorCode: d.code, supplierId: me.supplierId, deliveredBy: "DCiT", receivedBy: me.name, at: new Date(), place: supplier.name, note: `received in the partner portal by ${me.login}`, items: codes.map((assetCode) => ({ assetCode, photos: [], accessories: acc.get(assetCode) || undefined })) })
    .catch((e) => console.warn(`[handover] not written for ${q.no}: ${(e as Error).message.slice(0, 160)}`));
}

/** "We have the machines": the partner's own confirmation of the hand-over, once. */
export async function ackHandover(me: Me, no: string) {
  const q = await prisma.purchaseInquiry.findFirst({ where: { AND: [MINE(me), { no }] }, select: { id: true, no: true, handover: true } });
  let h = q?.handover as unknown as (Handover & { ack?: HandoverAck }) | null;
  if (!q) throw new Error("PARTNER_NO_HANDOVER");
  // 流程简化 (开发说明 §4.2): the PRTH reached the portal straight from our ERTH — the partner saying "we have the machines" is the hand-over
  if (!h) { await handoverByPartner(me, q.id); h = (await prisma.purchaseInquiry.findUniqueOrThrow({ where: { id: q.id }, select: { handover: true } })).handover as unknown as (Handover & { ack?: HandoverAck }) | null; }
  if (!h) throw new Error("PARTNER_NO_HANDOVER");
  if (h.ack) return h.ack;
  const ack: HandoverAck = { by: me.login, name: me.name, at: new Date().toISOString() };
  await prisma.purchaseInquiry.update({ where: { id: q.id }, data: { handover: { ...h, ack } as unknown as Prisma.InputJsonValue } });
  await audit((await desk()).id, "PARTNER_HANDOVER_ACK", q.no, { by: me.login, machines: h.items.map((i) => i.assetCode) });
  return ack;
}

/**
 * The partner's own quote on an inquiry: a price for every machine it can repair, the days, the warranty, what it
 * found. It may be changed until we have accepted it (selected) or ordered; a quote a colleague typed for this partner
 * is left as it is — the comparison page shows both.
 */
export async function submitPartnerQuote(me: Me, no: string, input: { lines: PartnerQuoteLine[]; leadTimeDays?: number; warrantyDays?: number; findings?: string; quoteNo?: string }) {
  const q = await prisma.purchaseInquiry.findFirst({ where: { AND: [MINE(me), { no }] }, include: { quotes: { where: { supplierId: me.supplierId } } } });
  const supplier = await prisma.supplier.findUniqueOrThrow({ where: { id: me.supplierId }, select: { currency: true } });
  if (!q) throw new Error("PARTNER_INQUIRY_UNKNOWN");
  // 流程简化 第 3 步: the quote is taken as it is entered; it may still be changed while the customer's quote is the system's own draft
  if (!(await partnerQuoteOpen(q.id))) throw new Error("PARTNER_QUOTE_FIXED");
  const asked = (q.lines as unknown as { lineNo: number; description: string; unit?: string }[]) ?? [];
  const priced = partnerQuoteLines(asked, input.lines);
  const days = input.leadTimeDays, warranty = input.warrantyDays;
  if (days == null || !Number.isInteger(days) || days <= 0 || days > 365) throw new Error("PARTNER_QUOTE_DAYS");
  if (warranty != null && (!Number.isInteger(warranty) || warranty < 0 || warranty > 1825)) throw new Error("PARTNER_QUOTE_WARRANTY");
  const cannot = asked.filter((l) => !priced.some((p) => p.lineNo === l.lineNo)).map((l) => l.lineNo);
  const solution = [clean(input.findings), cannot.length ? `Cannot repair: line ${cannot.join(", ")}` : undefined].filter(Boolean).join("\n") || undefined;
  // a quote is given on a machine the partner has in its hands: with no hand-over on file, quoting writes and confirms it
  if (!(await prisma.purchaseInquiry.findUnique({ where: { id: q.id }, select: { handover: true } }))?.handover) await ackHandover(me, q.no).catch(() => null);
  const d = await desk();
  const old = q.quotes.filter((x) => x.portalLogin).map((x) => x.id);
  const made = await writeSupplierQuote({ inquiryNo: q.no, actorCode: d.code, supplierId: me.supplierId, quoteNo: clean(input.quoteNo), quoteDate: new Date(), currency: supplier.currency ?? "THB", leadTimeDays: days, warrantyDays: warranty,
    solution, lines: priced.map((p) => { const l = asked.find((x) => x.lineNo === p.lineNo)!; return { lineNo: p.lineNo, description: l.description, qty: 1, unit: l.unit ?? "set", unitPrice: p.unitPrice }; }) }, me.login);
  if (old.length) await prisma.supplierQuote.deleteMany({ where: { id: { in: old } } }); // the partner's earlier entry is replaced by this one
  await audit(d.id, "PARTNER_QUOTE_ENTERED", q.no, { by: me.login, subtotal: Number(made.subtotal), machines: priced.length, cannot, replaced: old.length });
  // the customer's quote is drafted at once (cost = this quote, price at the floor) and waits for Sales
  const drafted = await quoteFromPartner(q.no, made.id).catch((e) => { console.warn(`[quote] not drafted from ${q.no}: ${(e as Error).message.slice(0, 160)}`); return null; });
  return Object.assign(made, { drafted });
}

/** For the bell: quotes partners entered themselves that nobody has looked at (no quote chosen on the inquiry yet). */
export async function partnerQuotesWaiting() {
  return prisma.supplierQuote.findMany({ where: { portalLogin: { not: null }, selected: false, inquiry: { status: "OPEN", quotes: { none: { selected: true } } } }, orderBy: { createdAt: "asc" }, take: 30, select: { createdAt: true, inquiry: { select: { no: true } }, supplier: { select: { name: true } } } });
}
