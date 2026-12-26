/**
 * 客户门户的两张桌子 (朱总 2026-12-02):
 *   注册 — a company files itself: it hands in its papers (DBD certificate, ภ.พ.20, bank book), we read them, the person
 *          checks what was read and gets a customer number (CTH) and their own sign-in (e-mail + the password they
 *          chose). A company that is on file already never opens by papers alone — a colleague approves it first.
 *   报修 — a repair asked with the machines' nameplates: read, checked by the person, filed (ATH) and waiting to be
 *          collected; and papers (an inquiry, an order) handed in for sales.
 * The portal has no employee: what it writes is written in the name of the service desk (the MD), and says so.
 */
import { randomBytes } from "node:crypto";
import { Prisma } from "@prisma/client";
import { prisma } from "@/lib/db";
import { allocateNumber } from "@/lib/numbering-db";
import { hashPassword } from "@/lib/password";
import { emailOk } from "@/lib/supplier";
import { nameKey, thaiTaxIdOk } from "@/lib/intake";
import { companyOfOrderNo, passwordProblem, refNoOf, topicOf } from "@/lib/portal";
import { hasRole } from "@/lib/caps";
import { readPapers, platesOf, type IntakeFile } from "@/server/intake";
import { filePlates, type Plate } from "@/server/equipment-intake";
import { receiveEquipment } from "@/server/slm-docs";

const audit = (actorId: string, action: string, target: string, detail?: object) => prisma.auditLog.create({ data: { actorId, action, target, detail: detail as object | undefined } });
/** The desk the portal writes in the name of: the MD of the first legal entity. */
async function desk() {
  const e = await prisma.employee.findFirst({ where: { active: true, role: "MD" }, orderBy: { code: "asc" }, include: { entity: true } });
  if (!e) throw new Error("NO_SERVICE_DESK");
  return e;
}
const us = (d: Awaited<ReturnType<typeof desk>>, locale: string) => ({ name: d.entity.nameEn, nameLocal: d.entity.nameLocal ?? undefined, taxId: d.entity.taxId ?? undefined, locale });
const clean = (v: unknown) => (typeof v === "string" ? v.trim() : "") || undefined;

// ───────────────────────── 注册 ─────────────────────────

export interface Company { name?: string; nameLocal?: string; taxId?: string; branchCode?: string; address?: string; phone?: string }
export interface SignupFile { name: string; url: string; kind: "DBD" | "PP20" | "BANK" }

/** Step one: the papers and who is asking. The papers are read; nothing is filed yet — the person checks the reading first. */
export async function startSignup(input: { files: (IntakeFile & { kind: SignupFile["kind"] })[]; contactName: string; phone?: string; email: string; password: string; locale?: string; address?: string }) {
  const email = input.email.trim().toLowerCase();
  if (!input.contactName.trim()) throw new Error("SIGNUP_NAME_MISSING");
  if (!emailOk(email)) throw new Error(`EMAIL_BAD:${email}`);
  const bad = passwordProblem(input.password, email.split("@")[0]);
  if (bad) throw new Error(bad);
  if (!input.files.some((f) => f.kind === "DBD" || f.kind === "PP20")) throw new Error("SIGNUP_PAPER_MISSING");
  if (await prisma.contact.findFirst({ where: { portalLogin: { equals: email, mode: "insensitive" } } })) throw new Error("SIGNUP_EMAIL_TAKEN");
  // what the papers say about the company: the registration papers name it as their subject (issuer or recipient, whichever carries a tax number)
  let company: Company = {}, reading: Company | null = null;
  if (process.env.ANTHROPIC_API_KEY) {
    try {
      const r = await readPapers(input.files.filter((f) => f.kind !== "BANK"), undefined, us(await desk(), input.locale ?? "th"));
      // a company paper names its company as the issuer (the reading's own rule); any other paper is looked at only when no company paper was found
      const docs = [...r.first.documents.filter((d) => d.kind === "COMPANY_PAPER"), ...r.first.documents.filter((d) => d.kind !== "COMPANY_PAPER")];
      for (const d of docs) for (const p of d.kind === "COMPANY_PAPER" ? [d.issuer] : [d.recipient, d.issuer]) if (p?.taxId && thaiTaxIdOk(p.taxId.replace(/\D/g, "")) && !company.taxId) company = { name: p.name, nameLocal: p.nameLocal, taxId: p.taxId.replace(/\D/g, ""), branchCode: p.branchCode, address: p.address, phone: p.phone };
      if (company.taxId) reading = { ...company };
    } catch (e) { console.warn(`[signup] papers not read: ${(e as Error).message.slice(0, 160)}`); }
  }
  const s = await prisma.portalSignup.create({ data: { token: randomBytes(24).toString("base64url"), company: company as object, reading: (reading as object | null) ?? Prisma.DbNull, files: input.files.map((f) => ({ name: f.name, url: f.url, kind: f.kind })), contactName: input.contactName.trim(), phone: clean(input.phone), email, passwordHash: hashPassword(input.password), locale: input.locale ?? "th", address: input.address } });
  return { token: s.token, read: !!reading };
}

