import { NextResponse } from "next/server";
import { errorCode } from "@/lib/errors";
import { LINE_JPEG_MAX } from "@/lib/line-sign";
import { authorizeLine, isLineDenied, readRaw } from "@/server/line-auth";
import { takeFiles } from "@/server/portal-files";

export const dynamic = "force-dynamic";

/** One JPEG, at most 1.6 MB, kept with the other uploads. The type and size checks are takeFiles'. */
export async function POST(req: Request) {
  const raw = await readRaw(req);
  const auth = authorizeLine(req, raw);
  if (isLineDenied(auth)) return auth;
  try {
    const type = req.headers.get("content-type") ?? "";
    let form: FormData;
    if (type.includes("multipart/form-data")) {
      form = await new Request(req.url, { method: "POST", headers: { "content-type": type }, body: new Uint8Array(raw) }).formData();
    } else {
      const mime = type.split(";")[0].trim().toLowerCase();
      if (mime !== "image/jpeg") return NextResponse.json({ error: "FILE_TYPE_BAD" }, { status: 400 });
      form = new FormData();
      form.set("file", new File([new Uint8Array(raw)], "upload.jpg", { type: "image/jpeg" }));
    }
    const field = form.has("file") ? "file" : "photo";
    const files = await takeFiles(form, field, "line", 1, { maxBytes: LINE_JPEG_MAX, types: /^image\/jpeg$/ });
    if (!files.length) return NextResponse.json({ error: "FILE_REQUIRED" }, { status: 400 });
    return NextResponse.json({ file: { name: files[0].name, url: files[0].url } });
  } catch (e) {
    return NextResponse.json({ error: errorCode(e).split(":")[0] }, { status: 400 });
  }
}
