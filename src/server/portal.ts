/**
 * 长期客户门户 (朱总 2026-12-02): the customer's own door and who may come through it.
 *   · a customer has an address (customer.ducheng-industrial.com/<slug>) and a prefix for its people's sign-in names;
 *   · a company may be handled by another customer's accounts (泰鼎立 by 鼎亨's purchasers): those accounts see both;
 *   · an account is opened by the MD or the customer's own sales person — the person then sets their own password
 *     through a one-time link. Nobody at DCiT types, sets or sees a customer's password.
 */
import { createHash, randomBytes } from "node:crypto";
import { prisma } from "@/lib/db";
import { hashPassword } from "@/lib/password";
import { INVITE_DAYS, RESERVED, doorCodeFree, nextPortalLogin, passwordProblem, prefixOk, slugOk } from "@/lib/portal";

const sha = (v: string) => createHash("sha256").update(v).digest("hex");
const audit = (actorId: string, action: string, target: string, detail?: object) => prisma.auditLog.create({ data: { actorId, action, target, detail: detail as object | undefined } });

/** The companies a portal account acts for: its own, and those handled by its accounts. */
export async function portalCompanies(customerId: string) {
  return prisma.customer.findMany({ where: { OR: [{ id: customerId }, { portalWithId: customerId }] }, orderBy: { code: "asc" }, select: { id: true, code: true, name: true, nameLocal: true, shortName: true, poPrefixes: true } });
}

/** MD: the customer's door — address, sign-in prefix, the company whose accounts also act for it, its order-number prefixes. */
export async function setPortalEntry(input: { customerCode: string; actorCode: string; slug?: string; prefix?: string; withCode?: string; poPrefixes?: string[] }) {
  const actor = await prisma.employee.findUniqueOrThrow({ where: { code: input.actorCode } });
  if (actor.role !== "MD" || !actor.active) throw new Error("NO_PERMISSION");
  const c = await prisma.customer.findUniqueOrThrow({ where: { code: input.customerCode } });
  const slug = input.slug?.trim().toLowerCase() || null, prefix = input.prefix?.trim().toUpperCase() || null;
  if (slug && (!slugOk(slug) || RESERVED.has(slug) || !doorCodeFree(slug))) throw new Error(`PORTAL_SLUG_BAD:${slug}`);
  if (prefix && !prefixOk(prefix)) throw new Error(`PORTAL_PREFIX_BAD:${prefix}`);
  if (slug && ((await prisma.customer.findFirst({ where: { portalSlug: slug, id: { not: c.id } } })) || (await prisma.supplier.findFirst({ where: { portalSlug: slug } })))) throw new Error(`PORTAL_SLUG_TAKEN:${slug}`);
  if (prefix && (await prisma.customer.findFirst({ where: { portalPrefix: prefix, id: { not: c.id } } }))) throw new Error(`PORTAL_PREFIX_TAKEN:${prefix}`);
  let withId: string | null = null;
  if (input.withCode?.trim()) {
    const w = await prisma.customer.findUnique({ where: { code: input.withCode.trim().toUpperCase() } });
    if (!w) throw new Error(`PORTAL_WITH_UNKNOWN:${input.withCode.trim()}`);
    // one level only: a company that is handled by another's accounts has no door of its own, and nobody is handled through it
    if (w.id === c.id || w.portalWithId || slug || prefix || (await prisma.customer.count({ where: { portalWithId: c.id } }))) throw new Error("PORTAL_WITH_CHAIN");
    withId = w.id;
  }
  const poPrefixes = [...new Set((input.poPrefixes ?? []).map((p) => p.trim()).filter(Boolean))];
  const saved = await prisma.customer.update({ where: { id: c.id }, data: { portalSlug: slug, portalPrefix: prefix, portalWithId: withId, poPrefixes } });
  await audit(actor.id, "PORTAL_ENTRY_SET", c.code, { slug, prefix, with: input.withCode?.trim() || null, poPrefixes });
  return saved;
}

