import Link from "next/link";
import { redirect } from "next/navigation";
import { getLocale, getTranslations } from "next-intl/server";
import { currentPartner, signOutPartner } from "@/server/auth";
import { partnerInquiries } from "@/server/partner-portal";
import { statementsOf } from "@/server/partner-statement";

export const dynamic = "force-dynamic";
const TONE: Record<string, string> = { TO_CONFIRM: "bg-[#FFF1DD] text-[#8A4B00]", TO_QUOTE: "bg-[#FFF1DD] text-[#8A4B00]", QUOTED: "bg-[#E6EFFB] text-[#0F4C9C]", ACCEPTED: "bg-navy text-white", ORDERED: "bg-navy text-white" };

/**
 * The partner's home — one page (朱总 2026-12-24: "画面极简，网页版一页布局，可以看到：询价处理，历史订单；不超过两层菜单"):
 * on the left the inquiries that wait for the partner (confirm receipt, quote), on the right its orders (in repair, finished,
 * collected) and the monthly statements. One tap opens a paper; there is no third level.
 */
export default async function PartnerHome() {
  const me = await currentPartner();
  const [t, u, locale] = await Promise.all([getTranslations("common"), getTranslations("ui"), getLocale()]);
  const [rows, statements] = await Promise.all([partnerInquiries(me), statementsOf(me.supplierId)]);
  const fmt = (d: Date) => new Intl.DateTimeFormat(locale, { dateStyle: "medium" }).format(d);
  const money = (n: number) => n.toLocaleString("en-US", { minimumFractionDigits: 2 });
  const asking = rows.filter((r) => r.state !== "ORDERED"), orders = rows.filter((r) => r.state === "ORDERED");
  // an order still in the partner's hands comes first: it has progress to report
  const work = (r: (typeof rows)[number]) => { const ms = r.orders.filter((o) => o.sent).flatMap((o) => o.machines); return { n: ms.length, done: ms.filter((m) => m.done || m.back).length, redo: ms.some((m) => m.check === "REDO"), back: ms.length > 0 && ms.every((m) => m.back) }; };
  const rank = (r: (typeof rows)[number]) => { const w = work(r); return w.redo ? 0 : w.n && w.done < w.n ? 1 : w.back ? 3 : 2; };
  orders.sort((a, b) => rank(a) - rank(b) || b.createdAt.getTime() - a.createdAt.getTime());
  const toSign = statements.filter((s) => !s.partnerSignedAt);
  async function out() { "use server"; await signOutPartner(); redirect("/portal/door"); }
  const ask = (r: (typeof rows)[number]) => (
    <li key={r.no}><Link href={`/partner/inquiries/${r.no}`} className="block rounded-xl border bg-white p-3" data-inquiry={r.no}>
      <div className="flex items-center justify-between gap-2"><span className="font-mono font-semibold">{r.no}</span><span className={`whitespace-nowrap rounded-full px-2 py-0.5 text-xs font-semibold ${TONE[r.state]}`}>{u(`ptState_${r.state}`)}</span></div>
      <div className="text-sm text-navy/70">{fmt(r.createdAt)} · {u("ptMachines", { n: r.lines.length })}{r.neededBy ? ` · ${u("ptNeededBy", { date: fmt(r.neededBy) })}` : ""}</div>
      <div className="truncate text-sm text-navy/85">{r.lines[0]?.description}</div>
    </Link></li>
  );
  const order = (r: (typeof rows)[number]) => { const w = work(r); const tone = w.redo ? "bg-[#FFF1DD] text-[#8A4B00]" : w.back ? "bg-[#EEF1F5] text-navy/70" : w.n && w.done === w.n ? "bg-[#E6F5EC] text-[#1F8A4C]" : "bg-navy text-white"; return (
    <li key={r.no}><Link href={`/partner/inquiries/${r.no}#work`} className="block rounded-xl border bg-white p-3" data-order={r.no}>
      <div className="flex items-center justify-between gap-2"><span className="min-w-0 truncate font-mono font-semibold">{r.orders.map((o) => o.no).join(", ") || r.no}</span><span className={`whitespace-nowrap rounded-full px-2 py-0.5 text-xs font-semibold ${tone}`}>{u(w.redo ? "ptOrdRedo" : w.back ? "ptOrdBack" : w.n && w.done === w.n ? "ptOrdDone" : "ptOrdWork", { done: w.done, n: w.n || r.lines.length })}</span></div>
      <div className="flex items-center justify-between gap-2 text-sm text-navy/70"><span className="min-w-0 truncate">{fmt(r.createdAt)} · {r.lines[0]?.description}</span>{r.quote ? <b className="whitespace-nowrap tabular-nums text-navy">{r.quote.currency} {money(r.quote.subtotal)}</b> : null}</div>
    </Link></li>); };
  return (
    <div className="space-y-3">
      {me.admin && <p className="rounded-lg border border-[#E8B15A] bg-[#FFF7E8] p-3 text-sm text-[#7A4300]" data-admin-banner>{u("doorAdminBanner", { company: me.supplier.name })}</p>}
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0"><div className="font-bold">{me.supplier.name}</div><div className="text-sm text-navy/70">{me.name} <span className="ml-1 font-mono">{me.login}</span></div></div>
        <form action={out}><button className="whitespace-nowrap text-sm text-blue">{t("signOut")}</button></form>
      </div>
      {toSign.map((s) => <Link key={s.no} href={`/partner/statements/${s.period}`} className="block rounded-lg border border-[#E8A34A] bg-[#FFFAF2] p-3 text-sm font-semibold text-[#7A4300]" data-statement-due={s.period}>{u(s.state === "DISPUTED" ? "st_dueDisputed" : "st_due", { period: s.period, n: s.lines.length, amount: `${s.currency} ${money(s.total)}` })} →</Link>)}
      <div className="grid gap-4 lg:grid-cols-2 lg:items-start">
        <section data-col="asking" className="min-w-0"><h2 className="mb-2 font-bold text-navy">{u("ptAsking")} <span className="ml-1 text-sm font-normal text-navy/60">{asking.length}</span></h2>
          <ul className="space-y-2">{asking.map(ask)}{asking.length === 0 && <li className="rounded-xl border bg-white p-4 text-sm text-navy/70">{u("ptNothingWaiting")}</li>}</ul></section>
        <section data-col="orders" className="min-w-0"><h2 className="mb-2 font-bold text-navy">{u("ptOrders")} <span className="ml-1 text-sm font-normal text-navy/60">{orders.length}</span></h2>
          <ul className="space-y-2">{orders.map(order)}{orders.length === 0 && <li className="rounded-xl border bg-white p-4 text-sm text-navy/70">{u("ptNoOrders")}</li>}</ul>
          {statements.length > 0 && <div className="mt-3 rounded-xl border bg-white p-3" data-statements><div className="text-sm font-semibold">{u("st_list")}</div>
            <ul className="mt-1 divide-y divide-hair text-sm">{statements.map((s) => <li key={s.no}><Link href={`/partner/statements/${s.period}`} className="flex flex-wrap items-center justify-between gap-x-2 py-1.5"><span className="font-mono">{s.period}</span><span className="text-navy/70">{u("ptMachines", { n: s.lines.length })}</span><b className="tabular-nums">{s.currency} {money(s.total)}</b><span className="text-xs">{u(`st_state_${s.state}`)}</span></Link></li>)}</ul></div>}
        </section>
      </div>
    </div>
  );
}
