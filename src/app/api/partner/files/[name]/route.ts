import { notSignedIn } from "@/server/api-auth";
/**
 * GET /api/partner/files/:name — a repair partner looks at the photos that go with the machines of THEIR inquiries
 * (朱总 2026-12-03 "带着ERTH的时候的图片出去，一一对应"). Everything else in the upload store stays closed to them:
 * the file must stand with a machine on an inquiry written for this partner.
 */
import { NextResponse } from "next/server";
import { partnerSession } from "@/server/auth";
import { partnerMayRead } from "@/server/partner-portal";
import { serveUpload } from "@/server/serve-upload";

export async function GET(req: Request, ctx: { params: Promise<{ name: string }> }) {
  const me = await partnerSession();
  if (!me) return await notSignedIn();
  const { name } = await ctx.params;
  if (!/^[A-Za-z0-9._-]+$/.test(name) || !(await partnerMayRead(me, name))) return NextResponse.json({ error: "not found" }, { status: 404 });
  return serveUpload(name, req);
}