export const signupByToken = (token: string) => (token ? prisma.portalSignup.findUnique({ where: { token } }) : Promise.resolve(null));

/**
 * Step two: the person confirms the company's details. A new company with a valid Thai tax number that agrees with its
 * papers is filed at once (CTH + contact + sign-in) and flagged for a colleague to look over; everything else waits
 * for a colleague (PENDING) — above all a company we have on file: its papers are public, its data is not.
 */
export async function confirmSignup(token: string, typed: Company): Promise<{ status: "DONE" | "PENDING"; login: string; customerCode?: string }> {
  const s = await prisma.portalSignup.findUnique({ where: { token } });
  if (!s || s.status !== "DRAFT") throw new Error("SIGNUP_GONE");
  const name = clean(typed.name) ?? clean(typed.nameLocal), taxId = (typed.taxId ?? "").replace(/[\s-]/g, "");
  if (!name) throw new Error("SIGNUP_COMPANY_MISSING");
  if (!thaiTaxIdOk(taxId)) throw new Error(`TAX_ID_NOT_THAI:${taxId}`);
  const branchCode = clean(typed.branchCode)?.replace(/\D/g, "").padStart(5, "0") ?? "00000";
  const company: Company = { name, nameLocal: clean(typed.nameLocal), taxId, branchCode, address: clean(typed.address), phone: clean(typed.phone) };
  if (await prisma.contact.findFirst({ where: { portalLogin: { equals: s.email, mode: "insensitive" } } })) throw new Error("SIGNUP_EMAIL_TAKEN");
  const read = s.reading as Company | null;
  const onFile = (await prisma.customer.findFirst({ where: { taxId } })) ?? (await prisma.customer.findMany({ select: { id: true, name: true, nameLocal: true } })).find((c) => [name, company.nameLocal].some((n) => n && nameKey(n).length >= 4 && (nameKey(n) === nameKey(c.name) || nameKey(n) === nameKey(c.nameLocal))));
  const why = onFile ? "ON_FILE" : !read ? "NOT_READ" : read.taxId !== taxId ? "TAX_ID_DIFFERS" : null;
  if (why) {
    await prisma.portalSignup.update({ where: { id: s.id }, data: { status: "PENDING", company: company as object, customerId: onFile?.id ?? null, note: why } });
    return { status: "PENDING", login: s.email };
  }
  const d = await desk();
  const made = await prisma.$transaction(async (tx) => {
    const code = await allocateNumber(tx, { prefix: "C", createdByEmployeeCode: d.code, entityId: d.entityId });
    const c = await tx.customer.create({ data: { code, entityId: d.entityId, name, nameLocal: company.nameLocal, taxId, branchCode, addressEn: company.address, addressLocal: company.address, billingAddress: company.address, phone: company.phone, files: s.files as Prisma.InputJsonValue, locale: s.locale, selfRegisteredAt: new Date() } });
    await tx.contact.create({ data: { customerId: c.id, name: s.contactName, phone: s.phone, email: s.email, locale: s.locale, portalLogin: s.email, portalPasswordHash: s.passwordHash } });
    await tx.portalSignup.update({ where: { id: s.id }, data: { status: "DONE", company: company as object, customerId: c.id, decidedAt: new Date() } });
    await tx.auditLog.create({ data: { actorId: d.id, action: "CUSTOMER_SELF_REGISTERED", target: code, detail: { by: "portal", email: s.email } } });
    return c;
  });
  return { status: "DONE", login: s.email, customerCode: made.code };
}

