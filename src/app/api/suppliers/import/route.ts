import { NextResponse } from "next/server";
import { getTranslations } from "next-intl/server";
import { sessionEmployeeCode } from "@/server/auth";
import { importSuppliers } from "@/server/purchasing";
import { errorCode } from "@/lib/errors";

/** 批量导入: { text, commit } → what each row is (new, on file already, twice in the table, a problem) — written only with commit. */
export async function POST(req: Request) {
  const code = await sessionEmployeeCode();
  if (!code) return NextResponse.json({ error: "forbidden" }, { status: 403 });
  const u = await getTranslations("ui");
  const say = (msg: string) => { const [c, ...rest] = msg.split(":"); return /^[A-Z_]+$/.test(c) && u.has(`err_${c}`) ? u(`err_${c}`, { detail: rest.join(":") }) : msg; };
  try {
    const body = (await req.json()) as { text?: string; commit?: boolean };
    const r = await importSuppliers({ actorCode: code, text: String(body.text ?? "").slice(0, 2_000_000), commit: body.commit === true });
    return NextResponse.json({ rows: r.rows.map((x) => ({ ...x, problem: x.problem ? say(x.problem) : undefined })), unknown: r.unknown });
  } catch (e) { return NextResponse.json({ error: say(errorCode(e)) }, { status: 400 }); }
}
