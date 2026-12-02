/**
 * Worker → OPTH. Every /api/line/* call carries x-bridge-ts (ms, ±5 min), x-bridge-sig and x-line-user.
 * The Worker has already checked the LINE ID token; OPTH trusts the user id only when the HMAC matches.
 * No staff cookie, and this does not open /api/service-orders.
 */
import { NextResponse } from "next/server";
import { LINE_SKEW_MS, bridgeSigOk } from "@/lib/line-sign";
import { blocked, lineLimited, noteFailure } from "@/server/login-guard";

const deny = (status: number, error: string) => NextResponse.json({ error }, { status });

export async function readRaw(req: Request): Promise<Buffer> {
  return Buffer.from(await req.arrayBuffer());
}

/** The LINE user id, or a 403/429 response. Caller passes the raw body the signature was computed over. */
export function authorizeLine(req: Request, raw: Buffer): { userId: string } | NextResponse {
  const secret = process.env.BRIDGE_SECRET ?? "";
  const ts = req.headers.get("x-bridge-ts") ?? "";
  const sig = req.headers.get("x-bridge-sig") ?? "";
  const userId = (req.headers.get("x-line-user") ?? "").trim();
  const fail = () => {
    if (userId) noteFailure(userId, "line-bridge");
    return deny(403, "BRIDGE_AUTH");
  };
  if (!secret || !userId || !ts || !sig) return fail();
  if (blocked(userId, "line-bridge")) return deny(403, "BRIDGE_AUTH");
  const n = Number(ts);
  if (!Number.isFinite(n) || Math.abs(Date.now() - n) > LINE_SKEW_MS) return fail();
  if (!bridgeSigOk(secret, ts, userId, raw, sig)) return fail();
  if (lineLimited(userId)) return deny(429, "RATE_LIMITED");
  return { userId };
}

export function isLineDenied(v: { userId: string } | NextResponse): v is NextResponse {
  return v instanceof NextResponse;
}