/** Who may open, re-issue or close a customer's portal accounts: the MD, and the sales person the customer belongs to. */
async function accountActor(actorCode: string, customer: { salesId: string | null }) {
  const actor = await prisma.employee.findUniqueOrThrow({ where: { code: actorCode } });
  if (!actor.active || !(actor.role === "MD" || customer.salesId === actor.id)) throw new Error("NO_PERMISSION");
  return actor;
}
async function invite(contactId: string) {
  const token = randomBytes(24).toString("base64url");
  await prisma.contact.update({ where: { id: contactId }, data: { portalInviteHash: sha(token), portalInviteUntil: new Date(Date.now() + INVITE_DAYS * 86400_000) } });
  return token;
}

/**
 * Open a portal account for a contact: the next sign-in name of the customer (DHTH01 …) and a one-time link, shown
 * once to the colleague who opens it, by which the person sets their own password. A contact who has an account gets
 * a fresh link (the old password stops working: a forgotten password is the usual reason).
 */
export async function openPortalAccount(input: { contactId: string; actorCode: string }) {
  const k = await prisma.contact.findUniqueOrThrow({ where: { id: input.contactId }, include: { customer: { include: { entity: true } } } });
  const actor = await accountActor(input.actorCode, k.customer);
  let login = k.portalLogin;
  if (!login) {
    if (k.customer.portalWithId) throw new Error("PORTAL_WITH_HAS_NO_DOOR");
    if (!k.customer.portalPrefix) throw new Error("PORTAL_PREFIX_MISSING");
    const head = `${k.customer.portalPrefix}${k.customer.entity.countryCode}`;
    const taken = await prisma.contact.findMany({ where: { portalLogin: { startsWith: head, mode: "insensitive" } }, select: { portalLogin: true } });
    login = nextPortalLogin(k.customer.portalPrefix, k.customer.entity.countryCode, taken.map((t) => t.portalLogin!));
    await prisma.contact.update({ where: { id: k.id }, data: { portalLogin: login } });
  }
  await prisma.contact.update({ where: { id: k.id }, data: { portalPasswordHash: null } });
  const token = await invite(k.id);
  await audit(actor.id, k.portalLogin ? "PORTAL_ACCOUNT_REISSUED" : "PORTAL_ACCOUNT_OPENED", k.customer.code, { login });
  return { login, token, days: INVITE_DAYS };
}

/** Close an account: the name stays on the contact (what it did stays attributed), the door no longer opens for it. */
export async function closePortalAccount(input: { contactId: string; actorCode: string }) {
  const k = await prisma.contact.findUniqueOrThrow({ where: { id: input.contactId }, include: { customer: true } });
  const actor = await accountActor(input.actorCode, k.customer);
  await prisma.contact.update({ where: { id: k.id }, data: { portalPasswordHash: null, portalInviteHash: null, portalInviteUntil: null } });
  await audit(actor.id, "PORTAL_ACCOUNT_CLOSED", k.customer.code, { login: k.portalLogin });
}

/** The contact a one-time link belongs to, while it is good. */
export async function inviteOf(token: string) {
  if (!token) return null;
  const k = await prisma.contact.findUnique({ where: { portalInviteHash: sha(token) }, include: { customer: { select: { name: true, nameLocal: true, portalSlug: true } } } });
  return k && k.portalLogin && k.portalInviteUntil && k.portalInviteUntil > new Date() ? k : null;
}
/** The person sets their own password; the link is used up. */
export async function acceptPortalInvite(token: string, password: string) {
  const k = await inviteOf(token);
  if (!k) throw new Error("PORTAL_LINK_DEAD");
  const bad = passwordProblem(password, k.portalLogin!);
  if (bad) throw new Error(bad);
  await prisma.contact.update({ where: { id: k.id }, data: { portalPasswordHash: hashPassword(password), portalInviteHash: null, portalInviteUntil: null } });
  return { login: k.portalLogin! };
}
