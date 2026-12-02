/**
 * Shared secret between OPTH and the LINE Worker (line.ducheng-industrial.com).
 * sig = hex(HMAC_SHA256(BRIDGE_SECRET, ts + "." + userId + "|" + rawBody)).
 * The body is the exact request bytes, so a JPEG upload signs the same way as JSON.
 */
import { createHmac, timingSafeEqual } from "node:crypto";

export const LINE_SKEW_MS = 5 * 60 * 1000;
/** JPEG ceiling on POST /api/line/upload (the Worker's LIFF sends one plate at a time). */
export const LINE_JPEG_MAX = Math.floor(1.6 * 1024 * 1024);

export function signBridge(secret: string, ts: string, userId: string, body: string | Buffer): string {
  return createHmac("sha256", secret).update(`${ts}.${userId}|`).update(body).digest("hex");
}

/** Constant-time check. A different length is a mismatch, not an exception. */
export function bridgeSigOk(secret: string, ts: string, userId: string, body: string | Buffer, sig: string): boolean {
  const expect = Buffer.from(signBridge(secret, ts, userId, body));
  const got = Buffer.from(sig.trim().toLowerCase());
  return expect.length === got.length && timingSafeEqual(expect, got);
}

/** `QUOTA:YYYY-MM` in Bangkok. A 429 writes this; pushes stay stopped until the month changes. */
export function lineQuotaKey(now = new Date()): string {
  const day = new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Bangkok", year: "numeric", month: "2-digit", day: "2-digit" }).format(now);
  return `QUOTA:${day.slice(0, 7)}`;
}
