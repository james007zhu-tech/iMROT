/**
 * LINE OA bridge (Worker at line.ducheng-industrial.com → OPTH).
 * A registration stays PENDING until a colleague approves it: a tax id already on file gets a new Contact
 * with lineUserId (nobody joins an existing customer by the application alone); a new company is filed
 * through the ordinary CRM path (DBD lookup, then the contact). A repair is a PortalRequest only —
 * no ServiceOrder and no ATH until the portal desk does what it already does.
 */
import { Prisma } from "@prisma/client";
import { z } from "zod";
import { prisma } from "@/lib/db";
import { thaiTaxIdOk } from "@/lib/intake";
import { emailOk } from "@/lib/supplier";
import { hasRole } from "@/lib/caps";
import { portalCompanies } from "@/server/portal";
import { audit } from "@/server/audit";
import { enqueueLine, type LineKind } from "@/server/line-outbox";

const clean = (v: unknown) => (typeof v === "string" ? v.trim() : "") || undefined;
const branchOf = (v?: string | null) => { const d = (v ?? "").replace(/\D/g, ""); return d ? d.padStart(5, "0").slice(-5) : "00000"; };

const RegisterBody = z.object({
  company: z.string().min(1),
  taxId: z.string().min(1),
  branch: z.string().optional(),
  contactName: z.string().min(1),
  title: z.string().optional(),
  phone: z.string().min(1),
  email: z.string().optional(),
  siteName: z.string().min(1),
  siteAddress: z.string().min(1),
  locale: z.string().optional(),
  lineName: z.string().optional(),
});

const Photo = z.union([z.string(), z.object({ name: z.string().optional(), url: z.string() })]);
const RepairBody = z.object({
  companyId: z.string().optional(),
  note: z.string().optional(),
  urgency: z.enum(["STOPPED", "DEGRADED", "NONE"]).optional(),
  machines: z.array(z.object({
    brand: z.string().optional(),
    model: z.string().optional(),
    serial: z.string().optional(),
    faultCode: z.string().optional(),
    photo: Photo.optional(),
  })).min(1),
});

function photoOf(p: z.infer<typeof Photo> | undefined): { name: string; url: string } | undefined {
  if (!p) return undefined;
  if (typeof p === "string") return { name: "photo.jpg", url: p };
  return { name: p.name?.trim() || "photo.jpg", url: p.url };
}

export async function lineMe(userId: string) {
  const contact = await prisma.contact.findUnique({
    where: { lineUserId: userId },
    select: { customerId: true, customer: { select: { code: true, name: true } } },
  });
  if (!contact) {
    const pending = await prisma.lineRegistration.findFirst({ where: { lineUserId: userId, status: "PENDING" }, select: { id: true } });
    return { status: pending ? "PENDING" as const : "NONE" as const };
  }
  const companies = await portalCompanies(contact.customerId);
  const plants = await prisma.plant.findMany({
    where: { customerId: { in: companies.map((c) => c.id) } },
    select: { id: true, name: true, customerId: true },
    orderBy: [{ customerId: "asc" }, { code: "asc" }],
  });
  return {
    status: "LINKED" as const,
    customer: { code: contact.customer.code, name: contact.customer.name },
    ...(companies.length > 1 ? { companies: companies.map((c) => ({ id: c.id, code: c.code, name: c.name })) } : {}),
    sites: plants.map((p) => ({ id: p.id, name: p.name, customerId: p.customerId })),
  };
}

export async function registerLine(userId: string, raw: unknown) {
  const d = RegisterBody.parse(raw);
  const taxId = d.taxId.replace(/[\s-]/g, "");
  if (!thaiTaxIdOk(taxId)) throw new Error(`TAX_ID_NOT_THAI:${taxId}`);
  const email = clean(d.email);
  if (email && !emailOk(email)) throw new Error(`EMAIL_BAD:${email}`);
  if (await prisma.contact.findUnique({ where: { lineUserId: userId }, select: { id: true } })) throw new Error("LINE_LINKED");
  if (await prisma.lineRegistration.findFirst({ where: { lineUserId: userId, status: "PENDING" }, select: { id: true } })) throw new Error("LINE_PENDING");
  const row = await prisma.$transaction(async (tx) => {
    const created = await tx.lineRegistration.create({
      data: {
        lineUserId: userId, lineName: clean(d.lineName), company: d.company.trim(), taxId, branch: clean(d.branch),
        contactName: d.contactName.trim(), title: clean(d.title), phone: d.phone.trim(), email, siteName: d.siteName.trim(),
        siteAddress: d.siteAddress.trim(), locale: clean(d.locale) ?? "th",
      },
    });
    // no Contact yet: the registration id stands in so the receipt can still be pushed, once
    await enqueueLine(tx, { contactId: created.id, kind: "REGISTER_RECEIVED", ref: created.id });
    return created;
  });
  return { id: row.id };
}

