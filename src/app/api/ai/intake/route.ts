import { notSignedIn } from "@/server/api-auth";
import { NextResponse } from "next/server";
import { getLocale } from "next-intl/server";
import { sessionEmployeeCode } from "@/server/auth";
import { saveUpload } from "@/lib/uploads";
import { intake, type IntakeFile } from "@/server/intake";

export const maxDuration = 300;

/**
 * POST multipart { payload: {text}, file* } — 一个入口 (2026-11-30). Staff only. The files are saved first (a reading that
 * fails never costs the upload), then read, checked and matched; the answer is one proposal per paper for the person to
 * confirm. `fallback: true` = nothing to propose — the conversation takes the saved files as it always did.
 */
export async function POST(req: Request) {
  const code = await sessionEmployeeCode();
  if (!code) return await notSignedIn();
  const files: IntakeFile[] = [];
  try {
    const form = await req.formData();
    const body = JSON.parse(String(form.get("payload") ?? "{}")) as { text?: string };
    for (const f of form.getAll("file")) {
      if (!(f instanceof File) || f.size === 0 || f.size > 20_000_000) continue;
      const saved = await saveUpload(f, "chat");
      files.push({ name: f.name, url: saved.url, mediaType: f.type || "application/octet-stream", bytes: Buffer.from(await f.arrayBuffer()) });
    }
    const refs = files.map((f) => ({ name: f.name, url: f.url }));
    try {
      const out = await intake(files, body.text ? String(body.text).slice(0, 4000) : undefined, code, await getLocale());
      return NextResponse.json({ ...out, files: refs });
    } catch (e) {
      console.warn(`[intake] ${(e as Error).message.slice(0, 300)}`);
      return NextResponse.json({ proposals: [], fallback: true, unknown: [], usedModel: false, files: refs });
    }
  } catch (e) { return NextResponse.json({ error: (e as Error).message, files: files.map((f) => ({ name: f.name, url: f.url })) }, { status: 400 }); }
}
