import { NextResponse } from "next/server";
import { headers } from "next/headers";
import { getTranslations } from "next-intl/server";
import { sessionEmployeeCode } from "@/server/auth";
import { closePartnerLogin, openPartnerLogin } from "@/server/partner-portal";
import { errorCode } from "@/lib/errors";

/**
 * Open (or re-issue, or close) a partner's portal account. The answer carries the one-time link — shown once to the
 * colleague who asked, never stored in clear and never put into a page address.
 */
export async function POST(req: Request) {
  const code = await sessionEmployeeCode();
  if (!code) return NextResponse.json({ error: "forbidden" }, { status: 403 });
  const u = await getTranslations("ui");
  try {
    const body = (await req.json()) as { supplierCode?: string; name?: string; phone?: string; loginId?: string; close?: boolean };
    if (body.close) { if (!body.loginId) throw new Error("BAD_REQUEST"); await closePartnerLogin({ actorCode: code, loginId: body.loginId }); return NextResponse.json({ closed: true }); }
    const r = await openPartnerLogin({ actorCode: code, supplierCode: body.supplierCode, name: body.name, phone: body.phone, loginId: body.loginId });
    const h = await headers();
    const origin = `${h.get("x-forwarded-proto") ?? "https"}://${h.get("host")}`;
    return NextResponse.json({ login: r.login, days: r.days, link: `${origin}/partner/start?t=${r.token}` });
  } catch (e) { const c = errorCode(e).split(":")[0]; return NextResponse.json({ error: u.has(`err_${c}`) ? u(`err_${c}`, { detail: errorCode(e).split(":").slice(1).join(":") }) : c }, { status: 400 }); }
}
