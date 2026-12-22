/**
 * Session: employee login (OPD) and portal contact login (CRM). Cookie-based, httpOnly, 7 days.
 * Phase 1 is deliberately simple: email + password (scrypt). SSO can replace signIn later without touching callers.
 */
import { cookies, headers } from "next/headers";
import { overHttps } from "@/server/login-guard";
import { ADMIN_MARK } from "@/lib/portal";
import { createHmac } from "node:crypto";
import { redirect } from "next/navigation";
import { prisma } from "@/lib/db";
import { hashPassword, verifyPassword } from "@/lib/password";
export { hashPassword, verifyPassword };

const SECRET = process.env.SESSION_SECRET ?? "dev-secret-change-me";
const COOKIE = "dcit_session";
const PORTAL_COOKIE = "dcit_portal";

function sign(payload: string): string {
  return `${payload}.${createHmac("sha256", SECRET).update(payload).digest("hex")}`;
}
function verify(token: string | undefined): string | null {
  if (!token) return null;
  const i = token.lastIndexOf(".");
  if (i < 0) return null;
  const payload = token.slice(0, i);
  return sign(payload) === token ? payload : null;
}

/** Why a sign-in failed is told to the person (an internal system: knowing "no such address" from "wrong password" ends the guessing). */
export type SignIn = "ok" | "no-account" | "inactive" | "wrong-password";
export async function signInEmployee(email: string, password: string): Promise<SignIn> {
  // a phone keyboard may capitalise the first letter or leave a space: the address is matched whatever its case
  const e = await prisma.employee.findFirst({ where: { email: { equals: email.trim(), mode: "insensitive" } } });
  // what a phone keyboard does to a password: a space after it, full-width letters from a Chinese input method.
  // The password as typed is tried first, then the same characters in their plain form.
  const plain = password.normalize("NFKC").trim();
  // 硅基员工不登录网页 (朱总 2026-12-16): a bot works with its own key (or, 芒果, inside the system) — never with a password
  const good = !!e && e.active && e.kind !== "SILICON" && (verifyPassword(password, e.passwordHash) || (plain !== password && verifyPassword(plain, e.passwordHash)));
  if (!good) {
    // why a sign-in failed, without the password itself (2026-11-15: "same name, same password" failed on a phone only)
    const h = await headers();
    console.warn(`[login-fail] ${new Date().toISOString()} why=${!e ? "no-account" : !e.active ? "inactive" : "wrong-password"} email=${JSON.stringify(email)} pw.len=${password.length} pw.plain.len=${plain.length} pw.nonAscii=${/[^\x20-\x7e]/.test(password)} ua=${JSON.stringify((h.get("user-agent") ?? "").slice(0, 140))}`);
    return !e ? "no-account" : !e.active ? "inactive" : "wrong-password";
  }
  (await cookies()).set(COOKIE, sign(`${e!.code}|${Date.now()}`), { httpOnly: true, sameSite: "lax", secure: await overHttps(), path: "/", maxAge: 7 * 86400 });
  await prisma.employee.update({ where: { id: e!.id }, data: { lastLoginAt: new Date() } }).catch(() => undefined); // shown on the ETH file
  return "ok";
}
/** Whether an address belongs to a member of staff (the portal door sends staff to their own sign-in). */
export async function isStaffEmail(email: string): Promise<boolean> {
  return !!(await prisma.employee.findFirst({ where: { email: { equals: email.trim(), mode: "insensitive" } }, select: { id: true } }));
}
export async function signOut() { (await cookies()).delete(COOKIE); }

/**
 * Dev-only login bypass. Off unless DEV_AUTH_BYPASS=on outside production, and never while a portal contact is signed in:
 * the old default (DEV_EMPLOYEE_CODE alone, copied from .env.example) made every request — portal ones included — act as the MD,
 * which broke portal isolation (trial 2026-11-05).
 */
