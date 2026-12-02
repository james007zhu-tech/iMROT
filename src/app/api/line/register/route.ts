import { NextResponse } from "next/server";
import { errorCode } from "@/lib/errors";
import { authorizeLine, isLineDenied, readRaw } from "@/server/line-auth";
import { registerLine } from "@/server/line";

export const dynamic = "force-dynamic";

function fail(e: unknown) {
  const code = errorCode(e).split(":")[0];
  const status = code === "LINE_PENDING" || code === "LINE_LINKED" ? 409 : 400;
  return NextResponse.json({ error: code }, { status });
}

export async function POST(req: Request) {
  const raw = await readRaw(req);
  const auth = authorizeLine(req, raw);
  if (isLineDenied(auth)) return auth;
  let body: unknown;
  try { body = raw.length ? JSON.parse(raw.toString("utf8")) : {}; } catch { return NextResponse.json({ error: "INVALID_INPUT" }, { status: 400 }); }
  try { return NextResponse.json(await registerLine(auth.userId, body)); }
  catch (e) { return fail(e); }
}
