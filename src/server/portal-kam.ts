/**
 * KAM 的钥匙进客户的门户 (朱总 2026-12-26: "给每个KAM的钥匙开通对应客户的portal的权限，例如小琴要有鼎亨portal的权限，
 * 可以替客户生成询价需求"). A customer's KAM — the 硅基员工 the customer belongs to (`Customer.siliconId`) — works in
 * that customer's portal with its own key: it sees what the customer sees there and hands in what the customer would
 * hand in (an inquiry, a repair request, papers), through the portal's own functions (server/portal-desk). Nothing
 * new is allowed by this: it is the customer's side of the portal, done for them.
 *   · Only the customer's own KAM. Another KAM, a silicon colleague of another role, a closed file → CUSTOMER_NOT_YOURS.
 *   · What it writes says so: `PortalRequest.byStaff` = its code and name, shown to the customer and to colleagues as
 *     由 DCiT 客户经理代办 · <name> (`lib/portal.KAM_MARK`) — never the name of a person of the customer. Audited
 *     `PORTAL_KAM_REQUEST` in the KAM's name.
 *   · The companies of one portal go together, as for the customer's own people (鼎亨 + 泰鼎立): the customer named and
 *     the companies that share its portal, when they are this KAM's too.
 */
import path from "node:path";
import { readFile } from "node:fs/promises";
import { UPLOADS_DIR } from "@/lib/uploads";
import { prisma } from "@/lib/db";
import { audit } from "@/server/audit";
import { requestFrom, topicOf } from "@/lib/portal";
import { cancelRequest, sendFiles, startRepairRequest, submitRepairRequest, type Me, type Pickup, type ReqMachine } from "@/server/portal-desk";
import type { AutoLine } from "@/server/portal-auto";
import type { IntakeFile } from "@/server/intake";

const PORTAL = () => `https://${process.env.PORTAL_HOST || "portal.ducheng-industrial.com"}`;
const text = (v: unknown, max = 400) => (typeof v === "string" && v.trim() ? v.trim().replace(/\s+/g, " ").slice(0, max) : undefined);
const OUR_FILE = /^\/api\/uploads\/([A-Za-z0-9._-]+)$/;
const MEDIA: Record<string, string> = { ".pdf": "application/pdf", ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".png": "image/png", ".webp": "image/webp", ".heic": "image/heic", ".heif": "image/heif" };
/** Files the KAM put up with POST /api/agent/v1/files, as the portal takes them from a customer: pictures and PDFs of our own store, a few at a time. */
async function stored(files: { name?: unknown; url?: unknown }[] | undefined): Promise<IntakeFile[]> {
  const out: IntakeFile[] = [];
  for (const f of files ?? []) {
    const name = (typeof f?.name === "string" && f.name.trim() ? f.name.trim() : "file").slice(0, 160), url = String(f?.url ?? ""), m = OUR_FILE.exec(url);
    if (!m || url.includes("..")) throw new Error(`FILE_NOT_OURS:${name}`);
    const mediaType = MEDIA[path.extname(m[1]).toLowerCase()];
    if (!mediaType) throw new Error(`FILE_TYPE_BAD:${name}`);
    if (out.length >= 12) throw new Error("FILE_TOO_MANY:12");
    const bytes = await readFile(path.join(UPLOADS_DIR, m[1])).catch(() => null);
    if (!bytes) throw new Error(`FILE_NOT_OURS:${name}`);
    out.push({ name, url, mediaType, bytes });
  }
  return out;
}

/** The KAM and the customer whose portal it enters; refused unless the customer is its own. */
export async function kamDoor(actorCode: string, customer: string) {
  const actor = await prisma.employee.findUnique({ where: { code: actorCode } });
  if (!actor?.active) throw new Error("NO_PERMISSION");
  const code = customer.trim().toUpperCase();
  const c = await prisma.customer.findFirst({ where: { OR: [{ code }, { portalSlug: customer.trim().toLowerCase() }] }, select: { id: true, code: true, name: true, shortName: true, portalSlug: true, siliconId: true, portalWithId: true } });
  if (!c) throw new Error(`CUSTOMER_NOT_FOUND:${customer.trim()}`);
  if (actor.kind !== "SILICON" || c.siliconId !== actor.id) throw new Error(`CUSTOMER_NOT_YOURS:${c.code}`);
  // the portal a company uses may be another company's (泰鼎立 uses 鼎亨's): the door is that one's, the companies go together
  const host = c.portalWithId ? await prisma.customer.findUnique({ where: { id: c.portalWithId }, select: { id: true, code: true, portalSlug: true, siliconId: true } }) : null;
  const together = await prisma.customer.findMany({ where: { siliconId: actor.id, OR: [{ id: c.id }, { portalWithId: c.id }, ...(host ? [{ id: host.id }, { portalWithId: host.id }] : [])] }, orderBy: { code: "asc" }, select: { id: true, code: true, name: true, shortName: true } });
  const me: Me = { id: `kam:${actor.code}`, customerId: c.id, customerIds: together.map((x) => x.id), admin: `${actor.code} ${actor.name}` };
  const slug = c.portalSlug ?? host?.portalSlug ?? null;
  return { actor, customer: c, companies: together, me, door: slug ? `${PORTAL()}/${slug}` : null };
}

