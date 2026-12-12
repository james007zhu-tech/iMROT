/** What the bell shows once the engine is live. Shadow never reaches here. */
import { prisma } from "@/lib/db";
import { daysUntil } from "@/lib/notify";

export async function bellFromLoops(me: { id: string }, today = new Date()): Promise<{ ruleId: string; ref: string; href: string; who: string; days: number }[]> {
  const rows = await prisma.reminderEvent.findMany({
    where: { recipientId: me.id, status: { in: ["PENDING", "SENT", "ACKED"] } },
    orderBy: { dueAt: "asc" },
    take: 40,
  });
  return rows.map((r) => {
    const payload = (r.payload ?? {}) as { inv?: string; no?: string; customer?: string };
    const who = [payload.customer, payload.inv, payload.no].filter(Boolean).join(" ");
    return { ruleId: r.ruleId, ref: r.ref || r.sourceId, href: "/loops", who: who || r.ruleId, days: daysUntil(r.dueAt, today) };
  });
}
