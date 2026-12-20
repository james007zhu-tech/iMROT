import { notSignedIn } from "@/server/api-auth";
import { NextResponse } from "next/server";
import { errorCode, errorStatus } from "@/lib/errors";
import { sessionEmployeeCode } from "@/server/auth";
import { documentRefusalResponse } from "@/server/api-auth";
import { sealedPdf, sealedVersion } from "@/server/seal";
import { asciiFileName } from "@/lib/report-name";
import { pdfImageResponse, wantsImage } from "@/server/pdf-image";

/**
 * GET /api/documents/:no/sealed?template=30 — the paper with signatures, the company stamp and its verification code,
 * as a PDF (朱总 2026-12-12). Staff only, and only staff who may read the paper (the rule of the ordinary PDF). Whether the paper may be sealed is decided by src/server/seal.ts; a paper that
 * may not answers with the reason, never with an unsealed file under this address.
 */
export async function GET(req: Request, ctx: { params: Promise<{ no: string }> }) {
  const code = await sessionEmployeeCode();
  if (!code) return await notSignedIn();
  const { no } = await ctx.params;
  const u = new URL(req.url);
  // the same door as the ordinary PDF: a role that may not read this kind of paper, or an order that is not theirs, gets no sealed copy either
  const refused = await documentRefusalResponse({ kind: "staff", employeeCode: code }, no);
  if (refused) return refused;
  try {
    // ?version=<verification code>: that very version from the store, for the MD's record of sealed papers
    const version = u.searchParams.get("version");
    if (version) {
      const k = await sealedVersion(version.toUpperCase(), code);
      if (k.documentNo !== no) return NextResponse.json({ error: "not found" }, { status: 404 });
      return new NextResponse(new Uint8Array(k.pdf), { headers: { "content-type": "application/pdf", "content-disposition": `inline; filename="${asciiFileName(`${no}_signed_R${k.rev}.pdf`)}"`, "cache-control": "no-store" } });
    }
    const r = await sealedPdf(no, code, u.searchParams.get("template") ?? undefined);
    const name = asciiFileName(`${no}_signed_R${r.rev}.pdf`);
    if (wantsImage(req)) return pdfImageResponse(r.pdf, req, name); // 分享图片 (2026-12-16)
    return new NextResponse(new Uint8Array(r.pdf), { headers: { "content-type": "application/pdf", "content-disposition": `${u.searchParams.get("inline") ? "inline" : "attachment"}; filename="${name}"`, "cache-control": "no-store", "x-seal-code": r.code, "x-seal-rev": String(r.rev), "x-seal-made": r.made ? "1" : "0" } });
  } catch (e) {
    const c = errorCode(e);
    return NextResponse.json({ error: c }, { status: c.startsWith("SEAL_") ? 409 : c === "NO_PERMISSION" ? 403 : errorStatus(e) });
  }
}
