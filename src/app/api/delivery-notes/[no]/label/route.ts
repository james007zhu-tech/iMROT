import { getTranslations } from "next-intl/server";
import { documentRefusalResponse, notSignedIn, sessionScope } from "@/server/api-auth";
import { deliveryLabel } from "@/server/delivery-label";
import { labelHtml } from "@/lib/delivery-label";

export const dynamic = "force-dynamic";

/**
 * GET /api/delivery-notes/:no/label?n=2 — the A5 delivery label of a DNTH, one page per package (rule 124).
 * A page of its own, without the app's frame, so that what is printed is the label and nothing else. Staff only,
 * and only who may open the delivery note itself.
 */
export async function GET(req: Request, ctx: { params: Promise<{ no: string }> }) {
  const scope = await sessionScope();
  if (!scope) return await notSignedIn();
  if (scope.kind !== "staff") return Response.json({ error: "not found" }, { status: 404 });
  const { no } = await ctx.params;
  const refused = await documentRefusalResponse(scope, no);
  if (refused) return refused;
  const data = await deliveryLabel(no, new URL(req.url).searchParams.get("n") ?? undefined);
  if (!data) return Response.json({ error: "not found" }, { status: 404 });
  const u = await getTranslations("ui");
  return new Response(labelHtml(data, { back: u("labelBack"), print: u("labelPrintNow"), hint: u("labelPaperHint") }), { headers: { "content-type": "text/html; charset=utf-8", "cache-control": "no-store", "x-content-type-options": "nosniff" } });
}
