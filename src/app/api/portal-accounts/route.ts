import { NextResponse } from "next/server";
import { headers } from "next/headers";
import { getTranslations } from "next-intl/server";
import { sessionEmployeeCode } from "@/server/auth";
import { closePortalAccount, openPortalAccount } from "@/server/portal";
import { errorCode } from "@/lib/errors";

/**
 * Open (or re-issue, or close) a customer's portal account. The answer carries the one-time link — shown once to the
 * colleague who asked, never stored in clear and never put into a page address.
 */
export async function POST(req: Request) {
  const code = await sessionEmployeeCode();
  if (!code) return NextResponse.json({ error: "forbidden" }, { status: 403 });
  const u = await getTranslations("ui");
  try {
    const body = (await req.json()) as { contactId?: string; close?: boolean };
    if (!body.contactId) throw new Error("BAD_REQUEST");
    if (body.close) { await closePortalAccount({ contactId: body.contactId, actorCode: code }); return NextResponse.json({ closed: true }); }
    const r = await openPortalAccount({ contactId: body.contactId, actorCode: code });
    const h = await headers();
    const origin = process.env.PORTAL_ORIGIN || `${h.get("x-forwarded-proto") ?? "https"}://${h.get("host")}`;
    return NextResponse.json({ login: r.login, days: r.days, link: `${origin}/portal/start?t=${r.token}` });
  } catch (e) { const c = errorCode(e).split(":")[0]; return NextResponse.json({ error: u.has(`err_${c}`) ? u(`err_${c}`, { detail: errorCode(e).split(":").slice(1).join(":") }) : c }, { status: 400 }); }
}
