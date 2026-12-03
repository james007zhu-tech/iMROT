/**
 * /api/drafts — the server's copy of the forms a person is filling in (草稿箱, 朱总 2026-12-03). The browser's draft
 * keeper writes here what it writes to its own storage: PUT keeps a draft, DELETE drops it (the form was saved, or the
 * person dropped it), GET ?path= hands back the drafts of one page so another device can offer them.
 */
import { NextResponse } from "next/server";
import { prisma } from "@/lib/db";
import { sessionEmployeeCode } from "@/server/auth";
import { dropFormDraft, formDraftsOn, saveFormDraft } from "@/server/drafts";

export const dynamic = "force-dynamic";
async function me() { const code = await sessionEmployeeCode(); return code ? prisma.employee.findUnique({ where: { code }, select: { id: true } }) : null; }

export async function GET(req: Request) {
  const who = await me(); if (!who) return NextResponse.json({ error: "not signed in" }, { status: 401 });
  const path = new URL(req.url).searchParams.get("path") ?? "";
  return NextResponse.json({ drafts: path.startsWith("/") ? await formDraftsOn(who.id, path) : [] });
}
export async function PUT(req: Request) {
  const who = await me(); if (!who) return NextResponse.json({ error: "not signed in" }, { status: 401 });
  try { await saveFormDraft(who.id, await req.json()); return NextResponse.json({ ok: true }); }
  catch (e) { return NextResponse.json({ error: (e as Error).message.slice(0, 40) }, { status: 400 }); }
}
export async function DELETE(req: Request) {
  const who = await me(); if (!who) return NextResponse.json({ error: "not signed in" }, { status: 401 });
  const key = new URL(req.url).searchParams.get("key") ?? "";
  if (key) await dropFormDraft(who.id, key);
  return NextResponse.json({ ok: true });
}
