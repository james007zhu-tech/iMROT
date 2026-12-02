/**
 * 库位 (朱总 2026-12-02): the place a part lies in the store, as written on the shelf — "A-03-2", "B2-上层". Stock is
 * counted walking the shelves, so lists follow the shelves: A-2 before A-10, and what has no place yet comes last.
 */
export const cleanBin = (v: string | null | undefined) => (v ?? "").trim().replace(/\s+/g, " ").toUpperCase() || null;

const natural = new Intl.Collator("en", { numeric: true, sensitivity: "base" });
/** Shelf order: by the place, numbers as numbers; no place = after every place; then by SKU. */
export function byBin<T extends { binLocation: string | null; sku: string }>(a: T, b: T): number {
  if (!a.binLocation || !b.binLocation) return a.binLocation ? -1 : b.binLocation ? 1 : natural.compare(a.sku, b.sku);
  return natural.compare(a.binLocation, b.binLocation) || natural.compare(a.sku, b.sku);
}
/** The area a place belongs to: what stands before the first separator ("A-03-2" → "A"). */
export const areaOf = (bin: string | null | undefined) => (bin ?? "").split(/[-_\s./]/)[0] || "";
/** Filter: "A" = everything in area A; "A-03" = that shelf; "-" = parts with no place yet. */
export function inBin(bin: string | null | undefined, want: string): boolean {
  const w = want.trim().toUpperCase();
  if (!w) return true;
  if (w === "-") return !bin;
  const b = (bin ?? "").toUpperCase();
  return b === w || b.startsWith(w + "-") || b.startsWith(w + " ");
}
