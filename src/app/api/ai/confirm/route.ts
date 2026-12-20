import { notSignedIn } from "@/server/api-auth";
import { forgetNotices } from "@/server/notify";
import { NextResponse } from "next/server";
import { errorCode, errorStatus } from "@/lib/errors";
import { sessionEmployeeCode } from "@/server/auth";
import { decideAction } from "@/server/ai-actions";

/** POST { id, go } — the person confirms (or cancels) an action the assistant prepared. Staff only; owner only. */
export async function POST(req: Request) {
  setTimeout(forgetNotices, 1500); // the bell recounts after this change (2026-11-19)
  const code = await sessionEmployeeCode();
  if (!code) return await notSignedIn();
  try {
    const { id, go, answers } = await req.json();
    // 设备进门: what the person filled in on the card — short texts only; a per-machine answer is keyed name_<n>
    // (serial_0, serial_1 … the serial number typed for a plate the reading got none from), so a batch may bring a few dozen
    const said: Record<string, string> = {};
    if (answers && typeof answers === "object") for (const [k, v] of Object.entries(answers as Record<string, unknown>).slice(0, 60)) if (typeof v === "string" && v.trim() && /^[a-zA-Z]{1,24}(_\d{1,3})?$/.test(k)) said[k] = v.trim().slice(0, 600);
    return NextResponse.json(await decideAction(String(id), code, !!go, said));
  } catch (e) { return NextResponse.json({ error: errorCode(e) }, { status: errorStatus(e) }); }
}
