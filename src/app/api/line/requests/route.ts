import { NextResponse } from "next/server";
import { authorizeLine, isLineDenied, readRaw } from "@/server/line-auth";
import { lineRequests } from "@/server/line";

export const dynamic = "force-dynamic";

export async function GET(req: Request) {
  const auth = authorizeLine(req, await readRaw(req));
  if (isLineDenied(auth)) return auth;
  const list = await lineRequests(auth.userId);
  if (!list) return NextResponse.json({ error: "LINE_NOT_LINKED" }, { status: 403 });
  return NextResponse.json(list);
}
