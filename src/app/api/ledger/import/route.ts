import { NextResponse } from "next/server";
import { sessionEmployeeCode } from "@/server/auth";
import { importLedger } from "@/server/ledger";
import { errorCode } from "@/lib/errors";

/** 帐目明细 · 导入: the pasted sheet read row by row (`commit` false = only the preview). MD and finance only (the service checks). */
export async function POST(req: Request) {
  const code = await sessionEmployeeCode();
  if (!code) return NextResponse.json({ error: "forbidden" }, { status: 403 });
  try {
    const b = (await req.json()) as { text?: string; commit?: boolean };
    return NextResponse.json(await importLedger({ actorCode: code, text: String(b.text ?? ""), commit: !!b.commit }));
  } catch (e) { return NextResponse.json({ error: errorCode(e) }, { status: 400 }); }
}
