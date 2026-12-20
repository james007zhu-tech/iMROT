import { notSignedIn } from "@/server/api-auth";
/**
 * POST /api/uploads — one file of a form's media box (照片、视频、附件, 朱总 2026-12-03). The body is the file itself;
 * its name comes in `x-file-name` (URI-encoded). Signed-in staff only. Photos and papers up to 25 MB, a video up to
 * 100 MB — streamed to disk, see saveStream().
 */
import { NextResponse } from "next/server";
import { sessionEmployeeCode } from "@/server/auth";
import { MAX_FILE, MAX_VIDEO, mediaKind, saveStream } from "@/lib/uploads";

export const dynamic = "force-dynamic";

export async function POST(req: Request) {
  if (!(await sessionEmployeeCode())) return await notSignedIn();
  let original = "file";
  try { original = decodeURIComponent(req.headers.get("x-file-name") ?? "file").slice(0, 160); } catch { /* keep "file" */ }
  const declared = Number(req.headers.get("content-length") ?? 0);
  if (declared > (mediaKind(original) === "video" ? MAX_VIDEO : MAX_FILE)) return NextResponse.json({ error: "UPLOAD_TOO_LARGE" }, { status: 413 });
  if (!req.body) return NextResponse.json({ error: "UPLOAD_EMPTY" }, { status: 400 });
  try {
    const saved = await saveStream(req.body, original, new URL(req.url).searchParams.get("prefix") ?? "m");
    return NextResponse.json({ name: original, url: saved.url, media: mediaKind(original), size: saved.size });
  } catch (e) {
    const code = (e as Error).message;
    return NextResponse.json({ error: /^UPLOAD_/.test(code) ? code : "UPLOAD_FAILED" }, { status: code === "UPLOAD_TOO_LARGE" ? 413 : code === "UPLOAD_TYPE" ? 415 : 400 });
  }
}
