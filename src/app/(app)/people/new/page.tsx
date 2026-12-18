import { redirect } from "next/navigation";
import { can, hasRole } from "@/lib/caps";
import Link from "next/link";
import { getTranslations } from "next-intl/server";
import { prisma } from "@/lib/db";
import { currentEmployee } from "@/server/auth";
import { STAFF_ROLES, addQuickCredentials, createEmployee, setCareers } from "@/server/opd";
import { guarded } from "@/lib/action-result";
import { entityLabel } from "@/lib/entity";
import { Flash } from "@/components/Flash";
import { FormMemory } from "@/components/FormMemory";
import { UploadRecognize } from "@/components/UploadRecognize";
import { EmployeeFormFields, readEmployeeForm } from "@/components/EmployeeFormFields";
import { Card, Field, Grid, PageHeader, btnGhost, btnPrimary, inputCls } from "@/components/ui";

export const dynamic = "force-dynamic";
const plain = (v: string | null | undefined) => v ?? "";

/** New ETH: the upload box reads a CV / passport / work permit into the form; one save creates the file. */
export default async function NewEmployee({ searchParams }: { searchParams: Promise<{ error?: string; kind?: string }> }) {
  const { error, kind: k } = await searchParams;
  const silicon = k === "silicon";
  const me = await currentEmployee();
  if (!can.staff(me)) redirect("/no-access?roles=MD%20/%20HR");
  const [t, c, r] = await Promise.all([getTranslations("ui"), getTranslations("common"), getTranslations("role")]);
  const [entities, managers] = await Promise.all([prisma.legalEntity.findMany({ orderBy: { createdAt: "asc" } }), prisma.employee.findMany({ where: { active: true, kind: "CARBON" }, orderBy: { code: "asc" }, select: { code: true, name: true } })]);
  async function save(f: FormData) {
    "use server";
    await guarded(async () => {
      const me = await currentEmployee();
      const { profile, careers, quick, attachments } = readEmployeeForm(f);
      const e = await createEmployee({ ...profile, actorCode: me.code, entityCode: String(f.get("entityCode")), name: profile.name ?? "", role: f.get("role") as "ENGINEER", ...(hasRole(me, "MD") ? { extraRoles: f.getAll("extraRoles").map(String) as "ENGINEER"[], approver: f.get("approver") === "on" } : {}), email: String(f.get("email") ?? "").trim() || undefined, kind: f.get("kind") === "SILICON" ? "SILICON" : "CARBON", locale: f.get("locale") as "th", attachments });
      if (careers.length) await setCareers(me.code, e.code, careers);
      await addQuickCredentials(me.code, e.code, quick);
      return { ok: e.code, to: `/people/${e.code}` };
    }, "/people/new");
  }
  // 新建硅基员工 (朱总 2026-12-16 第六节): four things — name, role, owner, how it comes in (a work key, made on its file) — and its scope
  async function saveBot(f: FormData) {
    "use server";
    await guarded(async () => {
      const me = await currentEmployee();
      if (!hasRole(me, "MD")) throw new Error("MD_ONLY");
      const s = (k: string) => String(f.get(k) ?? "").trim();
      if (!s("ownerCode")) throw new Error("AGENT_OWNER_REQUIRED");
      const e = await createEmployee({ actorCode: me.code, entityCode: s("entityCode"), name: s("name"), role: s("role") as "SALES", kind: "SILICON", position: s("position") || undefined, joinedAt: new Date() } as never);
      const { updateSiliconFile } = await import("@/server/opd");
      await updateSiliconFile({ actorCode: me.code, code: e.code, name: s("name"), position: s("position"), role: s("role") as "SALES", extraRoles: [], ownerCode: s("ownerCode"), scope: s("scope"), platform: s("platform"), dataTo: s("dataTo") });
      return { ok: e.code, to: `/people/${e.code}` };
    }, "/people/new?kind=silicon");
  }
  if (silicon) return (
    <div className="space-y-4">
      <PageHeader back={{ href: "/people?kind=silicon", label: t("backToEmployees") }} title={t("newSilicon")} actions={<><Link href="/people?kind=silicon" className={btnGhost}>{c("cancel")}</Link><button form="f" className={btnPrimary}>{c("save")}</button></>} />
      <Flash error={error} />
      <form id="f" action={saveBot} data-nodraft autoComplete="off">
        <Card title={t("sfIdentity")} accent>
          <input type="hidden" name="entityCode" value={entities[0]?.code ?? ""} />
          <Grid>
            <Field label={c("name")} required><input name="name" required className={inputCls} /></Field>
            <Field label={c("role")} required><select name="role" defaultValue="SALES" className={inputCls}>{(["SALES", "ENGINEER", "PURCHASING", "FINANCE", "HR"] as const).map((x) => <option key={x} value={x}>{r(x)}</option>)}</select></Field>
            <Field label={t("sfOwner")} required><select name="ownerCode" required defaultValue="" className={inputCls}><option value="" disabled>—</option>{managers.map((m) => <option key={m.code} value={m.code}>{m.code} · {m.name}</option>)}</select></Field>
            <Field label={t("empPosition")}><input name="position" placeholder={t("sfPositionPh")} className={inputCls} /></Field>
            <Field label={t("sfScope")}><input name="scope" placeholder={t("sfScopePh")} className={inputCls} /></Field>
            <Field label={t("sfPlatform")}><input name="platform" placeholder={t("sfPlatformPh")} className={inputCls} /></Field>
            <div className="md:col-span-2"><Field label={t("sfDataTo")}><input name="dataTo" placeholder={t("sfDataToPh")} className={inputCls} /></Field></div>
          </Grid>
          <p className="mt-2 text-xs text-navy/70">{t("sfNewHelp")}</p>
        </Card>
      </form>
    </div>
  );
  return (
    <div className="space-y-4">
      <PageHeader back={{ href: "/people", label: t("backToEmployees") }} title={t("newEmployee")}
        actions={<><Link href="/people" className={btnGhost}>{c("cancel")}</Link><button form="f" className={btnPrimary}>{c("save")}</button></>} />
      <Flash error={error} />
      <FormMemory formId="f" />
      {silicon ? <p className="text-xs text-slate">{t("kindSiliconHint")}</p> : null}
      <UploadRecognize kind="employee" formId="f" title={t("upEmployeeTitle")} hint={t("upEmployeeHint")} lineFields={{ fromYm: "cf", toYm: "ct", company: "cc", title: "cj", summary: "cs" }} />
      <form id="f" action={save} className="space-y-4">
        <Card title={t("empAccount")} accent>
          <Grid>
            {/* 碳基 ECTH / 硅基 ESTH (朱总 2026-12-12): decides the number the file gets */}
            <Field label={t("empKind")}><div className="flex flex-wrap gap-2"><input type="hidden" name="kind" value={silicon ? "SILICON" : "CARBON"} />{([["CARBON", "/people/new"], ["SILICON", "/people/new?kind=silicon"]] as const).map(([x, href]) => <Link key={x} href={href} aria-current={(x === "SILICON") === silicon ? "page" : undefined} className={`inline-flex min-h-10 items-center gap-2 whitespace-nowrap rounded-lg border px-3 text-sm font-semibold ${(x === "SILICON") === silicon ? "border-navy bg-navy text-white" : "border-navy/30 bg-white text-navy"}`}>{t(x === "CARBON" ? "kindCarbon" : "kindSilicon")} <span className="font-mono text-xs opacity-80">{x === "CARBON" ? "ECTH" : "ESTH"}</span></Link>)}</div></Field>
            <Field label={t("legalEntity")} required><select name="entityCode" className={inputCls} defaultValue={entities.find((e) => e.id === me.entityId)?.code ?? entities[0]?.code}>{entities.map((e) => <option key={e.id} value={e.code}>{entityLabel(e, t)}</option>)}</select></Field>
            <Field label={c("role")} required><select name="role" className={inputCls} defaultValue="ENGINEER">{STAFF_ROLES.filter((x) => x !== "MD" || hasRole(me, "MD")).map((x) => <option key={x} value={x}>{r(x)}</option>)}</select></Field>
            {hasRole(me, "MD") && <Field label={t("extraRolesLabel")}><div className="flex flex-wrap gap-x-4 gap-y-1 text-sm">{STAFF_ROLES.filter((x) => x !== "MD").map((x) => <label key={x} className="flex items-center gap-1.5"><input type="checkbox" name="extraRoles" value={x} />{r(x)}</label>)}<label className="flex items-center gap-1.5 font-semibold"><input type="checkbox" name="approver" />{t("approverTag")}</label></div></Field>}
            <Field label={t("uiLanguage")}><select name="locale" className={inputCls} defaultValue="th"><option value="th">ไทย</option><option value="zh">中文</option><option value="en">English</option></select></Field>
            {/* an AI has no mailbox of its own unless it is given one: only a person's file needs the sign-in address */}
            <Field label={t("emailLogin")} required={!silicon}><input name="email" type="email" required={!silicon} className={inputCls} /></Field>
            <div className="self-end text-xs text-navy/70 md:col-span-2">{t("noInitialPassword")}</div>
          </Grid>
        </Card>
        <EmployeeFormFields managers={managers} show={plain} contactsOpen />
      </form>
    </div>
  );
}
