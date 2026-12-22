import { redirect } from "next/navigation";
import { getTranslations } from "next-intl/server";
import { doorAdmin, partnerSession, sessionContactId } from "@/server/auth";

export const dynamic = "force-dynamic";

/**
 * 一个域名、一家一个入口 (朱总 2026-12-22): the bare domain, and every address that is nobody's door. It says to use the
 * company's own address and names no company — nobody learns here who our customers and suppliers are. A person who is
 * signed in is sent on to their own home.
 */
export default async function NoDoor({ searchParams }: { searchParams: Promise<{ gone?: string }> }) {
  const { gone } = await searchParams;
  if (!gone) {
    if ((await sessionContactId()) || (await doorAdmin("C"))) redirect("/portal");
    if (await partnerSession()) redirect("/partner");
  }
  const u = await getTranslations("ui");
  return (
    <div className="rounded-lg border bg-white p-5" data-door-notice>
      <h1 className="text-base font-semibold text-navy">{u("doorNoticeTitle")}</h1>
      <p className="mt-2 text-sm text-navy/80">{u(gone ? "doorGone" : "doorNoticeBody")}</p>
    </div>
  );
}
