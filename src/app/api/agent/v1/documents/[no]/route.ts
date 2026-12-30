import { readFile } from "node:fs/promises";
import { NextResponse } from "next/server";
import { prisma } from "@/lib/db";
import { errorCode, errorStatus } from "@/lib/errors";
import { agentFromRequest } from "@/server/agent-keys";
import { employeeMayReadDocument } from "@/server/api-auth";
import { renderDocument } from "@/server/reports";
import { asciiFileName, downloadFileName } from "@/lib/report-name";
import { downloadParts } from "@/server/download-name";
import { quoteMayGoOut } from "@/lib/margin";

export const dynamic = "force-dynamic";

/**
 * GET /api/agent/v1/documents/:no?format=pdf|docx[&template=..] — the official paper for a 硅基员工 (反馈 2026-12-20 #1:
 * "API 改完单仍得切网页手工导"). The same render and the same file name as the page's 导出 button, and the same rule
 * of who may print which paper: the kind must be the role's, and the order must be one of the bot's own customers'.
 */
export async function GET(req: Request, ctx: { params: Promise<{ no: string }> }) {
  const a = await agentFromRequest(req);
  if ("error" in a) return NextResponse.json({ error: a.error }, { status: a.status });
  const { no } = await ctx.params, u = new URL(req.url);
  // 2026-12-30: a number one digit short (TITH2612215) was read as a system fault — the answer now says what a number looks like
  if (!/^(TEST-)?[A-Z]{2}(TH|VN|CN)\d{8,9}$/.test(no)) return NextResponse.json({ error: "AGENT_BAD_NUMBER", hint: `a document number is 2 letters + TH/VN/CN + 8 digits (YYMMDD and a 2-digit serial, e.g. TITH26122105, DNTH26121501); QT… and IB… / OB… have 9 (QTTH261212002). "${no.slice(0, 40)}" has ${no.replace(/\D/g, "").length} digits — read the number again from the order (get_order) instead of typing it.` }, { status: 400 });
  const me = await prisma.employee.findUniqueOrThrow({ where: { id: a.who.id }, select: { id: true, role: true, extraRoles: true, approver: true } });
  if (!(await employeeMayReadDocument(me, no))) {
    const known = (await prisma.document.count({ where: { no } })) + (await prisma.serviceOrder.count({ where: { no } }));
    return NextResponse.json(known ? { error: "AGENT_NOT_YOUR_DOCUMENT", hint: "this paper is another customer's, or a kind your role does not print" } : { error: "AGENT_NO_SUCH_DOCUMENT" }, { status: known ? 403 : 404 });
  }
  // 对外单据 (朱总 2026-12-30): a quotation with no cost, or whose margin the MD has not approved, is not a paper for a customer yet
  if (/^(TEST-)?QT/.test(no)) {
    const o = await prisma.serviceOrder.findUnique({ where: { no }, select: { marginApproval: true } });
    if (o && (o.marginApproval === "NO_COST" || !quoteMayGoOut(o.marginApproval))) return NextResponse.json({ error: `AGENT_QUOTE_NOT_READY:${no}`, hint: o.marginApproval === "NO_COST" ? "a quote line has no cost — fill the cost first (QUOTE_COST_MISSING)" : "the margin is below the floor and the MD has not approved it (MARGIN_APPROVAL_REQUIRED)" }, { status: 409 });
  }
  // 随货大字送货标识 (rule 124; asked for by the 硅基员工 2026-12-30): ?template=label on a DNTH answers the A5 label page (HTML, one
  // page per package, ?n= packages) — the same page the 送货 screen prints
  if (u.searchParams.get("template") === "label") {
    if (!/^(TEST-)?DN/.test(no)) return NextResponse.json({ error: "AGENT_LABEL_NEEDS_DNTH", hint: "the delivery label belongs to a delivery note (DNTH…)" }, { status: 400 });
    const { deliveryLabel } = await import("@/server/delivery-label"), { labelHtml } = await import("@/lib/delivery-label");
    const data = await deliveryLabel(no, u.searchParams.get("n") ?? undefined);
    if (!data) return NextResponse.json({ error: "AGENT_NO_SUCH_DOCUMENT" }, { status: 404 });
    await prisma.auditLog.create({ data: { actorId: a.who.id, action: "AGENT_DOCUMENT", target: no, detail: { format: "label" } } }).catch(() => {});
    return new NextResponse(labelHtml(data, { back: "", print: "Print", hint: "A5" }), { headers: { "content-type": "text/html; charset=utf-8", "cache-control": "no-store", "x-content-type-options": "nosniff" } });
  }
  try {
    const r = await renderDocument(no, u.searchParams.get("template") ?? undefined);
    const wantPdf = (u.searchParams.get("format") ?? "pdf") === "pdf";
    const file = wantPdf && r.pdfPath ? r.pdfPath : r.docxPath, ext = file.endsWith(".pdf") ? ".pdf" : ".docx";
    const parts = await downloadParts(no), name = downloadFileName({ no, party: parts.party, subject: parts.subject }, ext);
    await prisma.auditLog.create({ data: { actorId: a.who.id, action: "AGENT_DOCUMENT", target: no, detail: { format: ext.slice(1) } } }).catch(() => {});
    return new NextResponse(new Uint8Array(await readFile(file)), { headers: { "content-type": ext === ".pdf" ? "application/pdf" : "application/vnd.openxmlformats-officedocument.wordprocessingml.document", "content-disposition": `attachment; filename="${asciiFileName(name)}"; filename*=UTF-8''${encodeURIComponent(name)}`, "x-file-name": encodeURIComponent(name) } });
  } catch (e) { return NextResponse.json({ error: errorCode(e) }, { status: errorStatus(e) }); }
}
