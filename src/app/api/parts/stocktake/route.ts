import { NextResponse } from "next/server";
import { prisma } from "@/lib/db";
import { sessionEmployeeCode } from "@/server/auth";
import { can } from "@/lib/caps";
import { byBin, inBin } from "@/lib/bin";
import { toCsv } from "@/lib/supplier";
import { localIso } from "@/lib/dates";

/**
 * 盘点表 (朱总 2026-12-02): the parts in the order one walks the shelves — place, part, what the system says is there,
 * and empty columns for the count and the difference. Quantities only, no amounts. ?loc=A / A-03 / - and ?q= as on the list.
 */
export async function GET(req: Request) {
  const code = await sessionEmployeeCode();
  const me = code ? await prisma.employee.findUnique({ where: { code } }) : null;
  if (!me?.active || !(can.stock(me) || can.purchasing(me))) return NextResponse.json({ error: "forbidden" }, { status: 403 });
  const u = new URL(req.url), q = u.searchParams.get("q") ?? "", loc = u.searchParams.get("loc") ?? "";
  const parts = await prisma.part.findMany({ where: q ? { OR: [{ sku: { contains: q, mode: "insensitive" } }, { name: { contains: q, mode: "insensitive" } }] } : undefined, select: { id: true, sku: true, name: true, nameLocal: true, unit: true, binLocation: true, brand: { select: { name: true } } } });
  const qty = new Map<string, number>();
  for (const g of await prisma.stockMovement.groupBy({ by: ["partId", "direction"], where: { partId: { not: null } }, _sum: { qty: true } })) qty.set(g.partId!, (qty.get(g.partId!) ?? 0) + (g.direction === "IN" ? 1 : -1) * Number(g._sum.qty ?? 0));
  const rows = parts.filter((p) => inBin(p.binLocation, loc)).sort(byBin);
  const csv = toCsv([["库位 Location", "SKU", "品名 Name", "品牌 Brand", "单位 Unit", "系统数量 System qty", "实盘数量 Counted", "差异 Difference", "备注 Note"], ...rows.map((p) => [p.binLocation ?? "", p.sku, [p.name, p.nameLocal].filter(Boolean).join(" / "), p.brand?.name ?? "", p.unit, Math.round((qty.get(p.id) ?? 0) * 1000) / 1000, "", "", ""])]);
  return new NextResponse(csv, { headers: { "content-type": "text/csv; charset=utf-8", "content-disposition": `attachment; filename="DCiT_stocktake_${loc && loc !== "-" ? `${loc.replace(/[^A-Za-z0-9-]/g, "")}_` : ""}${localIso(new Date())!.slice(0, 10)}.csv"` } });
}