const maySales = (me: { role: string; extraRoles?: string[] | null }) => hasRole(me, "MD", "SALES");
/** A colleague decides a registration that waited: approve (the person joins the customer on file, or the company is filed now) or refuse with the reason. */
export async function decideSignup(input: { id: string; actorCode: string; approve: boolean; note?: string }) {
  const actor = await prisma.employee.findUniqueOrThrow({ where: { code: input.actorCode } });
  if (!actor.active || !maySales(actor)) throw new Error("NO_PERMISSION");
  const s = await prisma.portalSignup.findUniqueOrThrow({ where: { id: input.id } });
  if (s.status !== "PENDING") throw new Error("SIGNUP_GONE");
  if (!input.approve) {
    if (!input.note?.trim()) throw new Error("REASON_REQUIRED");
    await prisma.portalSignup.update({ where: { id: s.id }, data: { status: "REJECTED", note: input.note.trim(), decidedById: actor.id, decidedAt: new Date() } });
    await audit(actor.id, "PORTAL_SIGNUP_REJECTED", s.email, { note: input.note.trim() });
    return { customerCode: null };
  }
  if (await prisma.contact.findFirst({ where: { portalLogin: { equals: s.email, mode: "insensitive" } } })) throw new Error("SIGNUP_EMAIL_TAKEN");
  const company = s.company as Company;
  const code = await prisma.$transaction(async (tx) => {
    let c = s.customerId ? await tx.customer.findUnique({ where: { id: s.customerId } }) : null;
    if (!c) c = await tx.customer.create({ data: { code: await allocateNumber(tx, { prefix: "C", createdByEmployeeCode: actor.code, entityId: actor.entityId }), entityId: actor.entityId, name: company.name!, nameLocal: company.nameLocal, taxId: company.taxId, branchCode: company.branchCode ?? "00000", addressEn: company.address, addressLocal: company.address, billingAddress: company.address, phone: company.phone, files: s.files as Prisma.InputJsonValue, locale: s.locale, selfRegisteredAt: s.at, reviewedAt: new Date(), salesId: actor.role === "SALES" ? actor.id : null } });
    await tx.contact.create({ data: { customerId: c.id, name: s.contactName, phone: s.phone, email: s.email, locale: s.locale, portalLogin: s.email, portalPasswordHash: s.passwordHash } });
    await tx.portalSignup.update({ where: { id: s.id }, data: { status: "DONE", customerId: c.id, decidedById: actor.id, decidedAt: new Date() } });
    await tx.auditLog.create({ data: { actorId: actor.id, action: "PORTAL_SIGNUP_APPROVED", target: c.code, detail: { email: s.email } } });
    return c.code;
  });
  return { customerCode: code };
}
/** A colleague has looked over a company that filed itself (and takes it as its sales person when it has none). */
export async function reviewSelfRegistered(input: { customerCode: string; actorCode: string }) {
  const actor = await prisma.employee.findUniqueOrThrow({ where: { code: input.actorCode } });
  if (!actor.active || !maySales(actor)) throw new Error("NO_PERMISSION");
  const c = await prisma.customer.findUniqueOrThrow({ where: { code: input.customerCode } });
  await prisma.customer.update({ where: { id: c.id }, data: { reviewedAt: new Date(), salesId: c.salesId ?? (actor.role === "SALES" ? actor.id : null) } });
  await audit(actor.id, "CUSTOMER_SELF_REGISTERED_REVIEWED", c.code);
}

// ───────────────────────── 报修 ─────────────────────────

