/**
 * Outbound LINE messages. One row per (kind, ref, contact) — the unique key is the dedupe, so a retried
 * save does not push twice. REGISTER_RECEIVED has no Contact yet: contactId holds the LineRegistration id,
 * and the sender resolves the LINE user from that row. Every other kind uses the Contact id.
 * The text the customer sees is only a number and a time (the Worker writes the sentence).
 */
import type { Prisma, PrismaClient } from "@prisma/client";
import { prisma } from "@/lib/db";

type Db = Prisma.TransactionClient | PrismaClient;
export type LineKind = "REGISTER_RECEIVED" | "REGISTER_APPROVED" | "REPAIR_RECEIVED" | "PICKUP_SET" | "MACHINE_RECEIVED" | "QUOTE_READY" | "REPAIR_DONE";

let timer: ReturnType<typeof setTimeout> | null = null;

/** Write the row if it is not there already. Returns whether this call created it. */
export async function enqueueLine(db: Db, input: { contactId: string; kind: LineKind; ref: string }): Promise<boolean> {
  const existing = await db.lineOutbox.findFirst({ where: { kind: input.kind, ref: input.ref, contactId: input.contactId }, select: { id: true } });
  if (existing) return false;
  await db.lineOutbox.create({ data: { contactId: input.contactId, kind: input.kind, ref: input.ref } });
  scheduleLinePush();
  return true;
}

/** Soon after a row is written, not only on the minute. LINE_PUSH=off leaves the row for `npm run line:push`. */
export function scheduleLinePush() {
  if (process.env.LINE_PUSH === "off" || timer) return;
  timer = setTimeout(() => {
    timer = null;
    void import("@/server/line-push").then((m) => m.pushLineOutbox()).catch((e) => console.error("[line] push", (e as Error).message));
  }, 1500);
  timer.unref?.();
}

/** Contacts on this order who have LINE: the person who reported it, and the portal request whose machines are on it. */
export async function notifyOrderStatus(db: Db, orderId: string, kind: "QUOTE_READY" | "REPAIR_DONE") {
  const order = await db.serviceOrder.findUnique({
    where: { id: orderId },
    select: { no: true, customerId: true, reportedById: true, assets: { select: { asset: { select: { code: true } } } } },
  });
  if (!order) return;
  const codes = new Set(order.assets.map((a) => a.asset.code));
  const ids = new Set<string>();
  if (order.reportedById) {
    const c = await db.contact.findUnique({ where: { id: order.reportedById }, select: { lineUserId: true } });
    if (c?.lineUserId) ids.add(order.reportedById);
  }
  if (codes.size) {
    const reqs = await db.portalRequest.findMany({ where: { customerId: order.customerId, kind: "REPAIR" }, select: { contactId: true, machines: true }, take: 200 });
    const linked = new Set((await db.contact.findMany({ where: { id: { in: [...new Set(reqs.map((r) => r.contactId))] }, lineUserId: { not: null } }, select: { id: true } })).map((c) => c.id));
    for (const r of reqs) {
      if (!linked.has(r.contactId)) continue;
      const machines = (r.machines as { assetCode?: string }[] | null) ?? [];
      if (machines.some((m) => m.assetCode && codes.has(m.assetCode))) ids.add(r.contactId);
    }
  }
  for (const contactId of ids) await enqueueLine(db, { contactId, kind, ref: order.no });
}

/** Portal-request hooks: only when this contact is actually on LINE. */
export async function enqueueForContact(contactId: string, kind: LineKind, ref: string) {
  const c = await prisma.contact.findUnique({ where: { id: contactId }, select: { lineUserId: true } });
  if (!c?.lineUserId) return;
  await enqueueLine(prisma, { contactId, kind, ref });
}
