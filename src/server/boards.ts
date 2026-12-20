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

/**
 * 原系统的历史数据也算进看板 (朱总 2026-12-20: "原系统的历史数据也要搞进来 尤其是维修记录这些东西"). The records of the old
 * system (LegacyDoc, imported 2026-11-23, read-only, their own numbers) stay what they are — nothing is copied or
 * renumbered — but the boards count them: inspection and repair reports on the 设备看板, tax invoices on the 经营看板.
 * The old invoices end 2026-11-20 and ours begin 2026-11-28, so nothing is counted twice.
 */
const fieldOf = (data: unknown, ...labels: string[]): string | null => {
  const f = (data as { fields?: [string, unknown][] } | null)?.fields;
  if (!Array.isArray(f)) return null;
  for (const l of labels) { const hit = f.find((x) => Array.isArray(x) && typeof x[0] === "string" && x[0].includes(l)); if (hit && hit[1] != null && String(hit[1]).trim()) return String(hit[1]).trim(); }
  return null;
};
const num = (v: string | null) => { const n = Number((v ?? "").replace(/[^0-9.\-]/g, "")); return Number.isFinite(n) ? n : 0; };
const OLD_MODE: [RegExp, BusinessMode][] = [[/电机维修|motor/i, "PARTNER_REPAIR"], [/国际贸易|international/i, "INTERNATIONAL_TRADE"], [/国内贸易|domestic/i, "DOMESTIC_TRADE"], [/维护|maintenance/i, "MAINTENANCE"], [/维修|repair/i, "REPAIR"]];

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
  // the old system's inspection and repair reports of the same year, for the same customers
  const oldDocs = await prisma.legacyDoc.findMany({ where: { kind: { in: ["INSPECTION", "REPAIR"] }, docDate: { gte: from }, ...(one ? { customerId: one.id } : hasRole(me, "MD") ? {} : { customer: scope }) }, select: { kind: true, docDate: true, customerId: true, data: true, asset: { select: { type: true } } } });
  const oldIn = oldDocs.filter((x) => x.kind === "INSPECTION"), oldRp = oldDocs.filter((x) => x.kind === "REPAIR");
  const newDocs = await prisma.document.findMany({ where: { type: { in: ["IN", "RP"] }, issuedAt: { gte: from }, voidedAt: null, serviceOrder: order }, select: { type: true, issuedAt: true } });
  const ymonths = Array.from({ length: now.getMonth() + 1 }, (_, i) => `${y}-${String(i + 1).padStart(2, "0")}`);
  const perMonth = (old: typeof oldDocs, type: DocType) => { const m = tally([...old.map((x) => monthKey(x.docDate!)), ...newDocs.filter((x) => x.type === type).map((x) => monthKey(x.issuedAt))], (k) => k); return { labels: ymonths.map((k) => k.slice(5)), values: ymonths.map((k) => m.get(k) ?? 0) } as Series; };
  const oldType = (x: (typeof oldDocs)[number]) => x.asset?.type ?? (/电机|motor/i.test(fieldOf(x.data, "设备类型", "ประเภทอุปกรณ์") ?? "") ? "MOTOR" : /触摸屏|HMI/i.test(fieldOf(x.data, "设备类型") ?? "") ? "HMI" : "VFD");
  const typeTally = tally(repairsByType, (r) => r.asset.type as string); for (const x of oldIn) typeTally.set(oldType(x), (typeTally.get(oldType(x)) ?? 0) + 1);
  const brandTally = tally(oldIn, (x) => (fieldOf(x.data, "品牌", "ยี่ห้อ") ?? "—").toUpperCase());
  return {
    customers, one,
    total: assets.length, inService: assets.filter((a) => a.status === "IN_SERVICE").length, customerCount: new Set(assets.map((a) => a.customerId)).size, addedThisMonth: added.get(monthKey(now)) ?? 0,
    byOwner: one ? top(tally(assets, (a) => (a.plant ? `${a.plant.code} ${a.plant.name}` : "—")), 14) : top(tally(assets, (a) => nameOf.get(a.customerId ?? "") ?? "—"), 12),
    byBrand: top(tally(assets, (a) => a.model?.series.brand.name ?? "—"), 9),
    byType: tally(assets, (a) => a.type), byStatus: tally(assets, (a) => a.status),
    addedPerMonth: { labels: months, values: months.map((k) => added.get(k) ?? 0) } as Series,
    // a machine with an old inspection report was reported and taken in: the first three steps count it; old repair reports count as repaired
    repair: { reported: reported + oldIn.length, er: er + oldIn.length, inth: inth + oldIn.length, quoted, rp: rp + oldRp.length, dn, open }, old: { inspections: oldIn.length, repairs: oldRp.length },
    repairsByType: typeTally, repairsByBrand: top(brandTally, 9), repairsByCustomer: one ? null : top(tally(oldIn.filter((x) => x.customerId && nameOf.has(x.customerId)), (x) => nameOf.get(x.customerId!)!), 10),
    inspectionsPerMonth: perMonth(oldIn, "IN"), repairsPerMonth: perMonth(oldRp, "RP"),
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
  // the old system's tax invoices of the year: 小计 (before VAT), its customer, its Sales, its kind of business — as written there
  const oldInv = (await prisma.legacyDoc.findMany({ where: { kind: "TAX_INVOICE", docDate: { gte: from } }, select: { docDate: true, amount: true, data: true, customer: { select: { name: true } } } }))
    .map((x) => { const sub = num(fieldOf(x.data, "小计")); const biz = fieldOf(x.data, "业务类型") ?? ""; return { issuedAt: x.docDate!, subtotal: sub || Number(x.amount ?? 0) / 1.07, serviceOrder: { mode: (OLD_MODE.find(([re]) => re.test(biz))?.[1] ?? "REPAIR") as BusinessMode, customer: { name: x.customer?.name ?? fieldOf(x.data, "客户", "Customer") ?? "—" }, sales: { name: (fieldOf(x.data, "销售") ?? "—").trim() } as { name: string } | null, createdBy: null as { name: string } | null } }; });
  const oldCount = oldInv.length, oldSum = Math.round(oldInv.reduce((a, r) => a + r.subtotal, 0));
  const all = [...inv.map((r) => ({ ...r, subtotal: Number(r.subtotal) })), ...oldInv];
  const amt = (r: (typeof all)[number]) => r.subtotal;
  const months = Array.from({ length: now.getMonth() + 1 }, (_, i) => `${y}-${String(i + 1).padStart(2, "0")}`), perMonth = tally(all, (r) => monthKey(r.issuedAt), amt);
  const q = [0, 0, 0, 0]; for (const r of all) q[Math.floor(new Date(r.issuedAt.getTime() + 7 * 3600_000).getUTCMonth() / 3)] += amt(r);
  return { year: y, customers, withAssets, thisMonth, thisWeek, invoiced: Math.round(all.reduce((a, r) => a + amt(r), 0)), invoices: all.length, old: { count: oldCount, sum: oldSum }, perMonth: { labels: months.map((k) => k.slice(5)), values: months.map((k) => Math.round(perMonth.get(k) ?? 0)) } as Series, quarters: q.map((v) => Math.round(v)),
    byCustomer: top(new Map([...tally(all, (r) => r.serviceOrder.customer.name, amt)].map(([k, v]) => [k, Math.round(v)])), 10),
    bySales: top(new Map([...tally(all, (r) => r.serviceOrder.sales?.name ?? r.serviceOrder.createdBy?.name ?? "—", amt)].map(([k, v]) => [k, Math.round(v)])), 8),
    byMode: tally(all, (r) => r.serviceOrder.mode, amt) };
}
