/**
 * 硅基员工档案 (朱总 2026-12-16 第六节; 12-19 "你看硅基员工还有税号吗 … 把它们改掉吧"). A bot has no passport, salary, tax or
 * social-security number, bank account or emergency contact. Its file holds what has to be managed: whom it works
 * for, what it can do, how it comes in, what it did — and what changed. One page, five blocks. Only the MD changes it.
 */
import Link from "next/link";
import { getTranslations } from "next-intl/server";
import { prisma } from "@/lib/db";
import { can, hasRole, menuAllows } from "@/lib/caps";
import { NAV } from "@/lib/nav";
import { MD_ONLY, MONEY_ONLY } from "@/server/perm";
import { MANGO_CODE } from "@/lib/agent";
import { agentWork } from "@/server/agent-keys";
import { STAFF_ROLES } from "@/server/opd";
import { localIso } from "@/lib/dates";
import { AgentKeys } from "@/components/AgentKeys";
import { Flash } from "@/components/Flash";
import { Card, Field, Grid, PageHeader, Table, Tag, Value, btnGhost, btnPrimary, inputCls } from "@/components/ui";
import { saveSilicon, siliconState, changeKind } from "./actions";

type E = { id: string; code: string; formerCode: string | null; name: string; role: string; extraRoles: string[]; position: string | null; active: boolean; joinedAt: Date | null; locale: string; agentScope: string | null; agentPlatform: string | null; agentDataTo: string | null; agentPausedAt: Date | null; agentPauseNote: string | null; agentOffReason: string | null; manager: { code: string; name: string } | null };
const when = (d: Date | null | undefined) => (d ? localIso(d)!.replace("T", " ").slice(0, 16) : "—");

