import { notSignedIn } from "@/server/api-auth";
import { readFile } from "node:fs/promises";
import { NextResponse } from "next/server";
import { getTranslations } from "next-intl/server";
import { prisma } from "@/lib/db";
import { sessionScope } from "@/server/api-auth";
import { renderDocument } from "@/server/reports";
import { reportsFor } from "@/lib/order-steps";
import { writeZip } from "@/lib/docx/zip";
import { asciiFileName, downloadFileName } from "@/lib/report-name";
import { downloadParts, isMainReport } from "@/server/download-name";

/** All reports of one service, as one ZIP. Portal contacts only get their own customer's orders. */
export async function GET(_: Request, { params }: { params: Promise<{ no: string }> }) {
  const { no } = await params;
  const scope = await sessionScope();
  if (!scope) return await notSignedIn();
  const order = await prisma.serviceOrder.findFirst({ where: { no, ...(scope.kind === "portal" ? { customerId: scope.customerId } : {}) }, include: { documents: { where: { voidedAt: null } }, acceptance: true } });
  if (!order) return NextResponse.json({ error: "not found" }, { status: 404 });
  const entries = [];
  const t = await getTranslations("ui");
  const portalTypes = new Set(["QT", "IN", "RP", "PM", "ER", "DN"]); // same set the portal order page lists
  for (const d of order.documents) {
    if (scope.kind === "portal" && !portalTypes.has(d.type)) continue;
    for (const r of reportsFor(d, !!order.acceptance, true, order.mode)) {
      try {
        const out = await renderDocument(d.no, r.template);
        try {
          const file = out.pdfPath ?? out.docxPath;
          const label = t.has(`rpt${out.template}`) ? t(`rpt${out.template}`) : out.fileBase.slice(d.no.length + 1);
          const parts = await downloadParts(d.no); // 表单名_客户简称_设备/项目简称 (朱总 2026-11-29)
          entries.push({ name: downloadFileName({ no: d.no, report: isMainReport(parts.type, r.template) ? undefined : label, party: parts.party, subject: parts.subject }, file.endsWith(".pdf") ? ".pdf" : ".docx"), data: await readFile(file), method: 0 as const });
        } finally { await out.cleanup(); }
      } catch { /* a document without enough data yet is skipped */ }
    }
  }
  const whole = await downloadParts(no), zipName = downloadFileName({ no, party: whole.party, subject: whole.subject }, ".zip");
  return new NextResponse(new Uint8Array(writeZip(entries)), { headers: { "content-type": "application/zip", "content-disposition": `attachment; filename="${asciiFileName(zipName)}"; filename*=UTF-8''${encodeURIComponent(zipName)}`, "cache-control": "no-store" } });
}