export interface ReqMachine { line: number; photo?: { name: string; url: string }; type?: string; brand?: string; series?: string; model?: string; serial?: string; powerKw?: number; voltageV?: number; currentA?: number; doubt?: boolean;
  /** ours = on file under this account's companies · new = to be filed · check = the serial is on file elsewhere (a colleague looks; never moved) · noSerial = filed when collected */
  state: "ours" | "new" | "check" | "noSerial"; assetCode?: string;
  /** from a customer's repair list: their own number for the machine, where it stands, what they say is wrong */
  customerNo?: string; location?: string; fault?: string }
export interface Pickup { place?: string; wish?: string; who?: string; phone?: string; when?: string; by?: string }
export type Me = { id: string; customerId: string; customerIds: string[]; /** 代办: "code name" of the colleague acting for the customer — the MD who came in by the door, or the customer's KAM working with its key (server/portal-kam) */ admin?: string | null };
/** Who wrote a request: the customer's own person, or — the MD acting for them — nobody of theirs and his code in byStaff. */
const author = (me: Me) => (me.admin ? { contactId: null, byStaff: me.admin } : { contactId: me.id });
const mine = (me: Me) => (me.admin ? { byStaff: me.admin } : { contactId: me.id });

async function stateOf(serial: string | undefined, ids: string[]): Promise<Pick<ReqMachine, "state" | "assetCode">> {
  const sn = serial?.trim();
  if (!sn) return { state: "noSerial" };
  const a = await prisma.asset.findFirst({ where: { serialNumber: { equals: sn, mode: "insensitive" } }, select: { code: true, customerId: true } });
  if (!a) return { state: "new" };
  return a.customerId && ids.includes(a.customerId) ? { state: "ours", assetCode: a.code } : { state: "check" }; // whose it is elsewhere is not the customer's to know
}

/** A repair asked through the portal: nameplate photos (read) and machines already on file, with what is wrong and where to collect. A draft until the person has checked the reading. */
export async function startRepairRequest(me: Me, input: { files: IntakeFile[]; assetCodes?: string[]; note?: string; pickup: Pickup; companyId?: string; locale?: string }) {
  const customerId = input.companyId && me.customerIds.includes(input.companyId) ? input.companyId : me.customerId;
  const machines: ReqMachine[] = [];
  for (const code of [...new Set(input.assetCodes ?? [])]) {
    const a = await prisma.asset.findFirst({ where: { code, customerId: { in: me.customerIds } }, include: { model: { include: { series: { include: { brand: true } } } } } });
    if (a) machines.push({ line: machines.length + 1, type: a.type, brand: a.model?.series.brand.name, model: a.model?.code, serial: a.serialNumber, state: "ours", assetCode: a.code });
  }
  let plates: Plate[] = [];
  if (input.files.length && process.env.ANTHROPIC_API_KEY) {
    try { plates = platesOf(await readPapers(input.files, undefined, us(await desk(), input.locale ?? "th")), input.files); } catch (e) { console.warn(`[portal] nameplates not read: ${(e as Error).message.slice(0, 160)}`); }
  }
  const seen = new Set(plates.map((p) => p.photo?.url));
  // a photo nothing was read from stays in the request as a machine to be filed when collected
  for (const f of input.files) if (!seen.has(f.url)) plates.push({ photo: { name: f.name, url: f.url }, doubt: true });
  for (const p of plates) {
    if (p.serial && machines.some((m) => m.serial?.toLowerCase() === p.serial!.toLowerCase())) continue; // the same plate twice
    machines.push({ line: machines.length + 1, photo: p.photo, type: p.type, brand: p.brand, series: p.series, model: p.model, serial: p.serial, powerKw: p.powerKw, voltageV: p.voltageV, currentA: p.currentA, doubt: p.doubt, ...(await stateOf(p.serial, me.customerIds)) });
  }
  if (!machines.length) throw new Error("REQUEST_NO_MACHINE");
  const r = await prisma.portalRequest.create({ data: { customerId, ...author(me), kind: "REPAIR", note: clean(input.note), machines: machines as unknown as Prisma.InputJsonValue, pickup: input.pickup as object, files: input.files.map((f) => ({ name: f.name, url: f.url })) } });
  return r.id;
}