/** What the customer sees in its portal: its companies, machines on file, orders in hand, requests. */
export async function kamPortalView(actorCode: string, customer: string) {
  const { customer: c, companies, me, door } = await kamDoor(actorCode, customer);
  const [machines, accounts, orders, requests] = await Promise.all([
    prisma.asset.count({ where: { customerId: { in: me.customerIds }, status: { not: "RETIRED" } } }),
    prisma.contact.count({ where: { customerId: { in: me.customerIds }, portalPasswordHash: { not: null } } }),
    prisma.serviceOrder.findMany({ where: { customerId: { in: me.customerIds }, status: { notIn: ["CLOSED", "CANCELLED"] } }, orderBy: { reportedAt: "desc" }, take: 20, select: { no: true, status: true, mode: true, reportedAt: true, customerRef: true, reportedSymptom: true, _count: { select: { assets: true } } } }),
    prisma.portalRequest.findMany({ where: { customerId: { in: me.customerIds }, status: { not: "DRAFT" } }, orderBy: { at: "desc" }, take: 30, include: { customer: { select: { code: true } }, contact: { select: { name: true, portalLogin: true } } } }),
  ]);
  return { customer: c.code, name: c.name, door, companies: companies.map((x) => ({ code: x.code, name: x.shortName ?? x.name })), portalAccounts: accounts, machines,
    openOrders: orders.map((o) => ({ no: o.no, status: o.status, mode: o.mode, reportedAt: o.reportedAt.toISOString().slice(0, 10), customerRef: o.customerRef, reported: o.reportedSymptom, machines: o._count.assets })),
    requests: requests.map((r) => ({ id: r.id, company: r.customer.code, at: r.at.toISOString(), kind: r.kind, topic: r.topic, status: r.status, refNo: r.refNo, from: requestFrom(r), mine: r.byStaff === me.admin, note: r.note, orderNo: r.orderNo, inquiryNo: r.inquiryNo, erNo: r.erNo, reply: r.reply, machines: Array.isArray(r.machines) ? r.machines.length : undefined, lines: Array.isArray(r.lines) ? r.lines.length : undefined, files: Array.isArray(r.files) ? r.files.length : 0 })) };
}

export interface KamItem { description?: string; partNo?: string; brand?: string; customerCode?: string; qty?: number; unit?: string }
/**
 * Hand in for the customer what the customer would hand in.
 *   RFQ (询价需求) — `items` typed row by row and / or the customer's papers (`files`). Typed rows are carried on as they
 *     stand: part numbers, the trade order (QTTH) in the KAM's name, a PRTH for what is not on the shelf. Papers alone
 *     are read by the system as when the customer uploads them.
 *   REPAIR (报修) — machines already on the customer's file (`assetCodes`), what is wrong, where to collect.
 *   REPAIR_LIST / PO / OTHER — papers; an order (PO) needs the customer's own number in `refNo`.
 */
