import { Icon } from "@/components/Icon";
import { VersionTag } from "@/components/ReleaseBanner";
import Link from "next/link";
import { getTranslations } from "next-intl/server";
import { LanguageSwitcher } from "@/components/LanguageSwitcher";
import { AiAssistant } from "@/components/AiAssistant";
import { NavLinks } from "@/components/NavLinks";
import { currentEmployee, signOut } from "@/server/auth";
import { redirect } from "next/navigation";
import { Suspense } from "react";
import { NAV } from "@/lib/nav";
import { ledgerFor, mangoToday } from "@/server/agent";
import { MessageCenter } from "@/components/MessageCenter";
import { PhoneTables } from "@/components/PhoneTables";
import { MenuGuard } from "@/components/MenuGuard";
import { DraftKeeper } from "@/components/DraftKeeper";
import { MenuFit } from "@/components/MenuFit";
import { PathTrack } from "@/components/PathTrack";
import { SelectSearch } from "@/components/SelectSearch";
import { FileShare } from "@/components/FileShare";
import { draftCount } from "@/server/drafts";
import { NavTrail } from "@/components/BackLink";
import { hiddenFor, menuKeyOf, ownersOf } from "@/server/perm";
import { pathAllows, hasRole } from "@/lib/caps";
import { headers } from "next/headers";