/** LINKED only. companyId is honoured when it is one of the companies this contact's account acts for (same rule as sendFiles). */
export async function repairFromLine(userId: string, raw: unknown) {
  const d = RepairBody.parse(raw);
  const contact = await prisma.contact.findUnique({ where: { lineUserId: userId }, select: { id: true, customerId: true } });
  if (!contact) throw new Error("LINE_NOT_LINKED");
  const companies = await portalCompanies(contact.customerId);
  const ids = companies.map((c) => c.id);
  const customerId = d.companyId && ids.includes(d.companyId) ? d.companyId : contact.customerId;
  const machines = d.machines.map((m, i) => ({
    line: i + 1, brand: clean(m.brand), model: clean(m.model), serial: clean(m.serial), faultCode: clean(m.faultCode),
    photo: photoOf(m.photo), state: "new" as const, doubt: true,
  }));
  const r = await prisma.portalRequest.create({
    data: {
      customerId, contactId: contact.id, kind: "REPAIR", status: "NEW", source: "LINE", urgency: d.urgency,
      note: clean(d.note), machines: machines as unknown as Prisma.InputJsonValue,
    },
  });
  await enqueueLine(prisma, { contactId: contact.id, kind: "REPAIR_RECEIVED", ref: r.id });
  return { ref: r.id.slice(-6).toUpperCase() };
}

/** Last ten requests and orders of the companies this LINE user may see. Numbers and status only. */
export async function lineRequests(userId: string) {
  const contact = await prisma.contact.findUnique({ where: { lineUserId: userId }, select: { customerId: true } });
  if (!contact) return null;
  const ids = (await portalCompanies(contact.customerId)).map((c) => c.id);
  const [reqs, orders] = await Promise.all([
    prisma.portalRequest.findMany({ where: { customerId: { in: ids }, status: { not: "DRAFT" } }, orderBy: { at: "desc" }, take: 10, select: { id: true, kind: true, status: true, at: true, urgency: true } }),
    prisma.serviceOrder.findMany({ where: { customerId: { in: ids } }, orderBy: { reportedAt: "desc" }, take: 10, select: { no: true, status: true, reportedAt: true } }),
  ]);
  const items = [
    ...reqs.map((r) => ({ type: "request" as const, ref: r.id.slice(-6).toUpperCase(), status: r.status, kind: r.kind, ...(r.urgency ? { urgency: r.urgency } : {}), at: r.at.toISOString() })),
    ...orders.map((o) => ({ type: "order" as const, ref: o.no, status: o.status, at: o.reportedAt.toISOString() })),
  ].sort((a, b) => (a.at < b.at ? 1 : -1)).slice(0, 10);
  return { items };
}

const maySales = (me: { role: string; extraRoles?: string[] | null }) => hasRole(me, "MD", "SALES");

/** Pending LINE registrations for the portal desk, with the customer the tax id already matches, if any. */
export async function pendingLineRegistrations() {
  const rows = await prisma.lineRegistration.findMany({ where: { status: "PENDING" }, orderBy: { at: "asc" } });
  const taxIds = [...new Set(rows.map((r) => r.taxId))];
  const customers = taxIds.length ? await prisma.customer.findMany({ where: { taxId: { in: taxIds } }, select: { code: true, name: true, taxId: true, branchCode: true } }) : [];
  return rows.map((r) => {
    const same = customers.filter((c) => c.taxId === r.taxId);
    const hit = same.find((c) => c.branchCode === branchOf(r.branch)) ?? same[0] ?? null;
    return { ...r, onFile: hit ? { code: hit.code, name: hit.name } : null };
  });
}

