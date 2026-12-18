import { can } from "@/lib/caps";
import { localIso } from "@/lib/dates";
import Link from "next/link";
import { redirect } from "next/navigation";
import { getTranslations } from "next-intl/server";
import { MANGO_CODE } from "@/lib/agent";
import { prisma } from "@/lib/db";
import { currentEmployee } from "@/server/auth";
import { credentialAlerts, probationDue } from "@/server/opd";
import { maskLogin, maskPhone } from "@/lib/mask";
import { Flash } from "@/components/Flash";
import { PageHeader, Table, Tag } from "@/components/ui";

export const dynamic = "force-dynamic";
const day = (v: Date | null | undefined) => (v ? localIso(v)!.slice(0, 10) : "—");

/** OPD · employees — the MD sees the list; everyone else lands on their own file (decision 2026-11-08). */
import { sortOf } from "@/lib/sort";
import type { Prisma } from "@prisma/client";
import { NavTitle } from "@/components/NavTitle";
export default async function People({ searchParams }: { searchParams: Promise<{ ok?: string; error?: string; all?: string; sort?: string; kind?: string }> }) {
  const { ok, error, all, sort, kind: k } = await searchParams;
  // 碳基员工 ECTH / 硅基员工 ESTH (朱总 2026-12-12): two lists under one menu entry
  const kind = k === "silicon" ? "SILICON" as const : "CARBON" as const;
  const qs = (x: { kind?: string; all?: boolean }) => { const q = new URLSearchParams(); if ((x.kind ?? kind) === "SILICON") q.set("kind", "silicon"); if (x.all ?? !!all) q.set("all", "1"); const s = q.toString(); return s ? `/people?${s}` : "/people"; };
  const so = sortOf<Prisma.EmployeeOrderByWithRelationInput>(sort, { code: (d) => ({ code: d }), name: (d) => ({ name: d }), role: (d) => ({ role: d }), joined: (d) => ({ joinedAt: { sort: d, nulls: "last" } }) }, "code", { all, kind: kind === "SILICON" ? "silicon" : undefined });
  const me = await currentEmployee();
  if (!can.staff(me)) redirect(`/people/${me.code}`);
  const [t, c, r] = await Promise.all([getTranslations("ui"), getTranslations("common"), getTranslations("role")]);
  const employees = await prisma.employee.findMany({
    where: { kind, ...(all ? {} : { OR: [{ active: true }, { code: MANGO_CODE }] }) }, orderBy: so.orderBy, // 芒果 never signs in (active: false) but is at work
    include: { entity: true, manager: { select: { name: true } }, credentials: { where: { expiresAt: { not: null } } }, reviews: { orderBy: { reviewedAt: "desc" }, take: 1 } },
  });
  // 硅基列表 (朱总 2026-12-19): key, today's work and the last action — what one manages about a bot
  const bots = new Map<string, { key: string | null; today: number; last: Date | null }>();
  if (kind === "SILICON") {
    const dayStart = new Date(Date.now() + 7 * 3600_000); dayStart.setUTCHours(0, 0, 0, 0); const from = new Date(dayStart.getTime() - 7 * 3600_000);
    for (const e of employees) {
      const [k, today, last] = await Promise.all([prisma.agentKey.findFirst({ where: { employeeId: e.id, revokedAt: null }, select: { prefix: true } }), prisma.auditLog.count({ where: { actorId: e.id, at: { gte: from }, action: { not: "AGENT_NEEDS_PERSON" } } }), prisma.auditLog.findFirst({ where: { actorId: e.id }, orderBy: { at: "desc" }, select: { at: true } })]);
      bots.set(e.id, { key: k?.prefix ?? null, today, last: last?.at ?? null });
    }
  }
  const counts = Object.fromEntries((await prisma.employee.groupBy({ by: ["kind"], where: { OR: [{ active: true }, { code: MANGO_CODE }] }, _count: true })).map((g) => [g.kind, g._count])) as Record<string, number>; // the same people as the list: 芒果 counts
  const now = new Date();
  const status = (e: (typeof employees)[number]) => e.code === MANGO_CODE ? <Tag>{t("empAgent")}</Tag> : e.leftAt || !e.active ? <Tag hot>{t("empLeft")}</Tag> : e.probationEndsAt && !e.confirmedAt && e.probationEndsAt > now ? <Tag>{t("empProbation")}</Tag> : <Tag>{t("empActive")}</Tag>;
  return (
    <div className="space-y-4">
      <PageHeader title={<NavTitle k="talent" />} badge={<><Tag>{employees.filter((e) => e.active || e.code === MANGO_CODE).length}</Tag><Tag>{t("mdOnly")}</Tag></>} newHref={kind === "SILICON" ? "/people/new?kind=silicon" : "/people/new"} newLabel={t(kind === "SILICON" ? "newSilicon" : "newEmployee")}
        actions={<><Link href="/people/overtime" className="text-sm text-blue hover:underline">{t("overtime")}</Link><Link href={qs({ all: !all })} className="text-sm text-blue hover:underline">{all ? t("empShowActive") : t("empShowAll")}</Link></>} />
      <Flash ok={ok} error={error} />
      <div className="flex flex-wrap gap-2" data-kind-tabs>
        {(["CARBON", "SILICON"] as const).map((x) => <Link key={x} href={qs({ kind: x })} aria-current={x === kind ? "page" : undefined} className={`inline-flex min-h-10 items-center gap-2 whitespace-nowrap rounded-lg border px-4 text-sm font-semibold ${x === kind ? "border-navy bg-navy text-white" : "border-navy/30 bg-white text-navy hover:bg-tint"}`}>{t(x === "CARBON" ? "kindCarbon" : "kindSilicon")} <span className="font-mono text-xs opacity-80">{x === "CARBON" ? "ECTH" : "ESTH"}</span> <span className="text-xs opacity-80">{counts[x] ?? 0}</span></Link>)}
      </div>
      {kind === "SILICON" ? <p className="text-xs text-slate">{t("kindSiliconHint")}</p> : null}
      {kind === "SILICON" ? <div className="rounded-xl border bg-white p-2">
        <Table head={[so.th("code", c("code")), so.th("name", c("name")), `${c("role")} · ${t("sfScope")}`, t("sfOwner"), t("sfAccess"), t("sfKeyCol"), t("sfTodayCol"), t("sfLastCol"), c("status")]}>
          {employees.map((e) => { const x = bots.get(e.id); const mango = e.code === MANGO_CODE; return (
            <tr key={e.id}>
              <td><Link href={`/people/${e.code}`} className="font-mono text-blue hover:underline">{e.code}</Link></td>
              <td>{e.name}</td>
              <td>{[e.role, ...e.extraRoles].map((y) => r(y)).join(" + ")}{e.agentScope || e.position ? <span className="block text-xs text-navy/70">{e.agentScope ?? e.position}</span> : null}</td>
              <td>{e.manager ? e.manager.name : <Tag hot>{t("sfOwnerMissing")}</Tag>}</td>
              <td className="text-xs">{mango ? t("sfAccessInside") : t("sfAccessKey")}</td>
              <td className="text-xs">{mango ? "—" : x?.key ? <span className="font-mono">{x.key}…</span> : <Tag hot>{t("sfNoKey")}</Tag>}</td>
              <td className="tabular-nums">{x?.today ?? 0}</td>
              <td className="whitespace-nowrap text-xs">{x?.last ? localIso(x.last)!.replace("T", " ").slice(5, 16) : "—"}</td>
              <td>{mango ? <Tag>{t("empAgent")}</Tag> : !e.active ? <Tag hot>{t("siliconOff")}</Tag> : e.agentPausedAt ? <Tag hot>{t("sfPaused")}</Tag> : <Tag>{t("siliconOn")}</Tag>}</td>
            </tr>); })}
        </Table>
      </div> : <div className="rounded-xl border bg-white p-2">
        <Table head={[so.th("code", c("code")), so.th("name", c("name")), so.th("role", c("role")), t("legalEntity"), so.th("joined", t("joinedAt")), t("empContactsShort"), t("empCredentialExpiry"), t("empLatestReview"), c("status")]}>
          {employees.map((e) => {
            const alerts = credentialAlerts(e.credentials, now);
            const due = probationDue(e, e.reviews, now);
            const rv = e.reviews[0];
            return (
              <tr key={e.id}>
                <td><Link href={`/people/${e.code}`} className="font-mono text-blue hover:underline">{e.code}</Link></td>
                <td>{e.name}{e.nameLocal ? <span className="block text-xs text-navy/70">{e.nameLocal}</span> : null}</td>
                <td>{r(e.role)}{e.position ? <span className="block text-xs text-navy/70">{e.position}</span> : null}</td>
                <td>{e.entity.code}</td>
                <td>{day(e.joinedAt)}</td>
                <td className="text-xs">
                  {e.phone && <span className="block">{maskPhone(e.phone)}</span>}
                  {e.lineId && <span className="block">LINE {maskLogin(e.lineId)}</span>}
                  {e.wechatId && <span className="block">WeChat {maskLogin(e.wechatId)}</span>}
                </td>
                <td className="text-xs">
                  {alerts.length ? alerts.slice(0, 2).map((a) => <span key={a.id} className="block"><Tag hot>{t(`cred_${a.kind}`)} {a.days! < 0 ? t("empExpired") : t("empExpiresInDays", { n: a.days! })}</Tag></span>) : e.credentials.length ? <span className="text-navy/60">{t("empCredentialsOk")}</span> : "—"}
                </td>
                <td className="text-xs">
                  {due && <span className="block"><Tag hot>{t("empProbationReviewDue")} {day(e.probationEndsAt)}</Tag></span>}
                  {rv ? <span className="block">{rv.period}{rv.score ? ` · ${Number(rv.score)}` : ""}{rv.grade ? ` · ${rv.grade}` : ""}</span> : !due ? "—" : null}
                </td>
                <td>{status(e)}</td>
              </tr>
            );
          })}
        </Table>
      </div>}
      <p className="text-xs text-navy/60">{t("empListNote")}</p>
    </div>
  );
}
