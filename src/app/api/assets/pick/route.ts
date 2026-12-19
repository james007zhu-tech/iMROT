import { NextResponse } from "next/server";
import { Prisma } from "@prisma/client";
import { prisma } from "@/lib/db";
import { currentEmployee } from "@/server/auth";
import { assetScope } from "@/server/scope";
import { pickRow } from "@/lib/asset-pick-row";

/**
 * GET /api/assets/pick?customer=<id>&q=  — the machines a new order can be about, for the picker (2026-11-19 import:
 * 14,839 machines, 8,762 at one customer — the form no longer carries them all). Same scope as the form itself.
 * Without a customer only a search finds anything; at most LIMIT rows, with the total so the picker can say "type more".
 */
const LIMIT = 300;
export async function GET(req: Request) {
  const me = await currentEmployee().catch(() => null);
  if (!me) return NextResponse.json({ error: "UNAUTHENTICATED" }, { status: 401 });
  const u = new URL(req.url), customerId = u.searchParams.get("customer") || undefined, q = (u.searchParams.get("q") ?? "").trim();
  if (!customerId && q.length < 3) return NextResponse.json({ total: 0, rows: [] });
  // 模糊匹配 (朱总 2026-12-19): every word typed must be found somewhere on the machine — 编号、序列号、位置、型号 — and
  // spaces, dashes and dots do not count on either side, so "j4350" finds MR-J4-350B and "big03" finds BIG-0300
  let found: string[] | undefined;
  if (q) {
    const words = q.toLowerCase().split(/\s+/).map((w) => w.replace(/[\s\-_.·,，、/\\()（）%]+/g, "")).filter(Boolean).slice(0, 6);
    if (words.length) {
      const text = Prisma.sql`regexp_replace(lower(a.code || ' ' || a."serialNumber" || ' ' || coalesce(a.location, '') || ' ' || coalesce(m.code, '')), '[[:space:]_.·,，、/\\()（）-]+', '', 'g')`;
      const rows = await prisma.$queryRaw<{ id: string }[]>(Prisma.sql`select a.id from "Asset" a left join "Model" m on m.id = a."modelId" where ${customerId ? Prisma.sql`a."customerId" = ${customerId}` : Prisma.sql`true`} and ${Prisma.join(words.map((w) => Prisma.sql`${text} like ${"%" + w.replace(/[\\_]/g, "") + "%"}`), " and ")} limit 3000`);
      found = rows.map((r) => r.id);
    }
  }
  const where = { AND: [await assetScope(me), { status: { not: "RETIRED" as const } }, customerId ? { customerId } : {}, found ? { id: { in: found } } : {}] };
  const [total, list] = await Promise.all([prisma.asset.count({ where }), prisma.asset.findMany({ where, take: LIMIT, orderBy: [{ plant: { code: "asc" } }, { code: "asc" }],
    select: { code: true, serialNumber: true, location: true, customerId: true, customer: { select: { name: true } }, plant: { select: { code: true, name: true } }, model: { select: { code: true } } } })]);
  return NextResponse.json({ total, rows: list.map((a) => pickRow(a)) });
}
