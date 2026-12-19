/**
 * 踩出来的路 (朱总 2026-12-19). A visited address → the page's shape: document and file numbers become :id, of the query
 * only the few keys that pick a page (kind, doc, tab, mode) stay. Nothing a person typed or searched is kept.
 */
const KEEP = ["kind", "doc", "tab", "mode"];
export function pathShape(url: string): string | null {
  let u: URL;
  try { u = new URL(url, "http://x"); } catch { return null; }
  if (!u.pathname.startsWith("/") || u.pathname.startsWith("/api") || u.pathname.startsWith("/_next")) return null;
  const segs = u.pathname.split("/").filter(Boolean).slice(0, 8).map((s) => (/\d{3,}/.test(s) || /^c[a-z0-9]{20,}$/.test(s) || s.length > 40 ? ":id" : s));
  const q = KEEP.filter((k) => u.searchParams.get(k) && /^[\w-]{1,24}$/.test(u.searchParams.get(k)!)).map((k) => `${k}=${u.searchParams.get(k)}`).join("&");
  return (`/${segs.join("/")}${q ? `?${q}` : ""}`).slice(0, 160);
}
