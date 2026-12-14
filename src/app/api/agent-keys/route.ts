import { NextResponse } from "next/server";
import { getTranslations } from "next-intl/server";
import { sessionEmployeeCode } from "@/server/auth";
import { issueAgentKey, revokeAgentKey } from "@/server/agent-keys";
import { errorCode } from "@/lib/errors";

/**
 * 工作钥匙: the MD makes (or ends) the key of a 硅基员工. The answer carries the key — shown once to the MD who asked,
 * never stored in clear, never put into a page address or a log.
 */
export async function POST(req: Request) {
  const code = await sessionEmployeeCode();
  if (!code) return NextResponse.json({ error: "forbidden" }, { status: 403 });
  const u = await getTranslations("ui");
  try {
    const body = (await req.json()) as { code?: string; revoke?: boolean; note?: string };
    if (!body.code) throw new Error("BAD_REQUEST");
    if (body.revoke) return NextResponse.json(await revokeAgentKey({ actorCode: code, code: body.code, note: body.note }));
    const r = await issueAgentKey({ actorCode: code, code: body.code });
    return NextResponse.json(r, { headers: { "cache-control": "no-store" } });
  } catch (e) {
    const c = errorCode(e).split(":")[0];
    return NextResponse.json({ error: u.has(`err_${c}`) ? u(`err_${c}`) : c }, { status: c === "MD_ONLY" ? 403 : 400 });
  }
}
