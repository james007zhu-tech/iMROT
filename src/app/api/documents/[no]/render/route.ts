import { notSignedIn } from "@/server/api-auth";
import { readFile } from "node:fs/promises";
import { getTranslations } from "next-intl/server";
import { errorCode, errorStatus } from "@/lib/errors";
import { NextResponse } from "next/server";
import { documentRefusalResponse, sessionScope } from "@/server/api-auth";
import { renderDocument } from "@/server/reports";
import { asciiFileName, downloadFileName } from "@/lib/report-name";
import { downloadParts, isMainReport } from "@/server/download-name";
import { pdfImageResponse, wantsImage } from "@/server/pdf-image";

/**
 * GET /api/documents/:no/render?format=pdf|docx&template=09 — fill the DCiT template from event data and download.
 * Rendered fresh on every request and never cached, so a report always shows the current data and template.
 * File name: number + report, e.g. QTTH261108004_报价建议书.pdf (ASCII fallback QTTH261108004_Repair_Service_Proposal.pdf).
 */
export async function GET(req: Request, ctx: { params: Promise<{ no: string }> }) {
  const scope = await sessionScope();
  if (!scope) return await notSignedIn();
  const { no } = await ctx.params;
  const u = new URL(req.url);
  // Portal contacts may only download their own customer's documents.
  const refused = await documentRefusalResponse(scope, no);
  if (refused) return refused;
  let r: Awaited<ReturnType<typeof renderDocument>> | undefined;
  try {
    r = await renderDocument(no, u.searchParams.get("template") ?? undefined, { supplierId: u.searchParams.get("supplier") ?? undefined });
    const wantPdf = u.searchParams.get("format") === "pdf" || wantsImage(req); // an image is made from the PDF
    const file = wantPdf && r.pdfPath ? r.pdfPath : r.docxPath;
    const ext = file.endsWith(".pdf") ? ".pdf" : ".docx";
    const body = await readFile(file);
    const t = await getTranslations("ui");
    // 表单名_客户简称_设备/项目简称 (朱总 2026-11-29); a second report under the same number adds its own name
    const supplierId = u.searchParams.get("supplier") ?? undefined;
    const parts = await downloadParts(no, { supplierId });
    const main = isMainReport(parts.type, u.searchParams.get("template"));
    const local = downloadFileName({ no, report: main ? undefined : t.has(`rpt${r.template}`) ? t(`rpt${r.template}`) : r.fileBase.split("_").slice(1).join("-"), party: parts.party, subject: parts.subject }, ext);
    const plain = asciiFileName(main ? local : downloadFileName({ no, report: r.fileBase.split("_").slice(1).join("-"), party: parts.party, subject: parts.subject }, ext));
    if (wantsImage(req) && ext === ".pdf") return pdfImageResponse(body, req, local); // 分享图片 (2026-12-16)
    return new NextResponse(new Uint8Array(body), {
      headers: {
        "content-type": ext === ".pdf" ? "application/pdf" : "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
        "content-disposition": `${u.searchParams.get("inline") && ext === ".pdf" ? "inline" : "attachment"}; filename="${plain}"; filename*=UTF-8''${encodeURIComponent(local)}`,
        "cache-control": "no-store",
        "x-unfilled-placeholders": r.unfilled.join(","),
      },
    });
  } catch (e) {
    return NextResponse.json({ error: errorCode(e) }, { status: errorStatus(e) });
  } finally {
    await r?.cleanup();
  }
}