/** The person has checked the reading (and may have corrected a serial or a model): the new machines are filed, the request goes to DCiT. */
export async function submitRepairRequest(me: Me, id: string, fixes: { line: number; serial?: string; model?: string; brand?: string }[], more?: { note?: string; pickup?: Pickup }) {
  const r = await prisma.portalRequest.findFirst({ where: { id, ...mine(me), kind: "REPAIR", status: "DRAFT" } });
  if (!r) throw new Error("REQUEST_GONE");
  const machines = (r.machines as unknown as ReqMachine[]).map((m) => ({ ...m }));
  for (const f of fixes) {
    const m = machines.find((x) => x.line === f.line);
    if (!m || m.state === "ours" && m.assetCode && !m.photo) continue; // a machine picked from the file is not retyped
    const serial = clean(f.serial), model = clean(f.model), brand = clean(f.brand);
    if ((serial ?? "") !== (m.serial ?? "")) { m.serial = serial; m.doubt = false; Object.assign(m, { assetCode: undefined }, await stateOf(serial, me.customerIds)); }
    if (model) m.model = model;
    if (brand) m.brand = brand;
  }
  const d = await desk();
  const fresh = machines.filter((m) => m.state === "new" && m.serial);
  if (fresh.length) {
    await filePlates(fresh.map((m) => ({ type: m.type, brand: m.brand, series: m.series, model: m.model, serial: m.serial, powerKw: m.powerKw, voltageV: m.voltageV, currentA: m.currentA, photo: m.photo })), r.customerId, d, "PORTAL_REPAIR");
    for (const m of fresh) Object.assign(m, await stateOf(m.serial, me.customerIds)); // now ours, with its number
  }
  await prisma.portalRequest.update({ where: { id: r.id }, data: { status: "NEW", at: new Date(), machines: machines as unknown as Prisma.InputJsonValue, ...(more?.note !== undefined ? { note: clean(more.note) ?? null } : {}), ...(more?.pickup ? { pickup: { ...(r.pickup as object), ...more.pickup } } : {}) } });
  await audit(d.id, "PORTAL_REPAIR_REQUESTED", r.id, { by: "portal", machines: machines.length, filed: fresh.map((m) => m.assetCode) });
  return machines;
}

/** Papers handed in for sales (an inquiry, an order): kept, shown to sales, answered by a person. */
export async function sendFiles(me: Me, input: { files: IntakeFile[]; note?: string; companyId?: string; topic?: string; refNo?: string; pickup?: Pickup; locale?: string;
  /** an inquiry typed row by row instead of read from papers (a KAM acting for the customer): carried on as it stands, opened in `by`'s name */ items?: import("@/server/portal-auto").AutoLine[]; by?: { id: string; code: string } }) {
  if (!input.files.length && !input.items?.length) throw new Error("REQUEST_NO_FILE");
  const topic = topicOf(input.topic), refNo = refNoOf(topic, input.refNo);
  // an order says whose it is by what its number begins with (212… 泰鼎立, 213… 鼎亨); otherwise the company the person chose
  const byNo = topic === "PO" ? companyOfOrderNo(refNo, await prisma.customer.findMany({ where: { id: { in: me.customerIds } }, select: { id: true, poPrefixes: true } })) : null;
  const customerId = byNo?.id ?? (input.companyId && me.customerIds.includes(input.companyId) ? input.companyId : me.customerId);
  const r = await prisma.portalRequest.create({ data: { customerId, ...author(me), kind: "FILES", topic, refNo, status: "NEW", note: clean(input.note), pickup: input.pickup ? (input.pickup as object) : undefined, files: input.files.map((f) => ({ name: f.name, url: f.url })) } });
  // 朱总 2026-12-02 13:55: the system goes on by itself — an item list as far as the order and the inquiry, a repair
  // list as far as the machines matched to their files (the ERTH waits for a colleague). When the papers are not such
  // a list, or cannot be read, the request stays on the desk as papers.
  try {
    const auto = await import("@/server/portal-auto");
    if (topic === "RFQ") await (input.items?.length ? auto.carryItemList(r.id, input.items, input.by) : auto.autoItemList(r.id, input.files, input.locale));
    if (topic === "REPAIR_LIST") await auto.autoRepairList(r.id, input.files, me.customerIds, input.locale);
  } catch (e) { console.warn(`[portal] ${topic} not carried on for ${r.id}: ${(e as Error).message.slice(0, 200)}`); }
  return r.id;
}