async function devEmployeeCode(): Promise<string | null> {
  if (process.env.NODE_ENV === "production" || process.env.DEV_AUTH_BYPASS !== "on") return null;
  if (verify((await cookies()).get(PORTAL_COOKIE)?.value)) return null;
  return process.env.DEV_EMPLOYEE_CODE ?? null;
}

/** Signed-in employee code without redirecting (for API routes). */
export async function sessionEmployeeCode(): Promise<string | null> {
  const payload = verify((await cookies()).get(COOKIE)?.value);
  if (!payload) return devEmployeeCode();
  // A session ends when its owner's password changes after it began, or the account is switched off
  // (朱总 2026-11-15: after a password change the other devices stayed signed in — the old password kept "working").
  const [code, at] = payload.split("|");
  const e = await prisma.employee.findUnique({ where: { code }, select: { active: true, passwordChangedAt: true } });
  if (!e || !e.active || (e.passwordChangedAt && Number(at) < e.passwordChangedAt.getTime())) return null;
  return code;
}
/** After its owner changed the password on this device: this device stays signed in, with a session newer than the change. */
export async function renewSession(code: string) {
  (await cookies()).set(COOKIE, sign(`${code}|${Date.now() + 1000}`), { httpOnly: true, sameSite: "lax", secure: await overHttps(), path: "/", maxAge: 7 * 86400 });
}
/** Signed-in portal contact id without redirecting. */
export async function sessionContactId(): Promise<string | null> {
  const payload = verify((await cookies()).get(PORTAL_COOKIE)?.value);
  return payload?.split("|")[0] ?? null;
}

/** Signed-in employee, or redirect to /login. */
export async function currentEmployee() {
  const code = await sessionEmployeeCode();
  if (!code) redirect("/login");
  const e = await prisma.employee.findUnique({ where: { code } });
  if (!e || !e.active) redirect("/login");
  // 月底前全开 (朱总 2026-12-19): past the day, the person's extra roles go back to their own
  return e.openUntil && e.openUntil <= new Date() ? (await import("@/server/open-period")).closeIfDue(e) : e;
}

export async function signInContact(login: string, password: string): Promise<boolean> {
  const c = await prisma.contact.findUnique({ where: { portalLogin: login } });
  if (!c || !verifyPassword(password, c.portalPasswordHash)) return false;
  (await cookies()).set(PORTAL_COOKIE, sign(`${c.id}|${Date.now()}`), { httpOnly: true, sameSite: "lax", secure: await overHttps(), path: "/", maxAge: 7 * 86400 });
  return true;
}
export async function signOutContact() { const jar = await cookies(); jar.delete(PORTAL_COOKIE); jar.delete(DOOR_COOKIE); }

// ── 管理员进门 (朱总 2026-12-22: "我的账号就是超级管理员账号，内外系统都可以登录") ──
// The MD may enter any company's door of the portal and act for it. The door cookie says WHICH door (C = a customer,
// S = a supplier) and WHO; it only counts together with that same MD's own staff session on this host. Whatever is
// written this way carries ADMIN_MARK and the MD's name — never the name of a person of the customer or the supplier.
const DOOR_COOKIE = "dcit_door";
export { ADMIN_MARK };
export async function enterDoorAsAdmin(kind: "C" | "S", id: string): Promise<boolean> {
  const code = await sessionEmployeeCode();
  const e = code ? await prisma.employee.findUnique({ where: { code }, select: { id: true, role: true, active: true } }) : null;
  if (!e || !e.active || e.role !== "MD") return false;
  (await cookies()).set(DOOR_COOKIE, sign(`${kind}|${id}|${code}|${Date.now()}`), { httpOnly: true, sameSite: "lax", secure: await overHttps(), path: "/", maxAge: 8 * 3600 });
  await prisma.auditLog.create({ data: { actorId: e.id, action: "PORTAL_ADMIN_ENTER", target: id, detail: { door: kind === "C" ? "customer" : "supplier" } } });
  return true;
}
/** The MD behind an open door of this kind, or null. */
export async function doorAdmin(kind: "C" | "S"): Promise<{ doorId: string; code: string; name: string; plain: string } | null> {
  const [k, id, code] = (verify((await cookies()).get(DOOR_COOKIE)?.value) ?? "").split("|");
  if (k !== kind || !id || !code || (await sessionEmployeeCode()) !== code) return null;
  const e = await prisma.employee.findUnique({ where: { code }, select: { role: true, active: true, name: true } });
  return e && e.active && e.role === "MD" ? { doorId: id, code, name: `${ADMIN_MARK} · ${e.name}`, plain: e.name } : null;
}

