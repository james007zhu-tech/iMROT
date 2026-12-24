import { headers } from "next/headers";
import { getTranslations } from "next-intl/server";
import { doorShutHere } from "@/lib/portal";
import type { Metadata } from "next";
import Link from "next/link";
import { LanguageSwitcher } from "@/components/LanguageSwitcher";

export const metadata: Metadata = { title: "DCiT Partner" };

/** 供应商门户: a partner's own door — phone-first, one column; on a desk screen the same page in two columns (朱总 2026-12-24: 网页版一页布局). Nothing of the staff system and nothing of the customers' portal is here. */
export default async function PartnerLayout({ children }: { children: React.ReactNode }) {
  if (doorShutHere((await headers()).get("host"))) return <div className="mx-auto max-w-xl p-6"><p className="rounded-lg border bg-white p-5 text-sm text-navy/80" data-door-shut>{(await getTranslations("ui"))("doorGone")}</p></div>;
  return (
    <div className="mx-auto min-h-screen max-w-2xl lg:max-w-[1440px]">
      <header className="sticky top-0 z-10 flex print:hidden items-center justify-between bg-navy px-4 py-3 text-white">
        <Link href="/partner" className="font-bold">DCiT · Partner</Link>
        <LanguageSwitcher />
      </header>
      <main className="p-4">{children}</main>
    </div>
  );
}
