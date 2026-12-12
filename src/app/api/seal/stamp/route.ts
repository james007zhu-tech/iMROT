import { NextResponse } from "next/server";
import { errorCode, errorStatus } from "@/lib/errors";
import { sessionEmployeeCode } from "@/server/auth";
import { companyStamp, setCompanyStamp } from "@/server/seal";

/** 公司章 — the MD alone: GET shows it, POST (body = PNG) uploads or replaces it. Everyone else is refused by src/server/seal.ts. */
export async function GET() {
  const code = await sessionEmployeeCode();
  if (!code) return NextResponse.json({ error: "not signed in" }, { status: 401 });
  try {
    const png = await companyStamp(code);
    return png ? new NextResponse(new Uint8Array(png), { headers: { "content-type": "image/png", "cache-control": "no-store, private" } }) : NextResponse.json({ error: "none" }, { status: 404 });
  } catch (e) { return NextResponse.json({ error: errorCode(e) }, { status: 403 }); }
}
export async function POST(req: Request) {
  const code = await sessionEmployeeCode();
  if (!code) return NextResponse.json({ error: "not signed in" }, { status: 401 });
  try { await setCompanyStamp(code, Buffer.from(await req.arrayBuffer())); return NextResponse.json({ ok: true }); }
  catch (e) { const c = errorCode(e); return NextResponse.json({ error: c }, { status: c === "NO_PERMISSION" ? 403 : errorStatus(e) }); }
}
