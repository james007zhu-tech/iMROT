import { NextResponse } from "next/server";
import { getTranslations } from "next-intl/server";
import { prisma } from "@/lib/db";
import { currentEmployee } from "@/server/auth";
import { assetScope } from "@/server/scope";
import { repairModeHint } from "@/server/repair-mode";

/**
 * GET /api/service-orders/mode-hint?assets=ATH…,ATH…&symptom=  — 谁来修 (朱总 2026-12-16): the evidence for 维修 vs 合作维修
 * on the new-order form, as the machines are picked and the fault is typed. Machines outside the person's scope are ignored.
 */
export async function GET(req: Request) {
  const me = await currentEmployee().catch(() => null);
  if (!me) return NextResponse.json({ error: "UNAUTHENTICATED" }, { status: 401 });
  const u = new URL(req.url);
  const codes = (u.searchParams.get("assets") ?? "").split(",").map((s) => s.trim()).filter(Boolean).slice(0, 30);
  const symptom = (u.searchParams.get("symptom") ?? "").slice(0, 400);
  const ids = codes.length ? (await prisma.asset.findMany({ where: { AND: [await assetScope(me), { code: { in: codes } }] }, select: { id: true } })).map((a) => a.id) : [];
  const h = await repairModeHint({ assetIds: ids, symptom });
  const t = await getTranslations("ui");
  return NextResponse.json({ suggest: h.suggest, strong: h.strong, why: h.why.map((w) => t(w.k, w.p)), partners: h.partners.length ? t("rmPartners", { list: h.partners.join("、") }) : null }, { headers: { "Cache-Control": "no-store" } });
}
