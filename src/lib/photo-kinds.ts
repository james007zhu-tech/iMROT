/** 设备照片的归类 (朱总 2026-12-29): the places a machine's photo can go, and how the model's answer is read. No file access here. */
export const SHOT_KINDS = ["NAMEPLATE", "OVERVIEW", "LOCATION", "OTHER"] as const;
export type ShotKind = (typeof SHOT_KINDS)[number];
/** What the model's answer says for `n` photos — anything it did not say, or said in words we do not know, is OTHER. */
export function kindsFrom(answer: unknown, n: number): ShotKind[] {
  const said = Array.isArray((answer as { kinds?: unknown })?.kinds) ? ((answer as { kinds: unknown[] }).kinds) : [];
  return Array.from({ length: n }, (_, i) => { const k = String(said[i] ?? "").trim().toUpperCase(); return (SHOT_KINDS as readonly string[]).includes(k) ? (k as ShotKind) : "OTHER"; });
}
