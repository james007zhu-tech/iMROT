/**
 * DCiT 经营综合状态 (朱总 2026-12-20): three boards kept fully apart.
 *   设备看板 — machines only: how many, whose, which brands and kinds, what is being repaired. **No money, no people's
 *              names, nothing of our suppliers** — it is written so that it can be shown outside.
 *   经营看板 — the business itself (customers won, invoicing by customer / Sales / quarter): inside only, and only after
 *              the person typed their password again (auth.opsUnlocked).
 * The 客户看板 is the map (server/customer-map.ts).
 */
import { prisma } from "@/lib/db";
import { hasRole } from "@/lib/caps";
import { customersOf, mayMap } from "@/server/customer-map";
import type { Series } from "@/lib/metrics";
import type { BusinessMode, DocType } from "@prisma/client";

type Me = { id: string; code: string; role: string; extraRoles?: string[] | null };
const tally = <T,>(rows: T[], key: (r: T) => string, val: (r: T) => number = () => 1) => { const m = new Map<string, number>(); for (const r of rows) m.set(key(r), (m.get(key(r)) ?? 0) + val(r)); return m; };
const top = (m: Map<string, number>, n: number, rest = "…"): Series => { const s = [...m.entries()].sort((a, b) => b[1] - a[1]); const head = s.slice(0, n), tail = s.slice(n).reduce((a, x) => a + x[1], 0); const all = tail ? [...head, [rest, tail] as [string, number]] : head; return { labels: all.map((x) => x[0]), values: all.map((x) => x[1]) }; };
const monthKey = (d: Date) => new Date(d.getTime() + 7 * 3600_000).toISOString().slice(0, 7);

/** 设备看板: for every customer the person may see, or one of them (then split by plant). */
export async function deviceBoard(me: Me, customerCode?: string) {
  if (!mayMap(me)) return null;
  const scope = await customersOf(me, {});
  const customers = await prisma.customer.findMany({ where: { AND: [scope, { assets: { some: {} } }] }, orderBy: { name: "asc" }, select: { id: true, code: true, name: true } });
  const one = customerCode ? customers.find((c) => c.code === customerCode) ?? null : null;
  const where = { status: { not: "RETIRED" as const }, customer: one ? { id: one.id } : scope };
  const assets = await prisma.asset.findMany({ where, select: { type: true, status: true, createdAt: true, customerId: true, plant: { select: { code: true, name: true } }, model: { select: { series: { select: { brand: { select: { name: true } } } } } } } });
  const nameOf = new Map(customers.map((c) => [c.id, c.name]));
  const now = new Date(), y = now.getFullYear(), from = new Date(y, 0, 1);
  const months = Array.from({ length: 12 }, (_, i) => monthKey(new Date(y, now.getMonth() - 11 + i, 15)));
  const added = tally(assets, (a) => monthKey(a.createdAt));
  // 设备维修: this year's repair work, counted in documents — no amounts
  const order = { mode: { in: ["REPAIR", "PARTNER_REPAIR"] as BusinessMode[] }, customer: one ? { id: one.id } : scope };
  const doc = (type: DocType) => prisma.document.count({ where: { type, issuedAt: { gte: from }, voidedAt: null, serviceOrder: order } });
  const [reported, er, inth, quoted, rp, dn, open] = await Promise.all([
    prisma.serviceOrder.count({ where: { ...order, reportedAt: { gte: from } } }), doc("ER"), doc("IN"),
    prisma.serviceOrder.count({ where: { ...order, quoteSentAt: { gte: from } } }), doc("RP"),
    prisma.deliveryNote.count({ where: { status: { not: "DRAFT" }, deliverOn: { gte: from }, serviceOrder: order } }),
    prisma.serviceOrder.count({ where: { ...order, status: { notIn: ["CLOSED", "CANCELLED", "ACCEPTED", "INVOICED", "DECLINED"] } } }),
  ]);
  const repairsByType = await prisma.serviceOrderAsset.findMany({ where: { serviceOrder: { ...order, reportedAt: { gte: from } } }, select: { asset: { select: { type: true } } } });
  return {
    customers, one,
    total: assets.length, inService: assets.filter((a) => a.status === "IN_SERVICE").length, customerCount: new Set(assets.map((a) => a.customerId)).size, addedThisMonth: added.get(monthKey(now)) ?? 0,
    byOwner: one ? top(tally(assets, (a) => (a.plant ? `${a.plant.code} ${a.plant.name}` : "—")), 14) : top(tally(assets, (a) => nameOf.get(a.customerId ?? "") ?? "—"), 12),
    byBrand: top(tally(assets, (a) => a.model?.series.brand.name ?? "—"), 9),
    byType: tally(assets, (a) => a.type), byStatus: tally(assets, (a) => a.status),
    addedPerMonth: { labels: months, values: months.map((k) => added.get(k) ?? 0) } as Series,
    repair: { reported, er, inth, quoted, rp, dn, open }, repairsByType: tally(repairsByType, (r) => r.asset.type),
    year: y,
  };
}

/** Who may open the 经营看板 at all (before the password): the MD and finance — it is all money. */
export const mayOps = (me: Me) => hasRole(me, "MD", "FINANCE");

/** 经营看板 additions to the charts of the default dashboard: customers won, invoicing by customer, by Sales, by quarter (THB, before VAT). */
export async function opsBoard(me: Me) {
  if (!mayOps(me)) return null;
  const now = new Date(), y = now.getFullYear(), from = new Date(y, 0, 1);
  const week = new Date(now.getTime() - ((now.getDay() + 6) % 7) * 86_400_000); week.setHours(0, 0, 0, 0);
  const [customers, withAssets, thisMonth, thisWeek, inv] = await Promise.all([
    prisma.customer.count(), prisma.customer.count({ where: { assets: { some: {} } } }),
    prisma.customer.count({ where: { createdAt: { gte: new Date(y, now.getMonth(), 1) } } }), prisma.customer.count({ where: { createdAt: { gte: week } } }),
    prisma.taxInvoice.findMany({ where: { voidedAt: null, currency: "THB", issuedAt: { gte: from } }, select: { issuedAt: true, subtotal: true, serviceOrder: { select: { mode: true, customer: { select: { name: true } }, sales: { select: { name: true } }, createdBy: { select: { name: true } } } } } }),
  ]);
  const amt = (r: (typeof inv)[number]) => Number(r.subtotal);
  const q = [0, 0, 0, 0]; for (const r of inv) q[Math.floor(new Date(r.issuedAt.getTime() + 7 * 3600_000).getUTCMonth() / 3)] += amt(r);
  return { year: y, customers, withAssets, thisMonth, thisWeek, invoiced: Math.round(inv.reduce((a, r) => a + amt(r), 0)), invoices: inv.length, quarters: q.map((v) => Math.round(v)),
    byCustomer: top(new Map([...tally(inv, (r) => r.serviceOrder.customer.name, amt)].map(([k, v]) => [k, Math.round(v)])), 10),
    bySales: top(new Map([...tally(inv, (r) => r.serviceOrder.sales?.name ?? r.serviceOrder.createdBy?.name ?? "—", amt)].map(([k, v]) => [k, Math.round(v)])), 8),
    byMode: tally(inv, (r) => r.serviceOrder.mode, amt) };
}
