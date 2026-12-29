import { NextResponse } from "next/server";
import { openInquiry } from "@/server/parts-desk";
import { xlsx } from "@/lib/xlsx-lite";

export const dynamic = "force-dynamic";

/** The inquiry of a link as a spreadsheet the supplier can fill in and send back: the goods, and empty columns for its answer. */
export async function GET(_req: Request, { params }: { params: Promise<{ token: string }> }) {
  const q = await openInquiry((await params).token);
  if (!q) return new NextResponse("Not found", { status: 404 });
  const rows = [["No.", "Part no.", "Description", "Qty", "Unit", "Unit price", "Currency", "Lead time (days)", "Remark"], ...q.lines.map((l) => [l.lineNo, l.vendorPartNo ?? "", l.description, l.qty, l.unit ?? "pcs", null, null, null, null])];
  const body = xlsx(q.no, rows, [6, 26, 56, 8, 8, 14, 10, 16, 30]);
  return new NextResponse(Buffer.from(body), { headers: { "Content-Type": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", "Content-Disposition": `attachment; filename="${q.no}.xlsx"`, "Cache-Control": "no-store", "X-Robots-Tag": "noindex" } });
}
