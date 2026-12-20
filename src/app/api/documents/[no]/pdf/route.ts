import { notSignedIn } from "@/server/api-auth";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { NextResponse } from "next/server";
import { documentRefusalResponse, sessionScope } from "@/server/api-auth";
import { asciiFileName, downloadFileName } from "@/lib/report-name";
import { downloadParts } from "@/server/download-name";
import { pdfImageResponse, wantsImage } from "@/server/pdf-image";

const OUT = process.env.DOCS_DIR ?? path.join(process.cwd(), "uploads", "documents");

/** GET /api/documents/:no/pdf — the last rendered PDF */
export async function GET(req: Request, ctx: { params: Promise<{ no: string }> }) {
  const scope = await sessionScope();
  if (!scope) return await notSignedIn();
  const { no } = await ctx.params;
  if (!/^(TEST-)?[A-Z]{2}(TH|VN|CN)\d{8,9}(-(th|zh|en))?$/.test(no)) return NextResponse.json({ error: "bad number" }, { status: 400 });
  // Was open to any portal contact for any number — check the document's customer (the -th/-zh/-en suffix is the same document).
  const refused = await documentRefusalResponse(scope, no.replace(/-(th|zh|en)$/, "")); // 403 with the reason for staff, 404 only when there is no such document (v5 P1-13)
  if (refused) return refused;
  try {
    const body = await readFile(path.join(OUT, `${no}.pdf`));
    const base = no.replace(/-(th|zh|en)$/, ""), parts = await downloadParts(base), name = downloadFileName({ no: base, party: parts.party, subject: parts.subject }, ".pdf"); // 表单名_客户简称_设备/项目简称
    if (wantsImage(req)) return pdfImageResponse(body, req, name); // 分享图片 (2026-12-16)
    return new NextResponse(body, { headers: { "content-type": "application/pdf", "content-disposition": `inline; filename="${asciiFileName(name)}"; filename*=UTF-8''${encodeURIComponent(name)}` } });
  } catch {
    return NextResponse.json({ error: "not rendered yet" }, { status: 404 });
  }
}
