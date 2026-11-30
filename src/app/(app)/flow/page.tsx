import Link from "next/link";
import { getTranslations } from "next-intl/server";
import { currentEmployee } from "@/server/auth";
import { hasRole } from "@/lib/caps";
import { localIso } from "@/lib/dates";
import { guarded } from "@/lib/action-result";
import { flowBoard, playbooks, recentFlowEvents, scoreboard, takeBackPlaybook } from "@/server/flow";
import type { Change } from "@/lib/flow";
import { Flash } from "@/components/Flash";
import { Card, PageHeader, Table, Tag, btnGhost } from "@/components/ui";

export const dynamic = "force-dynamic";

/** the longest overdue come first; beyond this many the page says how many more there are */
const SHOW = 200;
const LATE = ["", "bg-[#FFF6E5] text-[#8A5A12]", "bg-[#FDE7D3] text-[#9A4A00]", "bg-alert/15 text-alert-ink"] as const;

/**
 * 调度 (朱总 2026-11-30: "靠系统来驱动"): where every open order stands — the step, in whose hands, how long, against how
 * long such a step usually takes — worked out from the documents, not typed by anyone. Below it, the playbooks the
 * system runs on (data, versioned: the days are learned from our own orders) and, for the MD, the scoreboard.
 */
export default async function Flow({ searchParams }: { searchParams: Promise<{ who?: string; ok?: string; error?: string }> }) {
  const sp = await searchParams;
  const [me, t] = await Promise.all([currentEmployee(), getTranslations("flow")]);
  const md = hasRole(me, "MD");
  const [all, books, events, score] = await Promise.all([flowBoard(me), playbooks(), recentFlowEvents(), md ? scoreboard() : null]);
  const mineOnly = sp.who === "me";
  const rows = mineOnly ? all.filter((r) => r.ownerId === me.id) : all;
  const late = all.filter((r) => r.late > 0).length;
  const day = (d: Date) => localIso(d)!.slice(5, 10);
  const num = (n: number) => (Number.isInteger(n) ? String(n) : n.toFixed(1));
  const pct = (n: number | null) => (n == null ? "—" : `${Math.round(n * 100)}%`);
  const changeLine = (c: Change) => t("changed", { step: t(`step.${c.step}`), from: num(c.from), to: num(c.to), n: c.n });
  async function takeBack(key: string) {
    "use server";
    await guarded(async () => { const who = await currentEmployee(); await takeBackPlaybook(key, who.code); return "saved"; }, "/flow");
  }
  return (
    <div className="space-y-4">
      <PageHeader title={t("title")} badge={<Tag hot={late > 0}>{late ? t("lateCount", { n: late, all: all.length }) : t("count", { n: all.length })}</Tag>} />
      <Flash ok={sp.ok} error={sp.error} />
      <p className="text-sm text-navy/75">{t("hint")}</p>
      {score && (
        <Card title={t("score")}>
          <div className="grid grid-cols-2 gap-3 md:grid-cols-5">
            {([
              [t("scoreDoor"), score.doorDays == null ? "—" : t("daysN", { n: num(score.doorDays) }), score.doorN],
              [t("scoreRework"), pct(score.rework), score.reworkN],
              [t("scoreMargin"), pct(score.margin), score.marginN],
              [t("scoreCollect"), score.collectDays == null ? "—" : t("daysN", { n: num(score.collectDays) }), score.collectN],
              [t("scoreMango"), score.offered ? `${score.taken} / ${score.offered}` : "—", score.offered],
            ] as [string, string, number][]).map(([k, v, n]) => (
              <div key={k} className="rounded-lg border border-navy/15 bg-white px-3 py-2">
                <div className="whitespace-nowrap text-xs text-navy/60">{k}</div>
                <div className="whitespace-nowrap text-xl font-bold text-navy">{v}</div>
                <div className="whitespace-nowrap text-xs text-navy/55">{n ? t("fromN", { n }) : t("noData")}</div>
              </div>
            ))}
          </div>
        </Card>
      )}
      <Card title={<span className="flex flex-wrap items-center gap-2">{t("board")}<span className="flex gap-1 text-xs font-normal"><Link href="/flow" className={`rounded-full border px-2 py-0.5 ${mineOnly ? "border-navy/25 text-navy/70" : "border-navy bg-navy text-white"}`}>{t("all")} {all.length}</Link><Link href="/flow?who=me" className={`rounded-full border px-2 py-0.5 ${mineOnly ? "border-navy bg-navy text-white" : "border-navy/25 text-navy/70"}`}>{t("mine")} {all.filter((r) => r.ownerId === me.id).length}</Link></span></span>}>
        <div className="overflow-x-auto"><Table head={[t("colOrder"), t("colCustomer"), t("colStep"), t("colHolder"), t("colSince"), t("colDays"), t("colUsual"), ""]}>
          {rows.slice(0, SHOW).map((r) => (
            <tr key={r.no} className={LATE[r.late]}>
              <td className="whitespace-nowrap font-mono"><Link prefetch={false} href={`/service-orders/${r.no}`} className="text-blue hover:underline">{r.no}</Link></td>
              <td className="min-w-32">{r.customer}</td>
              <td className="whitespace-nowrap"><Link prefetch={false} href={r.href} className="font-semibold text-navy hover:underline">{t(`step.${r.step}`)}</Link>{r.cat ? <span className="ml-1.5 rounded border border-navy/25 px-1 text-[11px] text-navy/65">{t(`cat.${r.cat}`)}</span> : null}</td>
              <td className="whitespace-nowrap">{r.holder === "SYSTEM" ? t("holder.SYSTEM") : r.holderName || t(`holder.${r.holder}`)}{(r.holder === "SUPPLIER" || r.holder === "CUSTOMER") && r.ownerName ? <span className="ml-1 text-xs text-navy/60">{t("chasedBy", { who: r.ownerName })}</span> : null}</td>
              <td className="whitespace-nowrap font-mono text-navy/70">{day(r.since)}</td>
              <td className="whitespace-nowrap text-right font-mono font-semibold">{num(r.daysIn)}</td>
              <td className="whitespace-nowrap text-right font-mono text-navy/70" title={r.n ? t("learnedFrom", { n: r.n }) : t("notLearned")}>{num(r.usual)}{r.n ? "" : "*"}</td>
              <td className="whitespace-nowrap text-xs">{r.late ? t(`late${r.late}`) : ""}</td>
            </tr>
          ))}
        </Table></div>
        {!rows.length && <p className="py-4 text-center text-sm text-navy/60">{t("none")}</p>}
        {rows.length > SHOW && <p className="mt-2 text-sm text-navy/60">{t("moreRows", { n: rows.length - SHOW })}</p>}
        <p className="mt-2 text-xs text-navy/55">{t("starNote")}</p>
      </Card>
      <Card title={t("books")}>
        <p className="mb-3 text-sm text-navy/75">{t("booksHint")}</p>
        <div className="space-y-4">
          {Object.values(books).map((b) => (
            <div key={b.key} className="border-t border-hair pt-3 first:border-0 first:pt-0">
              <div className="flex flex-wrap items-center gap-2">
                <b className="text-navy">{t(`pb.${b.key}`)}</b>
                <span className="rounded-full border border-navy/25 px-2 py-0.5 text-xs text-navy/70">{t("version", { n: b.version })} · {b.by === "SEED" ? t("bySeed") : b.by === "SYSTEM" ? t("bySystem") : t("byPerson", { who: b.by })} · {localIso(b.createdAt)!.slice(0, 10)}</span>
                {md && b.by === "SYSTEM" && b.changes?.length ? <form action={takeBack.bind(null, b.key)}><button className={`${btnGhost} !min-h-8 !px-3 !text-xs`}>{t("takeBack")}</button></form> : null}
              </div>
              <div className="mt-2 flex flex-wrap gap-1.5 text-xs">
                {b.steps.map((s, i) => (
                  <span key={s.key} className="whitespace-nowrap rounded-lg border border-navy/15 bg-white px-2 py-1">
                    <span className="text-navy/45">{i + 1}</span> <span className="font-semibold text-navy">{t(`step.${s.key}`)}</span> <span className="text-navy/60">{t(`holder.${s.holder}`)}</span> <span className="font-mono text-navy">{num(s.days)}{t("d")}</span>{s.n ? <span className="text-navy/50"> ·{s.n}</span> : s.held ? <span className="text-navy/50"> ·{t("held")}</span> : <span className="text-navy/50">*</span>}
                  </span>
                ))}
              </div>
              {b.changes?.length ? <ul className="mt-2 list-disc pl-5 text-xs text-navy/75">{b.changes.map((c) => <li key={c.step}>{changeLine(c)}</li>)}</ul> : null}
            </div>
          ))}
        </div>
      </Card>
      {events.length > 0 && (
        <Card title={t("recent")}>
          <ul className="space-y-1 text-sm">
            {events.map((e) => {
              const d = e.detail as { version?: number; changes?: Change[]; found?: { payee: string; day: number }[] } | null;
              return <li key={e.id}><span className="font-mono text-xs text-navy/55">{localIso(e.at)!.slice(5, 16).replace("T", " ")}</span> {e.kind === "LEARN" ? <>{t("learnLine", { pb: t(`pb.${e.playbook}`), v: d?.version ?? 0 })}{d?.changes?.length ? <span className="text-navy/70">：{d.changes.map(changeLine).join("；")}</span> : null}</> : <>{t("cashLine", { n: d?.found?.length ?? 0 })}{d?.found?.length ? <span className="text-navy/70">：{d.found.map((f) => `${f.payee}（${f.day}）`).join("、")}</span> : null}</>}</li>;
            })}
          </ul>
        </Card>
      )}
    </div>
  );
}
