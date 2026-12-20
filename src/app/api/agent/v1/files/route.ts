import { NextResponse } from "next/server";
import { prisma } from "@/lib/db";
import { agentFromRequest } from "@/server/agent-keys";
import { MAX_FILE, MAX_VIDEO, mediaKind, saveStream } from "@/lib/uploads";

export const dynamic = "force-dynamic";

/**
 * POST /api/agent/v1/files — one file from a 硅基员工 (反馈 2026-12-20 #2: confirm_customer_po and sign_delivery ask for
 * files as {name, url} and there was no way to make one). The body is the file itself, its name in `x-file-name`
 * (URI-encoded). The same store, sizes and kinds as a person's upload; the answer's {name, url} goes into a tool.
 */
export async function POST(req: Request) {
  const a = await agentFromRequest(req);
  if ("error" in a) return NextResponse.json({ error: a.error }, { status: a.status });
  let original = "";
  try { original = decodeURIComponent(req.headers.get("x-file-name") ?? "").slice(0, 160); } catch { /* below */ }
  if (!original) return NextResponse.json({ error: "AGENT_MISSING_FIELD:x-file-name", missing: ["x-file-name"], hint: "send the file's name in the header x-file-name (URI-encoded), e.g. PO-NTW-022.pdf" }, { status: 400 });
  const declared = Number(req.headers.get("content-length") ?? 0);
  if (declared > (mediaKind(original) === "video" ? MAX_VIDEO : MAX_FILE)) return NextResponse.json({ error: "UPLOAD_TOO_LARGE" }, { status: 413 });
  if (!req.body) return NextResponse.json({ error: "UPLOAD_EMPTY" }, { status: 400 });
  try {
    const saved = await saveStream(req.body, original, "a");
    await prisma.auditLog.create({ data: { actorId: a.who.id, action: "AGENT_UPLOAD", target: saved.url, detail: { name: original, size: saved.size } } }).catch(() => {});
    return NextResponse.json({ name: original, url: saved.url, media: mediaKind(original), size: saved.size });
  } catch (e) {
    const code = (e as Error).message;
    return NextResponse.json({ error: /^UPLOAD_/.test(code) ? code : "UPLOAD_FAILED" }, { status: code === "UPLOAD_TOO_LARGE" ? 413 : code === "UPLOAD_TYPE" ? 415 : 400 });
  }
}
