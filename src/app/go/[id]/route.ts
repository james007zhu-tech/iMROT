import { NextResponse } from "next/server";
import { prisma } from "@/lib/db";
import { sessionEmployeeCode } from "@/server/auth";
import { openDuty } from "@/server/agent";

/** A line of the ledger opened from the bell: marked seen (a receipt: read, done) and its page opened. Only one's own lines. */
export async function GET(req: Request, ctx: { params: Promise<{ id: string }> }) {
  const code = await sessionEmployeeCode();
  const back = (to: string) => NextResponse.redirect(new URL(to, req.url), 303);
  if (!code) return back("/login");
  const me = await prisma.employee.findUnique({ where: { code }, select: { id: true } });
  const href = me ? await openDuty((await ctx.params).id, me.id) : null;
  return back(href && href.startsWith("/") ? href : "/home");
}
