/**
 * 单据从哪里开始 (朱总 2026-11-29 22:55):
 *   · 检测报告 INTH starts from the machine (ATH) or from its receiving note (ERTH);
 *   · 报价 QTTH starts from an inspection (INTH — the usual way), from a receiving note (ERTH), or from the machine (ATH).
 * These are the two waiting lists behind those starts — newest first, "供销售第一时间找到自己的可报价订单" — within what
 * the person may see (their customers' machines, their own orders).
 */
import { prisma } from "@/lib/db";
import { can } from "@/lib/caps";
import { assetScope } from "@/server/scope";

type Me = Parameters<typeof assetScope>[0];
const assetSel = { select: { code: true, serialNumber: true, model: { select: { code: true, series: { select: { code: true, brand: { select: { name: true } } } } } }, customer: { select: { name: true } } } } as const;
const BEFORE_QUOTE = ["RECEIVED", "ASSIGNED", "DIAGNOSING", "QUOTE_PENDING"] as const;
export interface SourceRow { key: string; docNo: string; at: Date; assetCode: string; serial: string | null; model: string; customer: string; say: string; orderNo: string | null; tag?: "inspected" | "notInspected" }

const row = (me: Me, x: { no: string; at: Date; asset: { code: string; serialNumber: string | null; model: { code: string; series: { brand: { name: string } } | null } | null; customer: { name: string } | null }; say?: string | null; orderNo?: string | null }): SourceRow => ({
  key: `${x.no}:${x.asset.code}`, docNo: x.no, at: x.at, assetCode: x.asset.code, serial: x.asset.serialNumber, model: x.asset.model ? `${x.asset.model.series?.brand.name ?? ""} ${x.asset.model.code}`.trim() : "", customer: can.customerNames(me) ? x.asset.customer?.name ?? "" : "", say: (x.say ?? "").slice(0, 120), orderNo: x.orderNo ?? null,
});

/** Machines taken in on an ERTH (newest first). `forQuote`: those whose order has no quote yet; else: those not inspected since. */
export async function receivedWaiting(me: Me, forQuote: boolean): Promise<SourceRow[]> {
  const scope = await assetScope(me);
  const evs = await prisma.assetEvent.findMany({
    where: { type: "RECEIVED_WORKSHOP", sourceDocNo: { not: null }, asset: { AND: [scope, { status: { not: "RETIRED" } }] }, OR: [{ serviceOrderId: null }, { serviceOrder: forQuote ? { status: { in: [...BEFORE_QUOTE] }, lines: { none: {} }, decline: null } : { status: { in: ["RECEIVED", "ASSIGNED", "DIAGNOSING"] }, decline: null } }] },
    orderBy: { occurredAt: "desc" }, take: 60,
    select: { sourceDocNo: true, occurredAt: true, assetId: true, summary: true, payload: true, asset: assetSel, serviceOrder: { select: { no: true } } },
  });
  // an ERTH whose paper was voided is not a start
  const live = new Set((await prisma.document.findMany({ where: { no: { in: evs.map((e) => e.sourceDocNo!) }, voidedAt: null }, select: { no: true } })).map((d) => d.no));
  const insp = await prisma.inspection.findMany({ where: { assetId: { in: evs.map((e) => e.assetId) }, draft: false }, select: { assetId: true, inspectedAt: true } });
  // a machine with no order that was received, then quoted on a later order, is not waiting any more
  const later = await prisma.serviceOrderAsset.findMany({ where: { assetId: { in: evs.filter((e) => !e.serviceOrder).map((e) => e.assetId) }, serviceOrder: { lines: { some: {} } } }, select: { assetId: true, serviceOrder: { select: { reportedAt: true } } } });
  const out: SourceRow[] = [];
  for (const e of evs) {
    if (!live.has(e.sourceDocNo!)) continue;
    const inspected = insp.some((i) => i.assetId === e.assetId && i.inspectedAt >= e.occurredAt);
    if (!forQuote && inspected) continue;
    if (!e.serviceOrder && later.some((l) => l.assetId === e.assetId && l.serviceOrder.reportedAt >= e.occurredAt)) continue;
    out.push({ ...row(me, { no: e.sourceDocNo!, at: e.occurredAt, asset: e.asset, say: (e.payload as { fault?: string } | null)?.fault ?? e.summary, orderNo: e.serviceOrder?.no }), tag: inspected ? "inspected" : "notInspected" });
  }
  return out.slice(0, 40);
}

/** Issued inspections whose machine has no quote yet (newest first): on no order, or on an order still without quote lines. */
export async function inspectedWaitingQuote(me: Me): Promise<SourceRow[]> {
  const scope = await assetScope(me);
  const list = await prisma.inspection.findMany({
    where: { draft: false, asset: { AND: [scope, { status: { not: "RETIRED" } }] }, OR: [{ serviceOrderId: null }, { serviceOrder: { status: { in: [...BEFORE_QUOTE] }, lines: { none: {} }, decline: null } }] },
    orderBy: { inspectedAt: "desc" }, take: 60,
    select: { no: true, inspectedAt: true, assetId: true, findings: true, probableCause: true, asset: assetSel, serviceOrder: { select: { no: true } } },
  });
  const later = await prisma.serviceOrderAsset.findMany({ where: { assetId: { in: list.filter((i) => !i.serviceOrder).map((i) => i.assetId) }, serviceOrder: { lines: { some: {} } } }, select: { assetId: true, serviceOrder: { select: { reportedAt: true } } } });
  return list.filter((i) => i.serviceOrder || !later.some((l) => l.assetId === i.assetId && l.serviceOrder.reportedAt >= i.inspectedAt))
    .map((i) => row(me, { no: i.no, at: i.inspectedAt, asset: i.asset, say: [i.findings, i.probableCause].filter(Boolean).join(" → "), orderNo: i.serviceOrder?.no })).slice(0, 40);
}
