import Link from "next/link";
import { redirect } from "next/navigation";
import { getTranslations } from "next-intl/server";
import { currentEmployee } from "@/server/auth";
import { can } from "@/lib/caps";
import { localIso } from "@/lib/dates";
import { TABS, tabOf, type Tab } from "@/lib/talent";
import { listCandidates } from "@/server/talent";
import { Flash } from "@/components/Flash";
import { NavTitle } from "@/components/NavTitle";
import { Card, PageHeader, Table, Tag, btnGhost, filterCls } from "@/components/ui";

export const dynamic = "force-dynamic";

/**
 * 人才池 (朱总 2026-12-01): the people who are not ours yet. Four tabs — 筛选, 面试, 人才池 (fits, not now: in touch on a
 * date), 已结束. In the pool the people to get in touch with come first. HR and the MD only.
 */
export default async function TalentPool({ searchParams }: { searchParams: Promise<{ tab?: string; q?: string; ok?: string; error?: string }> }) {
  const sp = await searchParams;
  const me = await currentEmployee();
  if (!can.staff(me)) redirect("/no-access?roles=MD%20/%20HR");
  const t = await getTranslations("talent");
  const all = await listCandidates(me);
  const tab: Tab = (Object.keys(TABS) as Tab[]).includes(sp.tab as Tab) ? (sp.tab as Tab) : all.some((c) => tabOf(c.stage) === "pool" && c.due != null && c.due <= 0) ? "pool" : "screening";
  // 朱总 2026-12-02: found by name, phone, e-mail or the number of the job site (kept in 来源 or the note) — across every tab
  const q = (sp.q ?? "").trim(), words = q.toLowerCase().split(/\s+/).filter(Boolean), digits = q.replace(/\D/g, "");
  const hit = (c: (typeof all)[number]) => { const hay = [c.name, c.nameLocal, c.email, c.lineId, c.position, c.source, c.note, c.phone].join(" ").toLowerCase(); return words.every((w) => hay.includes(w)) || (digits.length >= 4 && (c.phone ?? "").replace(/\D/g, "").includes(digits)); };
  const rows = q ? all.filter(hit) : all.filter((c) => tabOf(c.stage) === tab).sort((a, b) => (tab === "pool" ? (a.due ?? 9999) - (b.due ?? 9999) : 0));
  const dueNow = all.filter((c) => c.due != null && c.due <= 0).length;
  const day = (d: Date | null | undefined) => (d ? localIso(d)!.slice(0, 10) : "");
  return (
    <div className="space-y-4">
      <PageHeader title={<NavTitle k="candidates" />} badge={<><Tag>{all.filter((c) => tabOf(c.stage) !== "closed").length}</Tag>{dueNow > 0 && <Tag hot>{t("dueCount", { n: dueNow })}</Tag>}</>} newHref="/people/talent/new" newLabel={t("newTitle")} />
      <Flash ok={sp.ok} error={sp.error} />
      <p className="text-sm text-navy/75">{t("hint")}</p>
      <form className="flex flex-wrap items-center gap-2">
        <input name="q" defaultValue={q} placeholder={t("searchPh")} className={`${filterCls} w-full max-w-md`} />
        <button className={btnGhost}>{t("search")}</button>
        {q && <Link href={`/people/talent?tab=${tab}`} className="text-sm text-blue hover:underline">{t("searchClear")}</Link>}
        {q && <span className="text-sm text-navy/70">{t("searchFound", { n: rows.length })}</span>}
      </form>
      <div className="flex flex-wrap gap-1.5 text-sm">
        {(Object.keys(TABS) as Tab[]).map((k) => (
          <Link key={k} href={`/people/talent?tab=${k}`} className={`whitespace-nowrap rounded-full border px-3 py-1 ${k === tab && !q ? "border-navy bg-navy text-white" : "border-navy/25 text-navy/75 hover:border-navy"}`}>{t(`tab.${k}`)} {all.filter((c) => tabOf(c.stage) === k).length}</Link>
        ))}
      </div>
      <Card>
        <div className="overflow-x-auto"><Table head={[t("name"), t("position"), t("stageCol"), t("rating"), tab === "pool" ? t("nextContact") : tab === "closed" ? t("closedWhy") : t("lastInterview"), tab === "pool" ? t("readyWhen") : t("source"), t("owner")]}>
          {rows.map((c) => (
            <tr key={c.id} className={c.due != null && c.due <= 0 ? "bg-[#FFF6E5]" : ""}>
              <td className="whitespace-nowrap"><Link prefetch={false} href={`/people/talent/${c.id}`} className="font-semibold text-blue hover:underline">{c.name}</Link>{c.nameLocal ? <span className="ml-1.5 text-navy/60">{c.nameLocal}</span> : null}</td>
              <td className="min-w-32">{c.position}</td>
              <td className="whitespace-nowrap">{t(`stage.${c.stage}`)}</td>
              <td className="whitespace-nowrap font-mono">{c.rating ?? ""}</td>
              <td className="whitespace-nowrap">{tab === "pool" ? <>{day(c.nextContactAt)}{c.due != null && c.due <= 0 ? <span className="ml-1.5 font-semibold text-alert-ink">{c.due === 0 ? t("dueToday") : t("dueLate", { n: -c.due })}</span> : null}</> : tab === "closed" ? <span className="whitespace-normal text-navy/75">{c.closedReason ?? ""}</span> : c.interview ? <>{day(c.interview.at)} <span className="text-navy/65">{t(`result.${c.interview.result ?? "PENDING"}`)}</span></> : ""}</td>
              <td className="min-w-40 text-navy/75">{tab === "pool" ? c.readyWhen ?? "" : c.source ?? ""}</td>
              <td className="whitespace-nowrap">{c.owner}</td>
            </tr>
          ))}
        </Table></div>
        {!rows.length && <p className="py-4 text-center text-sm text-navy/60">{t("none")}</p>}
      </Card>
    </div>
  );
}
