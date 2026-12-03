/** File storage for photos, parameter backups and attachments: local disk under UPLOADS_DIR, served by /api/uploads/:name. */
import { createWriteStream } from "node:fs";
import { mkdir, unlink, writeFile } from "node:fs/promises";
import { randomBytes } from "node:crypto";
import path from "node:path";

export const UPLOADS_DIR = process.env.UPLOADS_DIR ?? path.join(process.cwd(), "uploads", "files");
const SAFE = /[^A-Za-z0-9._-]/g;

export async function saveUpload(file: File, prefix = "f"): Promise<{ name: string; url: string }> {
  if (file.size > 25 * 1024 * 1024) throw new Error("file larger than 25 MB");
  await mkdir(UPLOADS_DIR, { recursive: true });
  const ext = path.extname(file.name).toLowerCase().replace(SAFE, "").slice(0, 10);
  const name = `${prefix}-${Date.now()}-${randomBytes(4).toString("hex")}${ext}`;
  await writeFile(path.join(UPLOADS_DIR, name), Buffer.from(await file.arrayBuffer()));
  return { name, url: `/api/uploads/${name}` };
}

/**
 * 照片、视频、附件 (朱总 2026-12-03 "图片、视频要在每个表单上有自己的存在感"): what a form's media box may take, and how
 * large. A video is the reason this exists — it never fits the 10 MB of a form post, so files go up one by one, as a
 * stream that is written straight to disk (the server has 1 GB of memory) and cut off at the limit.
 */
export const VIDEO_EXT = new Set([".mp4", ".mov", ".m4v"]);
export const IMAGE_EXT = new Set([".jpg", ".jpeg", ".png", ".webp", ".gif", ".heic"]);
const FILE_EXT = new Set([".pdf", ".txt", ".csv", ".docx", ".xlsx"]);
export const MAX_FILE = 25 * 1024 * 1024, MAX_VIDEO = 100 * 1024 * 1024;
export type MediaKind = "image" | "video" | "file";
export const mediaKind = (nameOrUrl: string): MediaKind => { const ext = path.extname(nameOrUrl.split("?")[0]).toLowerCase(); return VIDEO_EXT.has(ext) ? "video" : IMAGE_EXT.has(ext) ? "image" : "file"; };

export async function saveStream(body: ReadableStream<Uint8Array>, original: string, prefix = "f"): Promise<{ name: string; url: string; size: number }> {
  const ext = path.extname(original).toLowerCase().replace(SAFE, "").slice(0, 10);
  if (!VIDEO_EXT.has(ext) && !IMAGE_EXT.has(ext) && !FILE_EXT.has(ext)) throw new Error("UPLOAD_TYPE");
  const cap = VIDEO_EXT.has(ext) ? MAX_VIDEO : MAX_FILE;
  await mkdir(UPLOADS_DIR, { recursive: true });
  const name = `${prefix.replace(/[^a-z]/g, "").slice(0, 12) || "f"}-${Date.now()}-${randomBytes(4).toString("hex")}${ext}`;
  const file = path.join(UPLOADS_DIR, name), out = createWriteStream(file);
  let size = 0;
  try {
    const reader = body.getReader();
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > cap) { await reader.cancel().catch(() => undefined); throw new Error("UPLOAD_TOO_LARGE"); }
      if (!out.write(value)) await new Promise<void>((r) => out.once("drain", () => r()));
    }
    await new Promise<void>((r, j) => { out.once("error", j); out.end(() => r()); });
    if (!size) throw new Error("UPLOAD_EMPTY");
  } catch (e) { out.destroy(); await unlink(file).catch(() => undefined); throw e; }
  return { name, url: `/api/uploads/${name}`, size };
}