async function bindContact(customerId: string, reg: { lineUserId: string; contactName: string; title: string | null; phone: string; email: string | null; locale: string }) {
  if (await prisma.contact.findUnique({ where: { lineUserId: reg.lineUserId }, select: { id: true } })) throw new Error("LINE_TAKEN");
  return prisma.contact.create({ data: { customerId, name: reg.contactName, title: reg.title, phone: reg.phone, email: reg.email, lineUserId: reg.lineUserId, locale: reg.locale || "th" } });
}

/**
 * A colleague decides a LINE registration. Existing tax id → new contact on that customer.
 * Unknown tax id → DBD lookup, then the ordinary customer file, then the contact. Both write the audit log;
 * approval queues REGISTER_APPROVED.
 */
export async function decideLineRegistration(input: { id: string; actorCode: string; approve: boolean; note?: string }) {
  const actor = await prisma.employee.findUniqueOrThrow({ where: { code: input.actorCode }, include: { entity: true } });
  if (!actor.active || !maySales(actor)) throw new Error("NO_PERMISSION");
  const reg = await prisma.lineRegistration.findUniqueOrThrow({ where: { id: input.id } });
  if (reg.status !== "PENDING") throw new Error("LINE_GONE");
  if (!input.approve) {
    if (!input.note?.trim()) throw new Error("REASON_REQUIRED");
    await prisma.lineRegistration.update({ where: { id: reg.id }, data: { status: "REJECTED", note: input.note.trim(), handledById: actor.id, handledAt: new Date() } });
    await audit(actor.id, "LINE_REGISTER_REJECTED", reg.id, { company: reg.company, taxId: reg.taxId, note: input.note.trim() });
    return { customerCode: null as string | null };
  }
  const matches = await prisma.customer.findMany({ where: { taxId: reg.taxId }, select: { id: true, code: true, branchCode: true } });
  const branch = branchOf(reg.branch);
  const hit = matches.find((c) => c.branchCode === branch) ?? matches[0];
  let customerId: string, customerCode: string;
  if (hit) {
    customerId = hit.id; customerCode = hit.code;
  } else {
    const { lookupDbd, isClosedStatus } = await import("@/server/dbd");
    const { createCustomer } = await import("@/server/crm");
    let dbd: Awaited<ReturnType<typeof lookupDbd>> = null;
    try { dbd = await lookupDbd(reg.taxId); } catch (e) { console.warn(`[line] DBD ${reg.taxId}: ${(e as Error).message}`); }
    if (dbd && isClosedStatus(dbd.status)) throw new Error(`DBD_CLOSED:${dbd.status}`);
    const created = await createCustomer({
      actorCode: actor.code, entityCode: actor.entity.code, taxId: reg.taxId, branchCode: branch,
      name: dbd?.nameEn || reg.company, nameLocal: dbd?.nameTh || reg.company,
      phone: reg.phone, addressLocal: dbd?.addressTh || reg.siteAddress, addressEn: dbd?.addressEn, billingAddress: dbd?.addressTh || reg.siteAddress,
      registeredCapital: dbd?.registeredCapital, foundedAt: dbd?.foundedAt && /^\d{4}-\d{2}-\d{2}/.test(dbd.foundedAt) ? new Date(dbd.foundedAt) : undefined, source: "LINE",
      ...(dbd ? { dbd: { status: dbd.status, fetchedAt: new Date(), data: dbd.raw, values: { name: dbd.nameEn ?? "", nameLocal: dbd.nameTh ?? "", addressLocal: dbd.addressTh ?? "", phone: dbd.phone ?? "" } } } : {}),
      plants: [{ code: "P1", name: reg.siteName, address: reg.siteAddress }],
      contacts: [],
    });
    customerId = created.id; customerCode = created.code;
  }
  const contact = await bindContact(customerId, reg);
  await prisma.$transaction(async (tx) => {
    await tx.lineRegistration.update({ where: { id: reg.id }, data: { status: "APPROVED", customerId, contactId: contact.id, handledById: actor.id, handledAt: new Date() } });
    await tx.auditLog.create({ data: { actorId: actor.id, action: "LINE_REGISTER_APPROVED", target: customerCode, detail: { registration: reg.id, lineUserId: reg.lineUserId, taxId: reg.taxId, existing: !!hit } } });
    await enqueueLine(tx, { contactId: contact.id, kind: "REGISTER_APPROVED" satisfies LineKind, ref: reg.id });
  });
  return { customerCode };
}
