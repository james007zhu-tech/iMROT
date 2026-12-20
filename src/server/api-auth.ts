import { NextResponse } from "next/server";
import { prisma } from "@/lib/db";
import { sessionContactId, sessionEmployeeCode } from "@/server/auth";
import { can, stripMoney, ROLES6, ROLE_SHORT } from "@/lib/caps";
import { docTypeAllowed, mayOpenOrder, seesAllOrders } from "@/server/scope";

/** For API routes: a 401 response when nobody is signed in, else null. Portal contacts count as signed in when `allowPortal`. */
export async function requireSession(allowPortal = false): Promise<NextResponse | null> {
  if (await sessionEmployeeCode()) return null;
  if (allowPortal && (await sessionContactId())) return null;
  return notSignedIn();
}

/**
 * 401 for a call nobody is signed in for. These routes are the pages' own (a person's browser session); a 硅基员工's
 * work key does not open them — a caller that sent one is told where its key works instead of a bare "not signed in"
 * (朱总 2026-12-20: a bot tried its key on /api/service-orders and could not tell why it was refused).
 */
export async function notSignedIn(): Promise<NextResponse> {
  try {
    const { headers } = await import("next/headers");
    const { agentKeyIn } = await import("@/server/agent-keys");
    if (agentKeyIn(await headers())) return NextResponse.json({ error: "not signed in", code: "AGENT_KEY_WRONG_DOOR", message: "A work key (dk_…) opens /api/agent/v1 only. Send it as 'Authorization: Bearer <key>': GET /api/agent/v1/me (who you are), GET /api/agent/v1/tools (what you can call), POST /api/agent/v1/tools/<name> with the tool's JSON input. GET /api/agent/v1 explains it without a key.", use: "/api/agent/v1" }, { status: 401 });
  } catch { /* outside a request: the plain answer */ }
  return NextResponse.json({ error: "not signed in" }, { status: 401 });
}

export type SessionScope = { kind: "staff"; employeeCode: string } | { kind: "portal"; contactId: string; customerId: string; customerIds: string[] };

/** Who is asking: staff (sees everything) or a portal contact (sees only `customerId`). null = not signed in. */
export async function sessionScope(): Promise<SessionScope | null> {
  const staff = await sessionEmployeeCode();
  if (staff) return { kind: "staff", employeeCode: staff };
  const id = await sessionContactId();
  if (!id) return null;
  const c = await prisma.contact.findUnique({ where: { id }, select: { id: true, customerId: true, portalPasswordHash: true } });
  if (!c || !c.portalPasswordHash) return null;
  const group = await prisma.customer.findMany({ where: { OR: [{ id: c.customerId }, { portalWithId: c.customerId }] }, select: { id: true } });
  return { kind: "portal", contactId: c.id, customerId: c.customerId, customerIds: group.map((g) => g.id) };
}

/** May this session read document `no`? Portal contacts only their own customer's (a document with no customer is staff-only). */
export async function canReadDocument(scope: SessionScope, no: string): Promise<boolean> {
  if (scope.kind === "staff") return staffMayReadDocument(no);
  const doc = await prisma.document.findUnique({ where: { no }, select: { customerId: true } });
  return !!doc?.customerId && scope.customerIds.includes(doc.customerId);
}

/** The signed-in employee behind an API call, or null. */
export async function staffMe() {
  const code = await sessionEmployeeCode();
  return code ? prisma.employee.findUnique({ where: { code }, select: { id: true, code: true, role: true, extraRoles: true, approver: true, entityId: true } }) : null; // extra roles and the team-approver flag decide what may be opened (N-16: a supervisor could not open the team's RPTH)
}