export async function SiliconFile({ e, me, ok, error }: { e: E; me: { code: string; role: string; extraRoles: string[] }; ok?: string; error?: string }) {
  const [t, c, r, n] = await Promise.all([getTranslations("ui"), getTranslations("common"), getTranslations("role"), getTranslations("nav")]);
  const isMd = hasRole(me, "MD"), mango = e.code === MANGO_CODE;
  const [owners, key, work] = await Promise.all([
    isMd ? prisma.employee.findMany({ where: { kind: "CARBON", active: true }, orderBy: { code: "asc" }, select: { code: true, name: true } }) : [],
    mango ? null : prisma.agentKey.findFirst({ where: { employeeId: e.id, revokedAt: null }, select: { prefix: true, createdAt: true, lastUsedAt: true, useCount: true } }),
    agentWork(e.id, e.code),
  ]);
  const state = mango ? "ON" : !e.active ? "OFF" : e.agentPausedAt ? "PAUSED" : "ON";
  const who = { role: e.role, extraRoles: e.extraRoles };
  const sees = NAV.flatMap((g) => g.items).filter((i) => !MD_ONLY.has(i.key) && menuAllows(who, i.key) && !(MONEY_ONLY[i.key] && !hasRole(who, ...MONEY_ONLY[i.key])));
  const hidden = [!can.cost(who) && t("sfNoCost"), !can.margin(who) && t("sfNoMargin"), !hasRole(who, "FINANCE") && t("sfNoCash"), t("sfNoSalary")].filter(Boolean);
  const stateForm = (to: "ON" | "PAUSED" | "OFF", label: string, need?: boolean, cls = btnGhost) => (
    <form action={siliconState.bind(null, e.code)} className="flex flex-wrap items-center gap-1"><input type="hidden" name="to" value={to} />
      {to !== "ON" ? <input name="note" required={need} placeholder={t(to === "OFF" ? "sfOffWhy" : "sfPauseWhy")} className={`${inputCls} w-44`} /> : null}<button className={`${cls} whitespace-nowrap`}>{label}</button></form>);
  const flash = ok === "saved" ? c("saved") : ok === "agentOn" ? t("sfNowOn") : ok === "agentPaused" ? t("sfNowPaused") : ok === "agentOff" ? t("sfNowOff") : ok === "kindChanged" ? t("kindChanged", { code: e.code }) : ok;
  return (
    <div className="space-y-4">
      <PageHeader back={{ href: "/people?kind=silicon", label: t("backToEmployees") }} title={<><span className="font-mono">{e.code}</span> <span className="font-normal">{e.name}</span></>}
        badge={<><Tag hot>{t("kindSilicon")}</Tag>{[e.role, ...e.extraRoles].map((x) => <Tag key={x}>{r(x)}</Tag>)}{mango ? <Tag>{t("empAgent")}</Tag> : state === "ON" ? <Tag>{t("siliconOn")}</Tag> : <Tag hot>{t(state === "PAUSED" ? "sfPaused" : "siliconOff")}</Tag>}</>}
        actions={isMd ? <button form="sf" className={btnPrimary}>{c("save")}</button> : undefined} />
      <Flash ok={flash} error={error} />
      <p className="text-sm text-navy/80">{[e.position, t("sfOwnerLine", { who: e.manager ? e.manager.name : "—" }), mango ? t("sfAccessInside") : t("sfAccessKey"), t("sfLastLine", { at: when(work.last[0]?.at) })].filter(Boolean).join(" · ")}</p>
      {!e.manager ? <p role="alert" className="rounded-lg border-[1.5px] border-alert bg-alert/10 px-3 py-2 text-sm font-semibold text-alert-ink">{t("sfNoOwner")}</p> : null}
      {state === "PAUSED" ? <p className="rounded-lg border border-[#E6A23C] bg-[#FFF4E5] px-3 py-2 text-sm text-[#7A4A00]">{t("sfPausedSay", { at: when(e.agentPausedAt) })}{e.agentPauseNote ? ` · ${e.agentPauseNote}` : ""}</p> : null}
      {state === "OFF" ? <p className="rounded-lg border border-alert bg-alert/10 px-3 py-2 text-sm text-alert-ink">{t("sfOffSay")}{e.agentOffReason ? ` · ${e.agentOffReason}` : ""}</p> : null}
      {e.formerCode ? <p className="text-xs text-slate">{t("empFormerCode", { code: e.formerCode })}</p> : null}

      <Card title={t("sfIdentity")}>
        {isMd ? (
          <form id="sf" action={saveSilicon.bind(null, e.code)} data-nodraft autoComplete="off">
            <Grid>
              <Field label={c("name")} required><input name="name" required defaultValue={e.name} className={inputCls} /></Field>
              <Field label={t("empPosition")}><input name="position" defaultValue={e.position ?? ""} placeholder={t("sfPositionPh")} className={inputCls} /></Field>
              <Field label={t("sfOwner")} required><select name="ownerCode" required defaultValue={e.manager?.code ?? ""} className={inputCls}><option value="" disabled>—</option>{owners.map((o) => <option key={o.code} value={o.code}>{o.code} · {o.name}</option>)}</select></Field>
              <Field label={c("role")} required><select name="role" defaultValue={e.role} className={inputCls}>{STAFF_ROLES.filter((x) => x !== "MD").map((x) => <option key={x} value={x}>{r(x)}</option>)}</select></Field>
              <div className="md:col-span-2"><Field label={t("extraRolesLabel")}><div className="flex flex-wrap gap-x-4 gap-y-1 text-sm">{STAFF_ROLES.filter((x) => x !== "MD").map((x) => <label key={x} className="flex items-center gap-1.5"><input type="checkbox" name="extraRoles" value={x} defaultChecked={e.extraRoles.includes(x)} />{r(x)}</label>)}</div></Field></div>
              <Field label={t("sfScope")}><input name="scope" defaultValue={e.agentScope ?? ""} placeholder={t("sfScopePh")} className={inputCls} /></Field>
              <Field label={t("sfJoined")}><input name="joinedAt" type="date" defaultValue={e.joinedAt ? localIso(e.joinedAt)!.slice(0, 10) : ""} className={inputCls} /></Field>
              <Field label={t("sfLanguage")}><select name="locale" defaultValue={e.locale} className={inputCls}><option value="zh">中文</option><option value="en">English</option><option value="th">ไทย</option></select></Field>
              <Field label={t("sfPlatform")}><input name="platform" defaultValue={e.agentPlatform ?? ""} placeholder={t("sfPlatformPh")} className={inputCls} /></Field>
              <div className="md:col-span-2"><Field label={t("sfDataTo")}><input name="dataTo" defaultValue={e.agentDataTo ?? ""} placeholder={t("sfDataToPh")} className={inputCls} /></Field></div>
            </Grid>
          </form>
        ) : (
          <Grid>
            <Field label={t("empPosition")}><Value>{e.position ?? "—"}</Value></Field>
            <Field label={t("sfOwner")}><Value>{e.manager ? `${e.manager.code} · ${e.manager.name}` : "—"}</Value></Field>
            <Field label={t("sfScope")}><Value>{e.agentScope ?? "—"}</Value></Field>
            <Field label={t("sfPlatform")}><Value>{e.agentPlatform ?? "—"}</Value></Field>
            <Field label={t("sfDataTo")}><Value>{e.agentDataTo ?? "—"}</Value></Field>
          </Grid>
        )}
      </Card>

      <Card title={<>{t("sfCan")} <Tag>{t("sfByRole")}</Tag></>}>
        <dl className="space-y-2 text-sm">
          <div><dt className="font-semibold text-navy">{t("sfSees")}</dt><dd className="text-navy/80">{sees.map((i) => n(i.key)).join("、") || "—"}</dd></div>
          <div><dt className="font-semibold text-navy">{t("sfHidden")}</dt><dd className="text-navy/80">{hidden.join("、")}</dd></div>
          <div><dt className="font-semibold text-navy">{t("sfNeedsPerson")}</dt><dd className="text-navy/80">{t("sfNeedsPersonList")}</dd></div>
          <div><dt className="font-semibold text-navy">{t("sfOutside")}</dt><dd className="text-navy/80">{t("sfOutsideNo")}</dd></div>
          {mango ? <div><dt className="font-semibold text-navy">{t("sfAuto")}</dt><dd className="text-navy/80">{t("sfAutoSay")} <Link href="/agent" className="text-blue underline">{t("sfAgentDesk")}</Link></dd></div> : null}
        </dl>
      </Card>

      <Card title={t("sfAccess")}>
        <p className="mb-2 text-sm text-navy/80">{mango ? t("sfAccessInsideSay") : t("sfAccessKeySay")} {t("siliconNoLogin")}</p>
        {mango ? null : isMd
          ? <AgentKeys api={`${process.env.PUBLIC_BASE_URL ?? ""}/api/agent/v1`} rows={[{ code: e.code, name: e.name, role: e.role, position: e.position, active: e.active, key: key ? { ...key, createdAt: key.createdAt.toISOString(), lastUsedAt: key.lastUsedAt?.toISOString() ?? null } : null }]} />
          : <p className="text-sm">{key ? `${key.prefix}… · ${when(key.createdAt)} · ${t("sfLastLine", { at: when(key.lastUsedAt) })}` : t("sfNoKey")}</p>}
        {isMd && !mango ? <div className="mt-3 flex flex-wrap items-center gap-3 border-t border-hair pt-3">
          {state === "ON" ? <>{stateForm("PAUSED", t("sfPause"))}{stateForm("OFF", t("sfOff"), true)}</> : state === "PAUSED" ? <>{stateForm("ON", t("sfResume"), false, btnPrimary)}{stateForm("OFF", t("sfOff"), true)}</> : stateForm("ON", t("sfBackOn"))}
          <span className="text-xs text-navy/60">{t("sfStateHelp")}</span>
        </div> : null}
      </Card>

      <Card title={<>{t("sfWork")} <Tag>{t("sfWorkAuto")}</Tag></>}>
        <p className="mb-2 text-sm">{t("sfWorkLine", { month: work.month, today: work.today, orders: work.orders, refused: work.refused })}{key ? ` · ${t("sfCalls", { n: key.useCount })}` : ""}</p>
        {work.last.length ? <Table head={[t("sfWhen"), t("sfWhat"), t("sfOn")]}>{work.last.map((a, i) => <tr key={i}><td className="whitespace-nowrap">{when(a.at)}</td><td className="font-mono text-xs">{a.action}</td><td className="font-mono text-xs">{a.target}</td></tr>)}</Table> : <p className="text-sm text-navy/60">{t("sfNoWork")}</p>}
      </Card>

      <Card title={t("sfChanges")}>
        {work.changes.length ? <Table head={[t("sfWhen"), t("sfWhat"), t("sfBy")]}>{work.changes.map((a, i) => <tr key={i}><td className="whitespace-nowrap">{when(a.at)}</td><td className="text-xs"><span className="font-mono">{a.action}</span>{a.detail ? <span className="block break-all text-navy/60">{JSON.stringify(a.detail).slice(0, 160)}</span> : null}</td><td>{a.actor.name}</td></tr>)}</Table> : <p className="text-sm text-navy/60">—</p>}
        {isMd && !mango ? <details className="mt-3 text-sm"><summary className="cursor-pointer text-navy/70">{t("kindChange")}</summary><form action={changeKind.bind(null, e.code)} className="mt-2 flex flex-wrap items-center gap-2"><input type="hidden" name="kind" value="CARBON" /><button className={btnGhost}>{t("sfToCarbon")}</button></form></details> : null}
      </Card>
    </div>
  );
}
