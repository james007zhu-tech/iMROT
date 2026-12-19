/**
 * 合作伙伴价目表 (开发说明 §12; rules in src/lib/price-list.ts). The list hangs on the supplier file; only the MD and
 * purchasing import it. A change of price is a new version: the one before is closed and kept, and what was quoted
 * on it keeps its figures. The partner sees its own list in the portal, never another's.
 */
import type { Prisma } from "@prisma/client";
import { prisma } from "@/lib/db";
import { hasRole } from "@/lib/caps";
import { audit } from "@/server/audit";
import { parsePriceCsv, type PriceItem } from "@/lib/price-list";

export async function importPriceList(input: { actorCode: string; supplierId: string; csv: string; note?: string; source?: { name: string; url: string } }) {
  const actor = await prisma.employee.findUniqueOrThrow({ where: { code: input.actorCode } });
  if (!hasRole(actor, "MD", "PURCHASING")) throw new Error("NO_PERMISSION");
  const supplier = await prisma.supplier.findUniqueOrThrow({ where: { id: input.supplierId }, select: { id: true, code: true, currency: true } });
  const { items, bad } = parsePriceCsv(input.csv);
  if (bad.length) throw new Error(`PRICE_CSV_ROWS:${bad.slice(0, 20).join("、")}`);
  if (!items.length) throw new Error("PRICE_CSV_EMPTY");
  return prisma.$transaction(async (tx) => {
    const last = await tx.supplierPriceList.findFirst({ where: { supplierId: supplier.id }, orderBy: { version: "desc" }, select: { id: true, version: true } });
    const now = new Date();
    if (last) await tx.supplierPriceList.updateMany({ where: { supplierId: supplier.id, validTo: null }, data: { validTo: now } });
    const made = await tx.supplierPriceList.create({ data: { supplierId: supplier.id, version: (last?.version ?? 0) + 1, validFrom: now, currency: supplier.currency ?? "THB", note: input.note?.trim() || null, source: input.source as Prisma.InputJsonValue | undefined, importedById: actor.id,
      items: { create: items.map((i) => ({ group: i.group, name: i.name, keyType: i.keyType, keyValue: i.keyValue, poles: i.poles ?? null, frameSeries: i.frameSeries ?? null, hp: i.hp ?? null, unit: i.unit, price: i.price, note: i.note ?? null })) } } });
    await audit(actor.id, "PRICE_LIST_IMPORTED", supplier.code ?? supplier.id, { version: made.version, rows: items.length }, tx);
    return { version: made.version, rows: items.length };
  });
}

/** The list in force for a supplier (the open version), with its rows as the pure rules read them. */
export async function currentPriceList(supplierId: string): Promise<{ id: string; version: number; validFrom: Date; currency: string; items: PriceItem[] } | null> {
  const l = await prisma.supplierPriceList.findFirst({ where: { supplierId, validTo: null }, orderBy: { version: "desc" }, include: { items: true } });
  if (!l) return null;
  return { id: l.id, version: l.version, validFrom: l.validFrom, currency: l.currency, items: l.items.map((i) => ({ group: i.group, name: i.name, keyType: i.keyType, keyValue: i.keyValue, poles: i.poles, frameSeries: i.frameSeries, hp: i.hp, unit: i.unit, price: Number(i.price), note: i.note })) };
}
export async function priceListVersions(supplierId: string) {
  return prisma.supplierPriceList.findMany({ where: { supplierId }, orderBy: { version: "desc" }, select: { version: true, validFrom: true, validTo: true, note: true, _count: { select: { items: true } } } });
}
