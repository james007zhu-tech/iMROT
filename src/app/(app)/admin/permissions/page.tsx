import { notFound } from "next/navigation";
import type { EmployeeRole } from "@prisma/client";
import { getTranslations } from "next-intl/server";
import { prisma } from "@/lib/db";
import { currentEmployee } from "@/server/auth";
import { guarded } from "@/lib/action-result";
import { ROLES, setRole } from "@/server/perm";
import { Flash } from "@/components/Flash";
import { Card, PageHeader, btnGhost, inputCls } from "@/components/ui";
import { ROLE_PROCESS, hasRole } from "@/lib/caps";
import { closeAll, openAll, openState, trodden } from "@/server/open-period";
import { TableAlign } from "@/components/TableAlign";

export const dynamic = "force-dynamic";
const BACK = "/admin/permissions";

/**
 * 权限管理 (MD only). 朱总 2026-12-15 13:22: "权限不清楚。例如销售负责 L2C，这就意味着我们要让其有所有 L2C 的权限。这个逻辑要
 * 清楚的。另外页面上做减法。" — one role = one process, and the role may do all of it; the page says which process each role
 * owns and what still needs a second person, then lists who owns what. The per-role menu table (190 boxes) is gone: a
 * role's menu is its process (src/lib/caps.ts ROLE_MENU), nothing to tick.
 */
