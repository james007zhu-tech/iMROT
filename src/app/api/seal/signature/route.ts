import { NextResponse } from "next/server";
import { errorCode, errorStatus } from "@/lib/errors";
import { sessionEmployeeCode } from "@/server/auth";
import { clearOwnSignature, ownSignature, setOwnSignature } from "@/server/seal";

/** 我的签名 — the signed-in person's own signature, and nobody else's: GET shows it to its owner, POST (body = PNG) records or replaces it, DELETE removes it. */
export async function GET() {
  const code = await sessionEmployeeCode();
  if (!code) return NextResponse.json({ error: "not signed in" }, { status: 401 });
  const png = await ownSignature(code);
  return png ? new NextResponse(new Uint8Array(png), { headers: { "content-type": "image/png", "cache-control": "no-store, private" } }) : NextResponse.json({ error: "none" }, { status: 404 });
}
export async function POST(req: Request) {
  const code = await sessionEmployeeCode();
  if (!code) return NextResponse.json({ error: "not signed in" }, { status: 401 });
  try { await setOwnSignature(code, Buffer.from(await req.arrayBuffer())); return NextResponse.json({ ok: true }); }
  catch (e) { return NextResponse.json({ error: errorCode(e) }, { status: errorStatus(e) }); }
}
export async function DELETE() {
  const code = await sessionEmployeeCode();
  if (!code) return NextResponse.json({ error: "not signed in" }, { status: 401 });
  await clearOwnSignature(code);
  return NextResponse.json({ ok: true });
}
