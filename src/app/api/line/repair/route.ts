import { NextResponse } from "next/server";
import { errorCode } from "@/lib/errors";
import { authorizeLine, isLineDenied, readRaw } from "@/server/line-auth";
import { repairFromLine } from "@/server/line";

export const dynamic = "force-dynamic";

export async function POST(req: Request) {
  const raw = await readRaw(req);
  const auth = authorizeLine(req, raw);
  if (isLineDenied(auth)) return auth;
  let body: unknown;
  try { body = raw.length ? JSON.parse(raw.toString("utf8")) : {}; } catch { return NextResponse.json({ error: "INVALID_INPUT" }, { status: 400 }); }
  try { return NextResponse.json(await repairFromLine(auth.userId, body)); }
  catch (e) {
    const code = errorCode(e).split(":")[0];
    return NextResponse.json({ error: code }, { status: code === "LINE_NOT_LINKED" ? 403 : 400 });
  }
}
