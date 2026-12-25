import { headers } from "next/headers";
import { doorShutHere } from "@/lib/portal";
import { MenuFit } from "@/components/MenuFit";
import { FileShare } from "@/components/FileShare";
import type { Metadata } from "next";
import Link from "next/link";
import { getTranslations } from "next-intl/server";
import { LanguageSwitcher } from "@/components/LanguageSwitcher";
import { AiAssistant } from "@/components/AiAssistant";

// The portal installs as its own home-screen app: its icon opens the portal. The staff icon opens /home — until
// 2026-11-15 the one manifest started every home-screen icon at /portal, so staff typed their password into the
// customer sign-in and were told it was wrong.
export const metadata: Metadata = { title: "DCiT Portal", manifest: "/portal.webmanifest" };

/** Customer portal: phone-first, one column, big tap targets. Same data, restricted to the contact's customer. A page that marks itself `data-wide` (the equipment dashboard) uses the desk screen. */
export default async function PortalLayout({ children }: { children: React.ReactNode }) {
  const t = await getTranslations("common");
  // 旧地址全废掉 (朱总 2026-12-22): once PORTAL_ONLY=on, this portal answers on its own host only — elsewhere a notice, no redirect
  if (doorShutHere((await headers()).get("host"))) return <div className="mx-auto max-w-xl p-6"><p className="rounded-lg border bg-white p-5 text-sm text-navy/80" data-door-shut>{(await getTranslations("ui"))("doorGone")}</p></div>;
  return (
    <div className="mx-auto min-h-screen max-w-xl has-[[data-wide]]:max-w-[1500px]">
      <header className="sticky top-0 z-10 flex items-center justify-between bg-navy px-4 py-3 text-white">
        <Link href="/portal" className="font-bold">{t("appName")}</Link>
        <LanguageSwitcher />
      </header>
      <main className="p-4">{children}</main>
      <MenuFit /><FileShare />
      <AiAssistant scope="portal" />
    </div>
  );
}
