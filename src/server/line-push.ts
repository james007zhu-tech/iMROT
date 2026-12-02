/**
 * Drain LineOutbox to the Worker's /push. Same HMAC as the inbound calls; the Worker uses `key` (the row id)
 * as X-Line-Retry-Key, so a retry does not spend the monthly quota twice. A 429 stops the rest of the month
 * and tells the internal Telegram alert bot (TELEGRAM_BOT_TOKEN + TELEGRAM_CHAT_ID). The body is a number
 * and a time only — no customer name, price, model or BOI, and no promised response time.
 */
import { prisma } from "@/lib/db";
import { lineQuotaKey, signBridge } from "@/lib/line-sign";
import type { LineKind } from "@/server/line-outbox";

let running = false;

async function alertInternal(text: string) {
  console.error(`[line] ${text}`);
  const token = process.env.TELEGRAM_BOT_TOKEN, chat = process.env.TELEGRAM_CHAT_ID;
  if (!token || !chat) return;
  try {
    const res = await fetch(`https://api.telegram.org/bot${token}/sendMessage`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ chat_id: chat, text: text.slice(0, 500) }),
      signal: AbortSignal.timeout(8000),
    });
    if (!res.ok) console.error(`[line] telegram ${res.status}`);
  } catch (e) { console.error("[line] telegram", (e as Error).message); }
}

async function destination(kind: string, ref: string, contactId: string): Promise<{ to: string; lang: string } | null> {
  if (kind === "REGISTER_RECEIVED") {
    const reg = await prisma.lineRegistration.findUnique({ where: { id: ref }, select: { lineUserId: true, locale: true } });
    return reg ? { to: reg.lineUserId, lang: reg.locale || "th" } : null;
  }
  const contact = await prisma.contact.findUnique({ where: { id: contactId }, select: { lineUserId: true, locale: true } });
  if (contact?.lineUserId) return { to: contact.lineUserId, lang: contact.locale || "th" };
  const reg = await prisma.lineRegistration.findUnique({ where: { id: ref }, select: { lineUserId: true, locale: true } });
  return reg ? { to: reg.lineUserId, lang: reg.locale || "th" } : null;
}

/** What the customer may see: a number, and when. Nothing that names them or the price. */
async function paramsOf(kind: LineKind, ref: string, at: Date): Promise<{ ref: string; when: string }> {
  const when = at.toISOString();
  if (kind === "QUOTE_READY" || kind === "REPAIR_DONE") return { ref, when };
  if (kind === "REGISTER_APPROVED") {
    const reg = await prisma.lineRegistration.findUnique({ where: { id: ref }, select: { customerId: true } });
    const customer = reg?.customerId ? await prisma.customer.findUnique({ where: { id: reg.customerId }, select: { code: true } }) : null;
    return { ref: customer?.code ?? ref.slice(-6).toUpperCase(), when };
  }
  if (kind === "REGISTER_RECEIVED") return { ref: ref.slice(-6).toUpperCase(), when };
  const req = await prisma.portalRequest.findUnique({ where: { id: ref }, select: { id: true, erNo: true, pickup: true, at: true } });
  const short = (req?.id ?? ref).slice(-6).toUpperCase();
  if (kind === "MACHINE_RECEIVED" && req?.erNo) return { ref: req.erNo, when };
  if (kind === "PICKUP_SET") {
    const arranged = (req?.pickup as { when?: string } | null)?.when;
    return { ref: short, when: arranged || when };
  }
  return { ref: short, when: req?.at.toISOString() ?? when };
}

export async function pushLineOutbox(opts?: { ids?: string[] }): Promise<{ sent: number; stopped?: boolean; skipped?: string }> {
  if (running) return { sent: 0, skipped: "busy" };
  const url = process.env.LINE_PUSH_URL, secret = process.env.BRIDGE_SECRET;
  if (!url || !secret) return { sent: 0, skipped: "unconfigured" };
  running = true;
  let sent = 0;
  try {
    const mark = lineQuotaKey();
    if (await prisma.lineOutbox.findFirst({ where: { error: mark }, select: { id: true } })) return { sent: 0, stopped: true };
    // `NOT error LIKE 'QUOTA:%'` is unknown when error is null, so an unsent row would never leave. Keep nulls, skip a quota mark.
    const rows = await prisma.lineOutbox.findMany({
      where: { sentAt: null, ...(opts?.ids ? { id: { in: opts.ids } } : {}), OR: [{ error: null }, { NOT: { error: { startsWith: "QUOTA:" } } }] },
      orderBy: { at: "asc" },
      take: 50,
    });
    for (const row of rows) {
      const dest = await destination(row.kind, row.ref, row.contactId);
      if (!dest) { await prisma.lineOutbox.update({ where: { id: row.id }, data: { error: "NO_LINE" } }); continue; }
      const params = await paramsOf(row.kind as LineKind, row.ref, row.at);
      const body = JSON.stringify({ to: dest.to, kind: row.kind, lang: dest.lang, params, key: row.id });
      const ts = String(Date.now());
      let res: Response;
      try {
        res = await fetch(url, {
          method: "POST",
          headers: { "content-type": "application/json", "x-bridge-ts": ts, "x-bridge-sig": signBridge(secret, ts, dest.to, body), "x-line-user": dest.to },
          body,
          signal: AbortSignal.timeout(12000),
        });
      } catch (e) {
        await prisma.lineOutbox.update({ where: { id: row.id }, data: { error: (e as Error).message.slice(0, 180) } });
        continue;
      }
      if (res.status === 429) {
        await prisma.lineOutbox.update({ where: { id: row.id }, data: { error: mark } });
        await alertInternal(`LINE monthly push quota reached (429). Further pushes are paused until next month (${mark.slice(6)}).`);
        return { sent, stopped: true };
      }
      if (res.ok) { await prisma.lineOutbox.update({ where: { id: row.id }, data: { sentAt: new Date(), error: null } }); sent++; }
      else await prisma.lineOutbox.update({ where: { id: row.id }, data: { error: `HTTP_${res.status}`.slice(0, 180) } });
    }
    return { sent };
  } finally { running = false; }
}