/** Portal: the contact and the customer whose data they may see — nothing else. */
export async function currentContact() {
  const payload = verify((await cookies()).get(PORTAL_COOKIE)?.value);
  const id = payload?.split("|")[0];
  const real = id ? await prisma.contact.findUnique({ where: { id }, include: { customer: true } }) : null;
  // 管理员进门: no customer's person is signed in here, the MD came in by this customer's door
  const boss = real?.portalPasswordHash ? null : await doorAdmin("C");
  const house = boss ? await prisma.customer.findUnique({ where: { id: boss.doorId } }) : null;
  const acting = boss && house ? ({ id: `admin:${boss.code}`, customerId: house.id, customer: house, name: boss.name, portalLogin: boss.code, portalPasswordHash: "admin", phone: null, email: null, locale: null, title: null } as unknown as NonNullable<typeof real>) : null;
  const c = acting ?? real;
  // an account that was closed (no password any more) is signed out wherever it still has a cookie
  if (!c || !c.portalPasswordHash) redirect("/portal/login");
  // 长期客户门户 (朱总 2026-12-02): the same purchasers act for the companies handled by their accounts (鼎亨 + 泰鼎立)
  const companies = await prisma.customer.findMany({ where: { OR: [{ id: c.customerId }, { portalWithId: c.customerId }] }, orderBy: { code: "asc" }, select: { id: true, code: true, name: true, nameLocal: true, shortName: true, poPrefixes: true } });
  return { ...c, companies, customerIds: companies.map((x) => x.id), admin: acting ? `${boss!.code} ${boss!.plain}` : null };
}

// ── 供应商门户: a person at a supplier (SupplierLogin). A cookie of its own: never a staff or a customer session. ──
const PARTNER_COOKIE = "dcit_partner";
export async function signInPartner(login: string, password: string): Promise<boolean> {
  const l = await prisma.supplierLogin.findUnique({ where: { login: login.trim().toUpperCase() }, include: { supplier: { select: { active: true } } } });
  if (!l || !l.supplier.active || !verifyPassword(password, l.passwordHash)) return false;
  await prisma.supplierLogin.update({ where: { id: l.id }, data: { seenAt: new Date() } });
  (await cookies()).set(PARTNER_COOKIE, sign(`${l.id}|${Date.now()}`), { httpOnly: true, sameSite: "lax", secure: await overHttps(), path: "/", maxAge: 7 * 86400 });
  return true;
}
export async function signOutPartner() { const jar = await cookies(); jar.delete(PARTNER_COOKIE); jar.delete(DOOR_COOKIE); }
/** Partner portal: the person and the supplier whose papers they may see — nothing else. */
export async function currentPartner() {
  const id = verify((await cookies()).get(PARTNER_COOKIE)?.value)?.split("|")[0];
  const pick = { id: true, code: true, name: true, nameLocal: true, active: true, currency: true } as const;
  const real = id ? await prisma.supplierLogin.findUnique({ where: { id }, include: { supplier: { select: pick } } }) : null;
  if (real?.passwordHash && real.supplier.active) return { ...real, admin: null as string | null };
  // 管理员进门: the MD came in by this supplier's door — the sign-in name on record is his employee code, the name says 代办
  const boss = await doorAdmin("S");
  const supplier = boss ? await prisma.supplier.findUnique({ where: { id: boss.doorId }, select: pick }) : null;
  if (!boss || !supplier) redirect("/partner/login");
  return { id: `admin:${boss.code}`, supplierId: supplier.id, supplier, name: boss.name, phone: null, login: boss.code, passwordHash: "admin", inviteHash: null, inviteUntil: null, seenAt: null, createdAt: new Date(), admin: boss.code as string | null };
}

