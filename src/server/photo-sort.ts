/**
 * 上传的照片自己归类 (朱总 2026-12-29: "上传几张图片后，应自动归类到设备外观和铭牌，而不是让人来分类").
 * The photos handed in for a machine's file are looked at once by the model, all together, and each is put where it
 * belongs: NAMEPLATE (the rating plate), OVERVIEW (the machine itself, its outside), LOCATION (where it stands),
 * OTHER (anything else). A person no longer chooses before uploading; a photo put in the wrong place is still moved
 * on the page. Nothing is lost when the model is not there or the look fails: the photos are kept under OTHER and
 * the page says so. Videos and papers are never looked at — they go under OTHER.
 */
import { readFile } from "node:fs/promises";
import nodePath from "node:path";
import { UPLOADS_DIR } from "@/lib/uploads";
import { callClaude, json } from "@/server/ai";

import { SHOT_KINDS, kindsFrom, type ShotKind } from "@/lib/photo-kinds";
export { SHOT_KINDS, type ShotKind };
type InFile = { name: string; url: string };
const TYPE: Record<string, "image/jpeg" | "image/png" | "image/webp"> = { ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".png": "image/png", ".webp": "image/webp" };
const BATCH = 12;

/** A phone photo scaled for a look (the long side 1280 px is plenty to tell a plate from a machine). */
async function small(bytes: Buffer, mediaType: string): Promise<{ mediaType: string; data: string } | null> {
  try {
    const sharp = (await import("sharp")).default;
    return { mediaType: "image/jpeg", data: (await sharp(bytes).rotate().resize({ width: 1280, height: 1280, fit: "inside", withoutEnlargement: true }).jpeg({ quality: 80 }).toBuffer()).toString("base64") };
  } catch { return bytes.length < 4_500_000 ? { mediaType, data: bytes.toString("base64") } : null; }
}

/** The kind of every file, in the order given. `sorted` = the model looked at them (false: no key, or the look failed — all OTHER). */
export async function sortShots(files: InFile[]): Promise<{ kinds: ShotKind[]; sorted: boolean }> {
  const kinds: ShotKind[] = files.map(() => "OTHER");
  if (!files.length || !process.env.ANTHROPIC_API_KEY) return { kinds, sorted: false };
  const images: { at: number; mediaType: string; data: string }[] = [];
  for (const [at, f] of files.entries()) {
    const m = /^\/api\/uploads\/([A-Za-z0-9._-]+)$/.exec(f.url), type = m ? TYPE[nodePath.extname(m[1]).toLowerCase()] : undefined;
    if (!m || !type) continue;
    const bytes = await readFile(nodePath.join(UPLOADS_DIR, m[1])).catch(() => null);
    const img = bytes ? await small(bytes, type) : null;
    if (img) images.push({ at, ...img });
  }
  if (!images.length) return { kinds, sorted: false };
  let looked = false;
  for (let i = 0; i < images.length; i += BATCH) {
    const part = images.slice(i, i + BATCH);
    try {
      const res = await callClaude({ max_tokens: 400,
        system: "You sort photos taken for the file of one piece of industrial equipment (a motor, a drive, a PLC, a cabinet). For every photo, in the order given, say which it is: NAMEPLATE — the rating plate or label is the subject (model, ratings, serial number); OVERVIEW — the machine itself, whole or a large part of its outside; LOCATION — where it is installed: the cabinet row, the production line, the room, with the machine small in the frame; OTHER — anything else (a paper, a screen, a close-up of damage or wiring, people). Return only JSON: {\"kinds\": [one word per photo, in order]}.",
        messages: [{ role: "user", content: [...part.flatMap((p, k) => [{ type: "text", text: `Photo ${k + 1}:` }, { type: "image", source: { type: "base64", media_type: p.mediaType, data: p.data } }]), { type: "text", text: `Sort these ${part.length} photo(s).` }] }] });
      if (!res.ok) throw new Error(`LLM call failed: ${res.status}`);
      const data = (await res.json()) as { content: { type: string; text?: string }[] };
      const got = kindsFrom(json(data.content.filter((c) => c.type === "text").map((c) => c.text).join("")), part.length);
      part.forEach((p, k) => { kinds[p.at] = got[k]; });
      looked = true;
    } catch (e) { console.warn(`[photo-sort] not sorted: ${(e as Error).message.slice(0, 160)}`); }
  }
  return { kinds, sorted: looked };
}
