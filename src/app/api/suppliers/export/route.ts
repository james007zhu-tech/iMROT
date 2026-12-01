import { NextResponse } from "next/server";
import { sessionEmployeeCode } from "@/server/auth";
import { exportSuppliers } from "@/server/purchasing";
import { errorCode } from "@/lib/errors";
import { localIso } from "@/lib/dates";

/** The supplier list as a spreadsheet file (CSV with a byte-order mark, so Excel reads the Thai and Chinese); the import reads it back. */
export async function GET() {
  const code = await sessionEmployeeCode();
  if (!code) return NextResponse.json({ error: "forbidden" }, { status: 403 });
  try {
    const csv = await exportSuppliers(code);
    return new NextResponse(csv, { headers: { "content-type": "text/csv; charset=utf-8", "content-disposition": `attachment; filename="DCiT_suppliers_${localIso(new Date())!.slice(0, 10)}.csv"` } });
  } catch (e) { return NextResponse.json({ error: errorCode(e) }, { status: 403 }); }
}
