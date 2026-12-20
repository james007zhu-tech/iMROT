import { notSignedIn } from "@/server/api-auth";
/**
 * GET /api/uploads/:name — photos, videos, receipts, certificates and other attachments saved by saveUpload() / saveStream().
 * Staff only: these files include ID cards, salary letters' sources and customers' papers, and the system is
 * reachable from the internet (os.i-mrot.com), so nothing is served without a signed-in employee. (A repair partner
 * sees the photos of the machines handed to them through /api/partner/files/:name, which checks exactly that.)
 */
import { NextResponse } from "next/server";
import { sessionEmployeeCode } from "@/server/auth";
import { serveUpload } from "@/server/serve-upload";

export async function GET(req: Request, ctx: { params: Promise<{ name: string }> }) {
  if (!(await sessionEmployeeCode())) return await notSignedIn();
  return serveUpload((await ctx.params).name, req);
}
