/**
 * 一张接收单，几张业务单 (朱总 2026-12-19: "这个 ERTH 没办法连到 QTTH … 这张 ERTH 里边有两个 QTTH，但实际上你这个是需要都关联上的").
 * A paper that takes in several machines (ERTH, also INTH) belongs to every order one of its machines went into: the
 * link is kept per machine on the machine's event. Document.serviceOrderId stays the single order when there is only one.
 */
import { prisma } from "@/lib/db";

export async function ordersOfDocs(nos: string[]): Promise<Map<string, string[]>> {
  const out = new Map<string, string[]>();
  if (!nos.length) return out;
  const evs = await prisma.assetEvent.findMany({ where: { sourceDocNo: { in: nos }, serviceOrderId: { not: null } }, select: { sourceDocNo: true, serviceOrder: { select: { no: true } } } });
  for (const e of evs) { const a = out.get(e.sourceDocNo!) ?? []; if (e.serviceOrder && !a.includes(e.serviceOrder.no)) a.push(e.serviceOrder.no); out.set(e.sourceDocNo!, a.sort()); }
  return out;
}