export async function kamPortalRequest(input: { actorCode: string; customer: string; kind: string; items?: KamItem[]; files?: { name: string; url: string }[]; assetCodes?: string[]; refNo?: string; note?: string; pickup?: Pickup; locale?: string }) {
  const { actor, customer: c, me } = await kamDoor(input.actorCode, input.customer);
  const kind = String(input.kind ?? "").trim().toUpperCase();
  const files = await stored(input.files);
  const note = text(input.note, 2000);
  if (kind === "REPAIR") {
    const codes = [...new Set((input.assetCodes ?? []).map((x) => String(x).trim().toUpperCase()).filter(Boolean))];
    if (!codes.length) throw new Error("REQUEST_NO_MACHINE");
    const ours = await prisma.asset.findMany({ where: { code: { in: codes }, customerId: { in: me.customerIds } }, select: { code: true } });
    const strange = codes.filter((x) => !ours.some((a) => a.code === x));
    if (strange.length) throw new Error(`ASSET_NOT_THIS_CUSTOMER:${strange.join(", ")}`);
    // the machines are on file already, so there is no reading for a person to check: the request goes straight to the desk
    const id = await startRepairRequest(me, { files: [], assetCodes: codes, note, pickup: input.pickup ?? {}, companyId: c.id, locale: input.locale });
    const machines = await submitRepairRequest(me, id, []);
    if (files.length) await prisma.portalRequest.update({ where: { id }, data: { files: files.map((f) => ({ name: f.name, url: f.url })) } });
    await audit(actor.id, "PORTAL_KAM_REQUEST", id, { customer: c.code, kind, machines: machines.map((m: ReqMachine) => m.assetCode) });
    return { requestId: id, customer: c.code, kind, status: "NEW", machines: machines.map((m: ReqMachine) => ({ line: m.line, assetCode: m.assetCode, serial: m.serial, model: m.model })) };
  }
  if (!["RFQ", "REPAIR_LIST", "PO", "OTHER"].includes(kind)) throw new Error("INVALID_INPUT:kind is RFQ, REPAIR, REPAIR_LIST, PO or OTHER");
  const topic = topicOf(kind);
  const items: AutoLine[] = [];
  for (const [i, it] of (input.items ?? []).entries()) {
    const description = text(it?.description, 200) ?? text(it?.partNo, 80);
    if (!description) throw new Error(`INVALID_INPUT:item ${i + 1} has no description`);
    const qty = Number(it?.qty);
    if (!(qty > 0)) throw new Error(`INVALID_INPUT:item ${i + 1} (${description}) needs a quantity above 0`);
    items.push({ lineNo: i + 1, description, partNo: text(it?.partNo, 80), brand: text(it?.brand, 60), customerCode: text(it?.customerCode, 60), qty, unit: text(it?.unit, 12) ?? "pcs" });
  }
  if (items.length && topic !== "RFQ") throw new Error("INVALID_INPUT:items go with kind RFQ");
  if (!files.length && !items.length) throw new Error("REQUEST_NO_FILE");
  const id = await sendFiles(me, { files, note, companyId: c.id, topic, refNo: input.refNo, pickup: input.pickup, locale: input.locale, items: items.length ? items : undefined, by: { id: actor.id, code: actor.code } });
  const r = await prisma.portalRequest.findUniqueOrThrow({ where: { id } });
  await audit(actor.id, "PORTAL_KAM_REQUEST", id, { customer: c.code, kind: topic, refNo: r.refNo, items: items.length, files: files.length, order: r.orderNo, inquiry: r.inquiryNo });
  const lines = (r.lines as unknown as AutoLine[] | null) ?? [];
  return { requestId: id, customer: c.code, kind: topic, status: r.status, refNo: r.refNo, orderNo: r.orderNo, inquiryNo: r.inquiryNo,
    lines: lines.map((l) => ({ lineNo: l.lineNo, description: l.description, qty: l.qty, unit: l.unit, sku: l.sku, newPart: l.madeSku === true })),
    next: r.orderNo ? (r.inquiryNo ? `${r.inquiryNo} is with purchasing; the customer's quote is drafted on ${r.orderNo} when a supplier's price is chosen` : `everything is on the shelf: the quote of ${r.orderNo} is drafted — look at it and send it`) : "on the desk as papers for a colleague" };
}

/** Take back a request this KAM wrote for the customer, while nothing has been done with it. */
export async function kamCancelRequest(input: { actorCode: string; id: string }) {
  const r = await prisma.portalRequest.findUnique({ where: { id: input.id }, include: { customer: { select: { code: true } } } });
  if (!r) throw new Error("REQUEST_GONE");
  const { actor, me } = await kamDoor(input.actorCode, r.customer.code);
  if (r.byStaff !== me.admin) throw new Error("REQUEST_NOT_YOURS"); // what the customer's own people wrote is theirs to take back
  await cancelRequest(me, r.id);
  await audit(actor.id, "PORTAL_KAM_REQUEST_CANCELLED", r.id, { customer: r.customer.code });
  return { requestId: r.id, status: "CANCELLED" };
}
