import { cookies } from "next/headers";
import { NextResponse } from "next/server";
import { portalLoopStatus } from "@/lib/loop/mode";
import { sessionEmployeeCode } from "@/server/auth";

/** Portal sessions are refused. Staff get an empty acknowledgement; the list is the page. */
export async function GET() {
  const jar = await cookies();
  if (jar.get("dcit_portal")?.value) return NextResponse.json({ error: "FORBIDDEN" }, { status: portalLoopStatus("portal") });
  const code = await sessionEmployeeCode();
  if (!code) return NextResponse.json({ error: "FORBIDDEN" }, { status: portalLoopStatus("none") });
  return NextResponse.json({ ok: true });
}
