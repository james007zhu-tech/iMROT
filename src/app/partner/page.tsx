import Link from "next/link";
import { redirect } from "next/navigation";
import { getLocale, getTranslations } from "next-intl/server";
import { currentPartner, signOutPartner } from "@/server/auth";
import { partnerInquiries } from "@/server/partner-portal";

export const dynamic = "force-dynamic";
const TONE: Record<string, string> = { TO_CONFIRM: "bg-[#FFF1DD] text-[#8A4B00]", TO_QUOTE: "bg-[#FFF1DD] text-[#8A4B00]", QUOTED: "bg-[#E6EFFB] text-[#0F4C9C]", ACCEPTED: "bg-navy text-white", ORDERED: "bg-navy text-white" };

/** The partner's home: the inquiries DCiT wrote for it — what waits for the partner first. */
export default async function PartnerHome() {
  const me = await currentPartner();
  const [t, u, locale] = await Promise.all([getTranslations("common"), getTranslations("ui"), getLocale()]);
  const rows = await partnerInquiries(me);
  const fmt = (d: Date) => new Intl.DateTimeFormat(locale, { dateStyle: "medium" }).format(d);
  const waiting = rows.filter((r) => r.state === "TO_CONFIRM" || r.state === "TO_QUOTE"), rest = rows.filter((r) => !waiting.includes(r));
  async function out() { "use server"; await signOutPartner(); redirect("/portal/door"); }
  const card = (r: (typeof rows)[number]) => (
    <li key={r.no}><Link href={`/partner/inquiries/${r.no}`} className="block rounded-xl border bg-white p-4">
      <div className="flex items-center justify-between gap-2"><span className="font-mono font-semibold">{r.no}</span><span className={`whitespace-nowrap rounded-full px-2 py-0.5 text-xs font-semibold ${TONE[r.state]}`}>{u(`ptState_${r.state}`)}</span></div>
      <div className="text-sm text-navy/70">{fmt(r.createdAt)} · {u("ptMachines", { n: r.lines.length })}{r.neededBy ? ` · ${u("ptNeededBy", { date: fmt(r.neededBy) })}` : ""}</div>
      <div className="truncate text-sm text-navy/85">{r.lines[0]?.description}</div>
    </Link></li>
  );
  return (
    <div className="space-y-4">
      {me.admin && <p className="rounded-lg border border-[#E8B15A] bg-[#FFF7E8] p-3 text-sm text-[#7A4300]" data-admin-banner>{u("doorAdminBanner", { company: me.supplier.name })}</p>}
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0"><div className="font-bold">{me.supplier.name}</div><div className="text-sm text-navy/70">{me.name} <span className="ml-1 font-mono">{me.login}</span></div></div>
        <form action={out}><button className="whitespace-nowrap text-sm text-blue">{t("signOut")}</button></form>
      </div>
      <section><h2 className="mb-2 font-bold text-navy">{u("ptWaiting")}</h2><ul className="space-y-2">{waiting.map(card)}{waiting.length === 0 && <li className="rounded-xl border bg-white p-4 text-sm text-navy/70">{u("ptNothingWaiting")}</li>}</ul></section>
      {rest.length > 0 && <section><h2 className="mb-2 font-bold text-navy">{u("ptOthers")}</h2><ul className="space-y-2">{rest.map(card)}</ul></section>}
    </div>
  );
}
