/**
 * 电气设备仪表盘 (朱总 2026-12-25), the reading side: one small row per machine of the customer(s) an account acts for —
 * never the whole ledger record — plus the open orders and the last twelve months of requests. The figures themselves
 * are worked out in `lib/asset-dashboard` from these rows. Retired machines are not on the board.
 * Customer-facing: what a customer may see of its own equipment and its own orders; no cost, no price of ours.
 */
import { Prisma } from "@prisma/client";
import { prisma } from "@/lib/db";
import { categoryOf, prioOf, stageOf, type AssetFact } from "@/lib/asset-dashboard";

type Raw = { id: string; plantId: string | null; loc: string | null; type: string; ltype: string | null; kw: string | null; volt: string | null; stage: string | null; prio: string | null; modelId: string | null; plate: boolean; photo: boolean; load: string | null };
const OPEN = { notIn: ["CLOSED", "CANCELLED"] as never[] };

export async function assetFacts(customerIds: string[]): Promise<{ facts: AssetFact[]; plants: Map<string, string> }> {
  if (!customerIds.length) return { facts: [], plants: new Map() };
  const rows = await prisma.$queryRaw<Raw[]>(Prisma.sql`
    SELECT a.id, a."plantId", nullif(btrim(a.location), '') AS loc, a.type::text AS type,
           a.configuration->'legacy'->>'type' AS ltype, a.configuration->>'ratedPowerKw' AS kw, a.configuration->>'ratedVoltageV' AS volt,
           a.configuration->>'lifecycleStage' AS stage, a.configuration->>'priority' AS prio, a."modelId",
           (a."serialSource" = 'NAMEPLATE') AS plate, (a."nameplatePhoto" IS NOT NULL) AS photo, nullif(btrim(a."operatingConditions"->>'load'), '') AS load
    FROM "Asset" a WHERE a."customerId" IN (${Prisma.join(customerIds)}) AND a.status <> 'RETIRED'`);
  const [plantRows, models, openLinks] = await Promise.all([
    prisma.plant.findMany({ where: { customerId: { in: customerIds } }, select: { id: true, code: true, name: true } }),
    prisma.model.findMany({ where: { id: { in: [...new Set(rows.map((r) => r.modelId).filter((x): x is string => !!x))] } }, select: { id: true, series: { select: { name: true, brand: { select: { name: true } } } } } }),
    prisma.serviceOrderAsset.findMany({ where: { serviceOrder: { customerId: { in: customerIds }, status: OPEN } }, select: { assetId: true } }),
  ]);
  const plantCode = new Map(plantRows.map((p) => [p.id, p.code])), model = new Map(models.map((m) => [m.id, m.series])), open = new Set(openLinks.map((l) => l.assetId));
  const facts = rows.map((r): AssetFact => {
    const s = r.modelId ? model.get(r.modelId) : undefined, kw = r.kw != null && /^\d+(\.\d+)?$/.test(r.kw.trim()) ? Number(r.kw) : null;
    return { id: r.id, plant: r.plantId ? plantCode.get(r.plantId) ?? null : null, loc: r.loc, cat: categoryOf(r.ltype, r.type), kw, volt: r.volt && /^\d+(\.\d+)?$/.test(r.volt.trim()) ? String(Number(r.volt)) : null,
      stage: stageOf(r.stage), prio: prioOf(r.prio), brand: s?.brand.name ?? null, series: s ? `${s.brand.name} ${s.name}` : null, plate: r.plate, photo: r.photo, load: r.load, open: open.has(r.id) };
  });
  return { facts, plants: new Map(plantRows.map((p) => [p.code, p.name])) };
}

/** The customer's open orders (newest first) and how many requests came in each of the last twelve months. */
export async function serviceActivity(customerIds: string[], assetIds?: Set<string>) {
  const since = new Date(); since.setUTCDate(1); since.setUTCMonth(since.getUTCMonth() - 11); since.setUTCHours(0, 0, 0, 0);
  const orders = await prisma.serviceOrder.findMany({ where: { customerId: { in: customerIds }, OR: [{ status: OPEN }, { reportedAt: { gte: since } }] }, orderBy: { reportedAt: "desc" }, select: { no: true, status: true, mode: true, reportedAt: true, reportedSymptom: true, plant: { select: { code: true } }, assets: { select: { assetId: true, asset: { select: { code: true, location: true } } } } } });
  const mine = assetIds ? orders.filter((o) => o.assets.some((l) => assetIds.has(l.assetId))) : orders;
  const months: { key: string; n: number }[] = [];
  for (let i = 0; i < 12; i++) { const d = new Date(since); d.setUTCMonth(d.getUTCMonth() + i); months.push({ key: d.toISOString().slice(0, 7), n: 0 }); }
  for (const o of mine) { const m = months.find((x) => x.key === new Date(o.reportedAt.getTime() + 7 * 3600_000).toISOString().slice(0, 7)); if (m) m.n++; }
  const open = mine.filter((o) => o.status !== "CLOSED" && o.status !== "CANCELLED");
  return { open, months, byStatus: [...open.reduce((m, o) => m.set(o.status, (m.get(o.status) ?? 0) + 1), new Map<string, number>())].sort((a, b) => b[1] - a[1]) };
}
