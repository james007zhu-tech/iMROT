import { createHmac } from "node:crypto";
import { describe, expect, it } from "vitest";
import { bridgeSigOk, lineQuotaKey, signBridge } from "./line-sign";

describe("LINE bridge signature", () => {
  it("is HMAC-SHA256 of ts . userId | body, over the raw bytes", () => {
    const secret = "probe-secret", ts = "1700000000000", user = "Uabc", body = Buffer.from("{\"a\":1}");
    const hex = createHmac("sha256", secret).update(`${ts}.${user}|`).update(body).digest("hex");
    expect(signBridge(secret, ts, user, body)).toBe(hex);
    expect(bridgeSigOk(secret, ts, user, body, hex)).toBe(true);
    expect(bridgeSigOk(secret, ts, user, body, "ab")).toBe(false);
    expect(bridgeSigOk(secret, ts, user, body, hex.replace(/a/g, "b"))).toBe(false);
  });
  it("names the Bangkok month on a quota stop", () => {
    expect(lineQuotaKey(new Date("2026-12-01T17:30:00Z"))).toBe("QUOTA:2026-12");
    expect(lineQuotaKey(new Date("2026-11-30T17:00:00Z"))).toBe("QUOTA:2026-12");
    expect(lineQuotaKey(new Date("2026-12-31T16:00:00Z"))).toBe("QUOTA:2026-12");
  });
});
