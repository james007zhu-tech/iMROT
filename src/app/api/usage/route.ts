import { NextResponse } from "next/server";
import { prisma } from "@/lib/db";
import { sessionEmployeeCode } from "@/server/auth";
import { pathShape } from "@/lib/desire-path";

/** POST /api/usage — body: the address just opened. Counted per person, page shape and day (踩出来的路, 朱总 2026-12-19). */
export async function POST(req: Request) {
  const code = await sessionEmployeeCode().catch(() => null);
  if (!code) return new NextResponse(null, { status: 204 });
  const path = pathShape((await req.text()).slice(0, 400));
  const e = path ? await prisma.employee.findUnique({ where: { code }, select: { id: true, role: true, active: true } }) : null;
  if (path && e?.active) {
    const day = new Date(Date.now() + 7 * 3600_000).toISOString().slice(0, 10);
    await prisma.pageVisit.upsert({ where: { day_employeeId_path: { day, employeeId: e.id, path } }, create: { day, employeeId: e.id, role: e.role, path }, update: { count: { increment: 1 } } }).catch(() => {});
  }
  return new NextResponse(null, { status: 204 });
}
