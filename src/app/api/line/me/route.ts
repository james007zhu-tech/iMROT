import { NextResponse } from "next/server";
import { authorizeLine, isLineDenied, readRaw } from "@/server/line-auth";
import { lineMe } from "@/server/line";

export const dynamic = "force-dynamic";

/** Who this LINE user is to us: not linked, waiting for a colleague, or linked — and then only the minimum. */
export async function GET(req: Request) {
  const auth = authorizeLine(req, await readRaw(req));
  if (isLineDenied(auth)) return auth;
  return NextResponse.json(await lineMe(auth.userId));
}