export const myRequests = (me: Me) => prisma.portalRequest.findMany({ where: { customerId: { in: me.customerIds }, status: { not: "DRAFT" } }, orderBy: { at: "desc" }, take: 30 });
export const myRequest = (me: Me, id: string) => prisma.portalRequest.findFirst({ where: { id, customerId: { in: me.customerIds }, OR: [{ status: { not: "DRAFT" } }, mine(me)] }, include: { customer: { select: { name: true } }, contact: { select: { name: true, portalLogin: true } } } });
export async function cancelRequest(me: Me, id: string) {
  const r = await prisma.portalRequest.findFirst({ where: { id, customerId: { in: me.customerIds }, status: { in: ["DRAFT", "NEW", "PICKUP_SET"] } } });
  if (!r) throw new Error("REQUEST_GONE");
  await prisma.portalRequest.update({ where: { id }, data: { status: "CANCELLED", closedAt: new Date(), closedNote: "customer" } });
}

// ── the staff side ──
const mayDesk = (me: { role: string; extraRoles?: string[] | null }) => hasRole(me, "MD", "SALES", "ENGINEER");
async function staff(actorCode: string) { const a = await prisma.employee.findUniqueOrThrow({ where: { code: actorCode } }); if (!a.active || !mayDesk(a)) throw new Error("NO_PERMISSION"); return a; }

/** We tell the customer when we come and who comes. */
export async function setPickup(input: { id: string; actorCode: string; when: string; by?: string }) {
  const actor = await staff(input.actorCode);
  const r = await prisma.portalRequest.findUniqueOrThrow({ where: { id: input.id } });
  if (r.kind !== "REPAIR" || !["NEW", "PICKUP_SET"].includes(r.status)) throw new Error("REQUEST_GONE");
  if (!input.when.trim()) throw new Error("PICKUP_WHEN_REQUIRED");
  await prisma.portalRequest.update({ where: { id: r.id }, data: { status: "PICKUP_SET", handledById: actor.id, pickup: { ...(r.pickup as object), when: input.when.trim(), by: clean(input.by) ?? actor.name } } });
  await audit(actor.id, "PORTAL_PICKUP_SET", r.id, { when: input.when.trim() });
}
/** The machines are in our hands: one receiving note (ERTH) for the filed machines of the request — the same note as at the workshop door. */
export async function receiveRequest(input: { id: string; actorCode: string; sender?: string; accessories?: string }) {
  const actor = await staff(input.actorCode);
  const r = await prisma.portalRequest.findUniqueOrThrow({ where: { id: input.id } });
  if (r.kind !== "REPAIR" || !["NEW", "PICKUP_SET"].includes(r.status)) throw new Error("REQUEST_GONE");
  const machines = r.machines as unknown as ReqMachine[], codes = machines.filter((m) => m.state === "ours" && m.assetCode).map((m) => m.assetCode!);
  if (!codes.length) throw new Error("REQUEST_NOTHING_FILED");
  if (machines.some((m) => m.state !== "ours")) throw new Error("REQUEST_UNFILED_MACHINES"); // file them first (nameplate at the door), so no machine travels without a file
  const ev = await receiveEquipment({ actorCode: actor.code, sender: clean(input.sender), items: codes.map((c) => ({ assetCode: c, fault: machines.find((m) => m.assetCode === c)?.fault ?? r.note ?? undefined, accessories: clean(input.accessories) })) });
  await prisma.portalRequest.update({ where: { id: r.id }, data: { status: "RECEIVED", erNo: ev.sourceDocNo, handledById: actor.id } });
  return ev.sourceDocNo!;
}
/** A machine of the request filed by a colleague (nameplate read at the door, or the serial checked): its line now carries the file. */
export async function linkMachine(input: { id: string; actorCode: string; line: number; assetCode: string }) {
  const actor = await staff(input.actorCode);
  const r = await prisma.portalRequest.findUniqueOrThrow({ where: { id: input.id } });
  const a = await prisma.asset.findUnique({ where: { code: input.assetCode.trim().toUpperCase() }, select: { code: true, customerId: true, serialNumber: true } });
  if (!a) throw new Error(`ASSET_UNKNOWN:${input.assetCode}`);
  if (a.customerId !== r.customerId) throw new Error("ASSET_OTHER_CUSTOMER"); // 设备归属只能朱总批准之后改
  const machines = (r.machines as unknown as ReqMachine[]).map((m) => (m.line === input.line ? { ...m, state: "ours" as const, assetCode: a.code, serial: a.serialNumber, doubt: false } : m));
  await prisma.portalRequest.update({ where: { id: r.id }, data: { machines: machines as unknown as Prisma.InputJsonValue } });
  await audit(actor.id, "PORTAL_REQUEST_MACHINE_LINKED", r.id, { line: input.line, asset: a.code });
}
/**
 * Papers answered: our words to the customer, and / or the order they became. The order must be that customer's —
 * the customer then follows it from the request. The request leaves the desk (IN_HAND) and stays open on the customer's side.
 */