export default async function AppLayout({ children }: { children: React.ReactNode }) {
  const me = await currentEmployee(); // redirects to /login when not signed in
  const t = await getTranslations("nav");
  const c = await getTranslations("common");
  // 一本账 (2026-12-12): the bell reads 芒果's ledger — a reminder query must never take the page down
  const ledger = await ledgerFor(me).catch((e) => { console.warn(`[agent] bell ${me.code}: ${(e as Error).message.slice(0, 160)}`); return { open: [], done: [] }; });
  const mangoCount = hasRole(me, "MD") ? (await mangoToday().catch(() => [])).length : undefined;
  const drafts = await draftCount(me).catch(() => 0);
  // 权限管理: entries this role may not open leave the menu, and the page behind them is refused (server on arrival, client on moves inside the app)
  const hidden = await hiddenFor(me).catch(() => new Set<string>());
  const here = (await headers()).get("x-dcit-path");
  const refused = !!here && (hidden.has(menuKeyOf(here) ?? "") || !pathAllows(me, here));
  const guardItems = NAV.flatMap((g) => g.items.map((i) => ({ href: i.href, blocked: hidden.has(i.key), owners: hidden.has(i.key) ? ownersOf(i.href) : "" })));
  async function out() { "use server"; await signOut(); redirect("/login"); }
  return (
    <div className="min-h-screen md:flex">
      {/* phone: the menu is a drawer behind <Icon name="menu" /> (checkbox, no script); desktop: the side column */}
      <input id="navtoggle" type="checkbox" className="peer hidden" aria-hidden />
      <label htmlFor="navtoggle" className="fixed inset-0 z-40 hidden bg-navy/40 peer-checked:block md:!hidden" aria-hidden />
      <aside className="fixed inset-y-0 left-0 z-50 hidden w-[82vw] max-w-xs flex-col overflow-y-auto border-r border-hair bg-white text-navy shadow-2xl peer-checked:flex md:sticky md:top-0 md:z-auto md:flex md:h-screen md:w-56 md:max-w-none md:shrink-0 md:shadow-none">
        <div className="flex items-center justify-between px-4 py-3 md:block md:px-5 md:pt-5">
          <Link href="/home" aria-label={c("appName")}><img src="/brand/dcit-logo.png" alt="DCiT" className="h-9 w-auto md:h-11" /></Link>
          <div className="md:mt-2 md:-ml-2"><LanguageSwitcher tone="light" /></div>
        </div>
        <form action="/search" className="mx-3 mb-2 flex gap-1 md:hidden"><input name="q" placeholder={c("search")} className="w-full rounded-md border px-3 py-2 text-sm" /><button className="rounded-md border border-navy/45 px-3 text-sm"><Icon name="search" /></button></form>
        {/* OPD: the MD sees the employee list; everyone else sees only their own file (decision 2026-11-08). */}
        <Suspense><NavLinks groups={NAV.filter((g) => g.href || g.items.some((i) => (!i.mdOnly || hasRole(me, "MD")) && !hidden.has(i.key))).map((g) => ({ key: g.key, label: t(g.key), href: g.href, items: g.items.filter((i) => (!i.mdOnly || hasRole(me, "MD")) && !hidden.has(i.key)).map((i) => i.key === "talent" && !hasRole(me, "MD") ? { key: i.key, href: `/people/${me.code}`, label: t("opdSelf") } : { key: i.key, href: i.href, label: t(i.key), soon: i.soon }) }))} /></Suspense>
        <div className="mt-auto flex items-center justify-between border-t border-hair px-4 py-3 text-sm text-navy/70 md:hidden"><Link href="/me" className="text-navy"><Icon name="user" /> {c("me")} · {me.name}</Link><form action={out}><button className="text-blue">{c("signOut")}</button></form></div>
        <VersionTag className="px-4 pb-3 md:mt-auto md:px-5 md:pt-3" />
      </aside>
      <div className="min-w-0 flex-1">
        <header className="sticky top-0 z-30 flex items-center gap-3 border-b border-line bg-white px-3 py-2 md:static md:px-4">
          <label htmlFor="navtoggle" className="flex h-9 w-9 cursor-pointer items-center justify-center rounded-full text-navy hover:bg-tint md:hidden" aria-label="menu"><svg viewBox="0 0 24 24" className="h-5 w-5 fill-none stroke-current" strokeWidth={2} strokeLinecap="round"><path d="M4 7h16M4 12h16M4 17h10" /></svg></label>
          <Link href="/home" aria-label={c("appName")} className="flex flex-1 justify-center md:hidden"><img src="/brand/dcit-logo.png" alt="DCiT" className="h-8 w-auto" /></Link>
          <form action="/search" className="hidden w-full max-w-md gap-1 md:flex"><input name="q" placeholder={c("search")} className="w-full rounded-md border px-3 py-1.5 text-sm" /><button className="rounded-md border border-navy/45 px-3 text-sm"><Icon name="search" /></button></form>
          <div className="flex items-center gap-3 text-sm text-navy/70 md:ml-auto">{/* 草稿箱 (朱总 2026-12-03): beside the bell, with the number of things started and not finished */}
            <Link href="/drafts" title={c("draftBox")} aria-label={c("draftBox")} className="relative flex h-9 w-9 items-center justify-center rounded-full border border-navy/25 bg-white text-navy hover:bg-tint">
              <svg viewBox="0 0 24 24" className="h-[18px] w-[18px] fill-none stroke-current" strokeWidth={1.8} strokeLinecap="round" strokeLinejoin="round"><path d="M4 13l2.2-7.2A1.5 1.5 0 0 1 7.6 4.7h8.8a1.5 1.5 0 0 1 1.4 1.1L20 13" /><path d="M4 13v4.5A1.5 1.5 0 0 0 5.5 19h13a1.5 1.5 0 0 0 1.5-1.5V13h-4.5l-1.2 2.2h-4.6L8.5 13H4z" /></svg>
              {drafts > 0 && <span className="absolute -right-1.5 -top-1.5 min-w-[18px] rounded-full bg-[#E6A23C] px-1 text-center text-[11px] font-bold leading-[18px] text-white">{drafts > 99 ? "99+" : drafts}</span>}
            </Link>
            <MessageCenter open={ledger.open} done={ledger.done} mangoCount={mangoCount} md={hasRole(me, "MD")} /><Link href="/me" title={c("me")} className="hidden rounded-full border border-hair px-3 py-1 text-navy hover:bg-tint md:inline"><Icon name="user" /> {c("me")} · {me.name}</Link><form action={out} className="hidden md:block"><button className="text-blue">{c("signOut")}</button></form></div>
        </header>
        <main className="p-4 pb-24 md:p-6 md:pb-24 xl:px-5 xl:pt-3">{refused ? <div className="rounded-xl border bg-white p-8 text-center text-sm text-navy">{c("noAccess", { roles: ownersOf(here ?? "") })}</div> : <Suspense><NavTrail /><DraftKeeper labels={{ found: c("draftFound", { time: "{time}" }), drop: c("draftDrop"), offer: c("draftOffer", { time: "{time}" }), restore: c("draftRestore"), check: c("draftCheck") }} /><MenuFit /><Suspense fallback={null}><PathTrack /></Suspense><SelectSearch labels={{ search: c("ssSearch"), none: c("ssNone"), more: c("ssMore", { n: "{n}" }), close: c("close"), add: c("ssAdd", { name: "{name}" }), addHow: c("ssAddHow"), addSearch: c("ssAddSearch") }} /><FileShare /><MenuGuard items={guardItems} message={c("noAccess", { roles: "{roles}" })}>{children}</MenuGuard></Suspense>}</main>
      </div>
      <Suspense><PhoneTables more={c("oneMoreLine")} /></Suspense>
      <AiAssistant scope="staff" />
    </div>
  );
}
