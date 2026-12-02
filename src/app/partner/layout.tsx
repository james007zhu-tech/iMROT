import type { Metadata } from "next";
import Link from "next/link";
import { LanguageSwitcher } from "@/components/LanguageSwitcher";

export const metadata: Metadata = { title: "DCiT Partner" };

/** 供应商门户: a partner's own door — phone-first, one column. Nothing of the staff system and nothing of the customers' portal is here. */
export default function PartnerLayout({ children }: { children: React.ReactNode }) {
  return (
    <div className="mx-auto min-h-screen max-w-2xl">
      <header className="sticky top-0 z-10 flex items-center justify-between bg-navy px-4 py-3 text-white">
        <Link href="/partner" className="font-bold">DCiT · Partner</Link>
        <LanguageSwitcher />
      </header>
      <main className="p-4">{children}</main>
    </div>
  );
}
