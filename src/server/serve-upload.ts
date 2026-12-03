/**
 * Sends one stored upload. A video is played by the browser in pieces (Range requests — Safari plays nothing without
 * them), so the file is streamed from disk, whole or the part asked for, never read into memory.
 */
import { createReadStream } from "node:fs";
import { stat } from "node:fs/promises";
import path from "node:path";
import { Readable } from "node:stream";
import { NextResponse } from "next/server";
import { UPLOADS_DIR } from "@/lib/uploads";

const TYPES: Record<string, string> = {
  ".pdf": "application/pdf", ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".png": "image/png", ".webp": "image/webp", ".gif": "image/gif", ".heic": "image/heic",
  ".txt": "text/plain; charset=utf-8", ".csv": "text/csv; charset=utf-8", ".json": "application/json",
  ".docx": "application/vnd.openxmlformats-officedocument.wordprocessingml.document", ".xlsx": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  ".webm": "audio/webm", ".m4a": "audio/mp4", ".mp3": "audio/mpeg", ".wav": "audio/wav",
  ".mp4": "video/mp4", ".m4v": "video/mp4", ".mov": "video/quicktime",
};
/** Types a browser may show in place; everything else downloads, so an uploaded HTML or SVG can never run as a page of ours. */
const INLINE = new Set([".pdf", ".jpg", ".jpeg", ".png", ".webp", ".gif", ".mp4", ".m4v", ".mov"]);

export async function serveUpload(name: string, req: Request): Promise<Response> {
  if (!/^[A-Za-z0-9._-]+$/.test(name) || name.includes("..")) return NextResponse.json({ error: "bad name" }, { status: 400 });
  const ext = path.extname(name).toLowerCase(), file = path.join(UPLOADS_DIR, name);
  let size: number;
  try { const s = await stat(file); if (!s.isFile()) throw new Error("not a file"); size = s.size; } catch { return NextResponse.json({ error: "not found" }, { status: 404 }); }
  const head: Record<string, string> = {
    "content-type": TYPES[ext] ?? "application/octet-stream",
    "content-disposition": `${INLINE.has(ext) ? "inline" : "attachment"}; filename="${name}"`,
    "cache-control": "private, max-age=3600", "x-content-type-options": "nosniff", "accept-ranges": "bytes",
  };
  const m = /^bytes=(\d*)-(\d*)$/.exec(req.headers.get("range") ?? "");
  if (m && (m[1] || m[2]) && size > 0) {
    // "a-b", "a-" (to the end) or "-n" (the last n bytes)
    const start = m[1] ? Number(m[1]) : Math.max(0, size - Number(m[2])), end = m[1] && m[2] ? Math.min(Number(m[2]), size - 1) : size - 1;
    if (start > end || start >= size) return new NextResponse(null, { status: 416, headers: { "content-range": `bytes */${size}` } });
    return new NextResponse(Readable.toWeb(createReadStream(file, { start, end })) as ReadableStream, { status: 206, headers: { ...head, "content-range": `bytes ${start}-${end}/${size}`, "content-length": String(end - start + 1) } });
  }
  return new NextResponse(Readable.toWeb(createReadStream(file)) as ReadableStream, { headers: { ...head, "content-length": String(size) } });
}
