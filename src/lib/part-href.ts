/**
 * 料号里有空格、斜杠、中文 (GEN-SKKR200/0.2-BVR, "GEN-A5E03807694 西门子S120驱动板"): a link to a part's page carries the
 * number as ONE path segment, encoded — written bare, the slash split the address and the page was "not found"
 * (朱总 2026-11-30: 点开 OBTH 里的料号显示 404). The page reads it back with `skuFromPath`.
 */
export const partHref = (sku: string): string => `/parts/${encodeURIComponent(sku)}`;
/** The segment as the router hands it over: decoded once, or left as it is when it is not an encoded string. */
export const skuFromPath = (seg: string): string => { try { return decodeURIComponent(seg); } catch { return seg; } };