/**
 * The request body with the actor set to whoever is signed in (需求清单 v3: 权限必须服务端强制). An API call acts as
 * its own session, never as the employee number it names — otherwise any role check behind it could be talked around.
 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any -- the server functions behind the routes validate the body themselves (zod)
export async function bodyAsSession(req: Request): Promise<any> {
  const me = await sessionEmployeeCode();
  const body = (await req.json()) as Record<string, unknown>;
  if (!me) throw new Error("NO_PERMISSION");
  for (const k of ["actorCode", "actorEmployeeCode", "createdByEmployeeCode"]) if (k in body || k === "actorCode") body[k] = me;
  return body;
}

/** A JSON answer without the figures the asker's role may not see. */
export async function jsonForSession(data: unknown, init?: { status?: number }) {
  const me = await staffMe();
  return NextResponse.json(me ? stripMoney(JSON.parse(JSON.stringify(data)), me) : data, init);
}

/** Staff may read a numbered document when their role may see that kind and — for the shop floor — the order is theirs. */
export async function staffMayReadDocument(no: string): Promise<boolean> {
  const me = await staffMe();
  if (!me) return false;
  return employeeMayReadDocument(me, no);
}
/** The same rule for an employee known otherwise (a 硅基员工 through its key). */
export async function employeeMayReadDocument(me: { id: string; role: string; extraRoles?: string[] | null; approver?: boolean | null }, no: string): Promise<boolean> {
  const doc = await prisma.document.findUnique({ where: { no }, select: { type: true, serviceOrderId: true, createdById: true } });
  if (!doc) { // not a registered document number (e.g. a report rendered from an order): the order pages decide
    if (await seesAllOrders(me)) return true;
    // a 硅基 KAM's own customer's quote (QTTH… is the order's number): the same line as the order itself (2026-12-20)
    const o = await prisma.serviceOrder.findUnique({ where: { no }, select: { id: true } });
    return !!o && docTypeAllowed(me, "QT") && mayOpenOrder(me, o.id);
  }
  if (!docTypeAllowed(me, doc.type)) return false;
  if (await seesAllOrders(me)) return true;
  return doc.serviceOrderId ? mayOpenOrder(me, doc.serviceOrderId) : doc.createdById === me.id;
}

/**
 * 派修单 v5 P1-13: why a signed-in employee may not open a document — "it is not yours to see" is 403 with the roles
 * it belongs to, and only a number that does not exist is 404. (A portal contact keeps getting 404: nothing is told
 * to the outside about other customers' numbers.)
 */
export async function staffDocumentRefusal(no: string): Promise<null | { status: 403; roles?: string; scope?: true } | { status: 404 }> {
  const me = await staffMe();
  if (!me) return { status: 404 };
  if (await staffMayReadDocument(no)) return null;
  const doc = await prisma.document.findUnique({ where: { no }, select: { type: true } });
  if (!doc) return { status: 404 };
  if (!docTypeAllowed(me, doc.type)) return { status: 403, roles: ["MD", ...ROLES6.filter((r) => r !== "MD" && docTypeAllowed(r, doc.type)).map((r) => ROLE_SHORT[r])].join(" / ") };
  return { status: 403, scope: true };
}

/** The answer for a document the session may not open: a small page with the reason (403), or 404. */
export async function documentRefusalResponse(scope: SessionScope, no: string): Promise<Response | null> {
  if (await canReadDocument(scope, no)) return null;
  const why = scope.kind === "staff" ? await staffDocumentRefusal(no) : { status: 404 as const };
  if (!why || why.status === 404) return Response.json({ error: "not found" }, { status: 404 });
  const { getTranslations } = await import("next-intl/server");
  const c = await getTranslations("common");
  const text = why.scope ? c("noAccessScope") : c("noAccess", { roles: why.roles ?? "MD" });
  return new Response(`<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>403</title><body style="font-family:Helvetica,Arial,sans-serif;background:#F4F7FB;margin:0;padding:40px 16px"><div data-no-access style="max-width:560px;margin:0 auto;background:#fff;border:1px solid #d5dbe5;border-radius:12px;padding:32px;text-align:center;color:#0B2A55;font-size:14px">${text.replace(/[<>&]/g, "")}</div></body>`, { status: 403, headers: { "content-type": "text/html; charset=utf-8" } });
}