export async function answerRequest(input: { id: string; actorCode: string; reply?: string; orderNo?: string }) {
  const actor = await staff(input.actorCode);
  const r = await prisma.portalRequest.findUniqueOrThrow({ where: { id: input.id } });
  if (r.kind !== "FILES" || !["NEW", "IN_HAND"].includes(r.status)) throw new Error("REQUEST_GONE");
  const reply = clean(input.reply), no = clean(input.orderNo)?.toUpperCase();
  if (!reply && !no) throw new Error("ANSWER_EMPTY");
  if (no) {
    const o = await prisma.serviceOrder.findUnique({ where: { no }, select: { customerId: true } });
    if (!o) throw new Error(`ORDER_UNKNOWN:${no}`);
    if (o.customerId !== r.customerId) throw new Error("ORDER_OTHER_CUSTOMER");
  }
  await prisma.portalRequest.update({ where: { id: r.id }, data: { status: "IN_HAND", handledById: actor.id, ...(reply ? { reply } : {}), ...(no ? { orderNo: no } : {}) } });
  await audit(actor.id, "PORTAL_REQUEST_ANSWERED", r.id, { orderNo: no ?? null, reply: !!reply });
}
export async function closeRequest(input: { id: string; actorCode: string; note?: string }) {
  const actor = await staff(input.actorCode);
  const r = await prisma.portalRequest.findUniqueOrThrow({ where: { id: input.id } });
  if (["CLOSED", "CANCELLED"].includes(r.status)) throw new Error("REQUEST_GONE");
  if (r.kind === "REPAIR" && r.status !== "RECEIVED" && !input.note?.trim()) throw new Error("REASON_REQUIRED");
  await prisma.portalRequest.update({ where: { id: r.id }, data: { status: "CLOSED", closedAt: new Date(), closedNote: clean(input.note), handledById: actor.id } });
  await audit(actor.id, "PORTAL_REQUEST_CLOSED", r.id, { note: clean(input.note) });
}

/** What waits on the portal's desk, for the list and the bell. */
export async function deskOpen(me: { id: string; role: string; extraRoles?: string[] | null }) {
  if (!mayDesk(me)) return { requests: [], signups: [], newCustomers: [] };
  const sales = maySales(me);
  const [requests, signups, newCustomers] = await Promise.all([
    prisma.portalRequest.findMany({ where: { status: { in: ["NEW", "PICKUP_SET", "IN_HAND"] }, ...(sales ? {} : { kind: "REPAIR" }) }, orderBy: { at: "asc" }, include: { customer: { select: { code: true, name: true, shortName: true } }, contact: { select: { name: true, phone: true } } } }),
    sales ? prisma.portalSignup.findMany({ where: { status: "PENDING" }, orderBy: { at: "asc" } }) : [],
    sales ? prisma.customer.findMany({ where: { selfRegisteredAt: { not: null }, reviewedAt: null }, orderBy: { selfRegisteredAt: "asc" }, select: { code: true, name: true, selfRegisteredAt: true } }) : [],
  ]);
  return { requests, signups, newCustomers };
}
