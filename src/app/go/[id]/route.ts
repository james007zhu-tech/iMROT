import { NextResponse } from "next/server";
import { prisma } from "@/lib/db";
import { sessionEmployeeCode } from "@/server/auth";
import { openDuty } from "@/server/agent";

/** A line of the ledger opened from the bell: marked seen (a receipt: read, done) and its page opened. Only one's own lines. */
export async function GET(_req: Request, ctx: { params: Promise<{ id: string }> }) {
  const code = await sessionEmployeeCode();
  // a relative Location (2026-12-16): behind the proxy req.url is the server's own bind address (http://0.0.0.0:3000),
  // so an absolute redirect built on it sent every bell click to 0.0.0.0 — the browser resolves a relative one on the site
  const back = (to: string) => new NextResponse(null, { status: 303, headers: { Location: to, "Cache-Control": "no-store" } });
  if (!code) return back("/login");
  const me = await prisma.employee.findUnique({ where: { code }, select: { id: true } });
  const href = me ? await openDuty((await ctx.params).id, me.id) : null;
  return back(href && href.startsWith("/") ? href : "/home");
}