export default async function Permissions({ searchParams }: { searchParams: Promise<{ ok?: string; error?: string }> }) {
  const { ok, error } = await searchParams;
  const [t, n, r, me] = await Promise.all([getTranslations("ops"), getTranslations("nav"), getTranslations("role"), currentEmployee()]);
  if (!hasRole(me, "MD")) notFound();
  const now = new Date();
  // 月底前全开 (朱总 2026-12-19): the boxes show a person's own extra roles; the business roles on top until the day are said in the card above
  const staff = (await prisma.employee.findMany({ where: { active: true }, orderBy: { code: "asc" }, select: { code: true, name: true, role: true, extraRoles: true, approver: true, position: true, openUntil: true, openBefore: true } })).map((x) => ({ ...x, extraRoles: x.openUntil && x.openUntil > now ? x.openBefore : x.extraRoles, opened: !!x.openUntil && x.openUntil > now }));
  const [open, paths] = await Promise.all([openState(), trodden(14)]);
  async function setOpen(f: FormData) {
    "use server";
    await guarded(async () => {
      const actor = await currentEmployee();
      if (f.get("on") === "1") { const d = String(f.get("until") ?? ""); if (!/^\d{4}-\d{2}-\d{2}$/.test(d)) throw new Error("INVALID_INPUT:until"); await openAll(actor.code, new Date(`${d}T23:59:59+07:00`)); return "openOn"; }
      await closeAll(actor.code); return "openOff";
    }, BACK);
  }
  // 一个角色 = 一条流程 (朱总 2026-12-15): what a person owns is the processes of their roles, in this order
  const owns = (x: { role: string; extraRoles: string[] }) => { const rs = [x.role, ...x.extraRoles]; return rs.includes("MD") ? [t("proc_MD")] : ROLE_PROCESS.filter((r) => rs.includes(r)).map((r) => t(`proc_${r}`)); };
  async function saveRole(code: string, f: FormData) {
    "use server";
    await guarded(async () => { const actor = await currentEmployee(); await setRole(actor.code, code, String(f.get("role")) as EmployeeRole, f.getAll("extra").map(String) as EmployeeRole[], f.get("approver") === "on"); return code; }, BACK);
  }
  return (
    <div className="space-y-4">
      <PageHeader title={n("permissions")} />
      <Flash ok={ok === "openOn" ? t("openOnOk") : ok === "openOff" ? t("openOffOk") : ok} error={error} />
      <Card title={t("openTitle")} accent>
        {open.people ? <p className="text-sm font-semibold text-navy">{t("openOnSay", { n: open.people, until: open.until!.toLocaleDateString("en-CA", { timeZone: "Asia/Bangkok" }) })}</p> : <p className="text-sm text-navy/80">{t("openOffSay")}</p>}
        <p className="mt-1 text-sm text-navy/80">{t("openKeeps")}</p>
        <form action={setOpen} data-nodraft className="mt-2 flex flex-wrap items-center gap-2">
          {open.people ? <button className={btnGhost}>{t("openEnd")}</button> : <><input type="hidden" name="on" value="1" /><input type="date" name="until" defaultValue="2026-12-31" className={`${inputCls} w-44`} /><button className={btnGhost}>{t("openStart")}</button></>}
        </form>
      </Card>
      <Card title={t("pathsTitle")}>
        <p className="mb-2 text-sm text-navy/80">{t("pathsSay")}</p>
        {paths.length ? <div className="grid gap-3 md:grid-cols-2">{ROLES.filter((x) => paths.some((p) => p.role === x)).map((x) => <div key={x}>
          <div className="mb-1 text-sm font-semibold text-navy">{r(x)}</div>
          <ol className="space-y-0.5 text-[13px]">{paths.filter((p) => p.role === x).slice(0, 12).map((p) => <li key={p.path} className="flex justify-between gap-2 border-b border-hair py-0.5"><span className="min-w-0 break-all font-mono text-xs">{p.path}</span><span className="whitespace-nowrap tabular-nums text-navy/80">{t("pathsCount", { opens: p.opens, people: p.people })}</span></li>)}</ol>
        </div>)}</div> : <p className="text-sm text-navy/60">{t("pathsNone")}</p>}
      </Card>
      <Card title={t("permProcTitle")}>
        <p className="mb-2 text-sm text-navy/80">{t("permProcSay")}</p>
        <div className="overflow-x-auto"><table className="w-full min-w-[720px] text-sm">
          <TableAlign />
          <thead><tr className="text-left text-xs text-navy/60"><th className="py-1 pr-3 font-semibold">{t("permProcRole")}</th><th className="py-1 pr-3 font-semibold">{t("permProcName")}</th><th className="py-1 pr-3 font-semibold">{t("permProcHas")}</th><th className="py-1 font-semibold">{t("permProcAsk")}</th></tr></thead>
          <tbody>{ROLE_PROCESS.map((x) => <tr key={x} className="border-t border-hair align-top">
            <td className="whitespace-nowrap py-2 pr-3 font-semibold text-navy">{r(x)}</td>
            <td className="whitespace-nowrap py-2 pr-3 font-semibold text-navy">{t(`proc_${x}`)}</td>
            <td className="py-2 pr-3">{t(`procHas_${x}`)}</td>
            <td className="py-2 text-navy/75">{t(`procAsk_${x}`)}</td>
          </tr>)}</tbody>
        </table></div>
        <p className="mt-2 text-xs text-navy/60">{t("permEveryone")}</p>
      </Card>
      <Card title={t("permPeopleTitle")}>
        <p className="mb-2 text-xs text-navy/70">{t("permPeopleSay")}</p>
        <ul className="grid gap-2 md:grid-cols-2">
          {staff.map((s) => <li key={s.code}><form id={`role-${s.code}`} data-nodraft action={saveRole.bind(null, s.code)} className="flex flex-wrap items-center gap-2 rounded-lg border bg-white px-3 py-2 text-sm">
            <span className="min-w-0 flex-1"><span className="font-semibold text-navy">{s.name}</span> <span className="font-mono text-xs text-navy/60">{s.code}</span>{s.position ? <span className="block text-xs text-navy/60">{s.position}</span> : null}</span>
            <select name="role" defaultValue={ROLES.includes(s.role) ? s.role : "ENGINEER"} aria-label={`${t("permRole")} ${s.name}`} className={`${inputCls} w-48`}>{ROLES.map((x) => <option key={x} value={x}>{r(x)}</option>)}</select>
            <span className="flex w-full flex-wrap items-center gap-x-3 gap-y-1 text-xs text-navy/80"><span>{t("extraRolesLabel")}:</span>{ROLES.filter((x) => x !== "MD").map((x) => <label key={x} className="flex items-center gap-1"><input type="checkbox" name="extra" value={x} defaultChecked={s.extraRoles.includes(x)} />{r(x).split(" ")[0]}</label>)}
              <label className="flex items-center gap-1 font-semibold"><input type="checkbox" name="approver" defaultChecked={s.approver} />{t("approverTag")}</label></span>
            <button className={btnGhost}>{t("save")}</button>
            <span data-owns className="w-full text-xs text-navy/70">{t("permOwns", { list: owns(s).join(" · ") || "—" })}</span>{s.opened && s.role !== "MD" ? <span className="w-full text-xs font-semibold text-blue">{t("openTag")}</span> : null}
          </form></li>)}
        </ul>
      </Card>
    </div>
  );
}