/** The same for an address that answers with a file, not a page: the partner's sign-in, or null — never a redirect. */
export async function partnerSession(): Promise<{ id: string; supplierId: string } | null> {
  const id = verify((await cookies()).get(PARTNER_COOKIE)?.value)?.split("|")[0];
  const l = id ? await prisma.supplierLogin.findUnique({ where: { id }, select: { id: true, supplierId: true, passwordHash: true, supplier: { select: { active: true } } } }) : null;
  if (l && l.passwordHash && l.supplier.active) return { id: l.id, supplierId: l.supplierId };
  const boss = await doorAdmin("S");
  return boss ? { id: `admin:${boss.code}`, supplierId: boss.doorId } : null;
}

const REVEAL_COOKIE = "dcit_reveal";
const REVEAL_MS = 5 * 60 * 1000;

/** After a password re-check: show this customer's contacts in full for five minutes. */
export async function grantReveal(employeeCode: string, customerCode: string) {
  (await cookies()).set(REVEAL_COOKIE, sign(`${employeeCode}|${customerCode}|${Date.now() + REVEAL_MS}`), { httpOnly: true, sameSite: "lax", secure: await overHttps(), path: "/", maxAge: REVEAL_MS / 1000 });
}
export async function revealActive(customerCode: string): Promise<boolean> {
  const p = verify((await cookies()).get(REVEAL_COOKIE)?.value);
  if (!p) return false;
  const [emp, cust, until] = p.split("|");
  return cust === customerCode && Number(until) > Date.now() && emp === (await sessionEmployeeCode());
}

// ───────────── 经营看板要再输一次密码 (朱总 2026-12-20: "经营看板是对内的，需要再次输入密码才能查看") ─────────────
const OPS_COOKIE = "dcit_ops", OPS_MINUTES = 30;
const opsTries = new Map<string, number[]>();
/** Is the business board open for the signed-in person right now? (their own password, typed again within the last 30 minutes) */
export async function opsUnlocked(): Promise<boolean> {
  const me = await sessionEmployeeCode();
  const p = verify((await cookies()).get(OPS_COOKIE)?.value);
  if (!me || !p) return false;
  const [code, until] = p.split("|");
  return code === me && Number(until) > Date.now();
}
/** The signed-in person types their own password again: right → the board opens for 30 minutes on this device. Five wrong tries in ten minutes and it waits. */
export async function unlockOps(password: string): Promise<"ok" | "wrong" | "wait"> {
  const code = await sessionEmployeeCode();
  if (!code) return "wrong";
  const now = Date.now(), tries = (opsTries.get(code) ?? []).filter((t) => now - t < 600_000);
  if (tries.length >= 5) return "wait";
  const e = await prisma.employee.findUnique({ where: { code }, select: { passwordHash: true, active: true, kind: true } });
  const plain = password.normalize("NFKC").trim();
  const good = !!e && e.active && e.kind !== "SILICON" && !!e.passwordHash && (verifyPassword(password, e.passwordHash) || (plain !== password && verifyPassword(plain, e.passwordHash)));
  if (!good) { tries.push(now); opsTries.set(code, tries); console.warn(`[ops-unlock-fail] ${new Date().toISOString()} ${code}`); return "wrong"; }
  opsTries.delete(code);
  (await cookies()).set(OPS_COOKIE, sign(`${code}|${now + OPS_MINUTES * 60_000}`), { httpOnly: true, sameSite: "strict", secure: await overHttps(), path: "/", maxAge: OPS_MINUTES * 60 });
  return "ok";
}
export async function lockOps() { (await cookies()).delete(OPS_COOKIE); }
