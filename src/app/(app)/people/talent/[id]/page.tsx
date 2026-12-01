import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { getTranslations } from "next-intl/server";
import { currentEmployee } from "@/server/auth";
import { prisma } from "@/lib/db";
import { can } from "@/lib/caps";
import { localIso } from "@/lib/dates";
import { nextStages } from "@/lib/talent";
import { candidateFile } from "@/server/talent";
import { Flash } from "@/components/Flash";
import { UploadRecognize } from "@/components/UploadRecognize";
import { CandidateFormFields } from "@/components/CandidateFormFields";
import { Card, Field, Grid, PageHeader, Tag, btnGhost, btnPrimary, inputCls } from "@/components/ui";
import { contact, move, plan, result, saveFile } from "./actions";

export const dynamic = "force-dynamic";

/**
 * 人才池: one candidate's file. Top: where the file stands and where it may go (closing asks the reason, the pool asks
 * the date of the next contact). Then the interviews, the contacts and notes (the whole timeline), the file itself.
 */
export default async function CandidatePage({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<{ ok?: string; error?: string }> }) {
  const [{ id }, sp] = await Promise.all([params, searchParams]);
  const me = await currentEmployee();
  if (!can.staff(me)) redirect("/no-access?roles=MD%20/%20HR");
  const c = await candidateFile(me, id);
  if (!c) notFound();
  const [t, u] = await Promise.all([getTranslations("talent"), getTranslations("common")]);
  const hr = await prisma.employee.findMany({ where: { active: true, OR: [{ role: { in: ["MD", "HR"] } }, { extraRoles: { hasSome: ["HR"] } }] }, orderBy: { code: "asc" }, select: { code: true, name: true, nameLocal: true } });
  const staff = c.stage === "OFFER" ? await prisma.employee.findMany({ where: { active: true }, orderBy: { code: "desc" }, take: 60, select: { code: true, name: true } }) : [];
  const who = (pid: string) => { const p = c.people.get(pid); return p ? p.nameLocal || p.name : ""; };
  const when = (d: Date) => localIso(d)!.slice(0, 16).replace("T", " ");
  const day = (d: Date | null) => (d ? localIso(d)!.slice(0, 10) : "");
  const moves = nextStages(c.stage);
  const interviews = c.events.filter((e) => e.kind === "INTERVIEW");
  const files = c.attachments as { name: string; url: string; kind?: string }[];
  const closed = ["HIRED", "REJECTED", "WITHDREW"].includes(c.stage);
  const small = `${btnGhost} !min-h-9 !px-3 !text-sm`;
  return (
    <div className="space-y-4">
      <PageHeader back={{ href: "/people/talent", label: t("back") }} title={<>{c.name}{c.nameLocal ? <span className="ml-2 text-base font-normal text-navy/60">{c.nameLocal}</span> : null}</>}
        badge={<><Tag hot={c.due != null && c.due <= 0}>{t(`stage.${c.stage}`)}</Tag><Tag>{c.position}</Tag></>} />
      <Flash ok={sp.ok} error={sp.error} />

      <Card title={t("nextTitle")} accent>
        {c.stage === "POOL" && <p className="mb-3 text-sm"><b>{t("nextContact")}：{day(c.nextContactAt) || "—"}</b>{c.due != null && c.due <= 0 ? <span className="ml-2 font-semibold text-alert-ink">{c.due === 0 ? t("dueToday") : t("dueLate", { n: -c.due })}</span> : null}{c.readyWhen ? <span className="ml-3 text-navy/75">{t("readyWhen")}：{c.readyWhen}</span> : null}</p>}
        {closed && <p className="mb-3 text-sm text-navy/80">{c.stage === "HIRED" ? (c.employee ? <>{t("hiredAs")} <Link href={`/people/${c.employee.code}`} className="font-mono text-blue hover:underline">{c.employee.code}</Link></> : t("hiredNoFile")) : <>{t("closedWhy")}：{c.closedReason}</>}</p>}
        <div className="flex flex-wrap items-end gap-3">
          {moves.filter((m) => ["NEW", "SCREENED", "INTERVIEW", "OFFER"].includes(m)).map((m) => (
            <form key={m} action={move.bind(null, c.id, m)}><button className={m === moves[0] ? btnPrimary : small}>{t(`to.${m}`)}</button></form>
          ))}
          {moves.includes("HIRED") && (
            <form action={move.bind(null, c.id, "HIRED")} className="flex flex-wrap items-end gap-2">
              <label className="text-sm"><span className="block text-xs text-navy/65">{t("hireFile")}</span><select name="employeeCode" className={`${inputCls} !w-56`}><option value="">{t("hireLater")}</option>{staff.map((e) => <option key={e.code} value={e.code}>{e.code} {e.name}</option>)}</select></label>
              <button className={btnPrimary}>{t("to.HIRED")}</button>
              <Link href="/people/new" className="text-sm text-blue hover:underline">{t("newEth")} →</Link>
            </form>
          )}
        </div>
        {(moves.includes("POOL") || moves.includes("REJECTED")) && (
          <div className="mt-4 grid gap-3 border-t border-hair pt-3 md:grid-cols-2">
            {moves.includes("POOL") && (
              <form action={move.bind(null, c.id, "POOL")} className="space-y-2 rounded-lg bg-[#F4F7FB] p-3">
                <div className="text-sm font-semibold">{t("poolTitle")}</div>
                <label className="block text-sm"><span className="text-xs text-navy/65">{t("nextContact")} *</span><input type="date" name="nextContactAt" required className={inputCls} /></label>
                <label className="block text-sm"><span className="text-xs text-navy/65">{t("readyWhen")}</span><input name="readyWhen" defaultValue={c.readyWhen ?? ""} placeholder={t("readyWhenHint")} className={inputCls} /></label>
                <button className={small}>{t("to.POOL")}</button>
              </form>
            )}
            {moves.includes("REJECTED") && (
              <form className="space-y-2 rounded-lg bg-[#F4F7FB] p-3">
                <div className="text-sm font-semibold">{t("closeTitle")}</div>
                <label className="block text-sm"><span className="text-xs text-navy/65">{t("closedWhy")} *</span><input name="reason" required className={inputCls} /></label>
                <div className="flex flex-wrap gap-2"><button formAction={move.bind(null, c.id, "REJECTED")} className={small}>{t("to.REJECTED")}</button><button formAction={move.bind(null, c.id, "WITHDREW")} className={small}>{t("to.WITHDREW")}</button></div>
              </form>
            )}
          </div>
        )}
      </Card>

      <div id="interviews" />
      <Card title={t("interviews")}>
        {interviews.length > 0 && (
          <ul className="mb-3 divide-y divide-hair text-sm">
            {interviews.map((e) => (
              <li key={e.id} className="flex flex-wrap items-start gap-x-4 gap-y-1 py-2">
                <span className="whitespace-nowrap font-mono">{when(e.at)}</span>
                <span className="whitespace-nowrap">{e.who ?? ""}</span>
                <span className={`whitespace-nowrap font-semibold ${e.result === "PASS" ? "text-[#1F8A4C]" : e.result === "FAIL" ? "text-alert-ink" : "text-navy/70"}`}>{t(`result.${e.result ?? "PENDING"}`)}</span>
                {e.note && <span className="min-w-0 flex-1 whitespace-pre-line text-navy/80">{e.note}</span>}
                {e.result === "PENDING" && !closed && (
                  <form action={result.bind(null, c.id, e.id)} className="flex w-full flex-wrap items-center gap-2">
                    <select name="result" required defaultValue="" className={`${inputCls} !w-36`}><option value="" disabled>{t("resultPick")}</option>{["PASS", "HOLD", "FAIL"].map((r) => <option key={r} value={r}>{t(`result.${r}`)}</option>)}</select>
                    <input name="note" placeholder={t("resultNote")} className={`${inputCls} min-w-48 flex-1`} />
                    <button className={small}>{u("save")}</button>
                  </form>
                )}
              </li>
            ))}
          </ul>
        )}
        {!closed && (
          <form action={plan.bind(null, c.id)} className="flex flex-wrap items-end gap-2">
            <label className="text-sm"><span className="block text-xs text-navy/65">{t("interviewAt")} *</span><input type="datetime-local" name="at" required className={`${inputCls} !w-56`} /></label>
            <label className="text-sm"><span className="block text-xs text-navy/65">{t("interviewer")}</span><input name="who" className={`${inputCls} !w-56`} /></label>
            <label className="min-w-48 flex-1 text-sm"><span className="block text-xs text-navy/65">{t("note")}</span><input name="note" className={inputCls} /></label>
            <button className={small}>{t("planInterview")}</button>
          </form>
        )}
      </Card>

      <div id="log" />
      <Card title={t("log")}>
        <form action={contact.bind(null, c.id)} className="mb-3 space-y-2 rounded-lg bg-[#F4F7FB] p-3">
          <Grid>
            <Field label={t("logKind")}><select name="kind" className={inputCls}><option value="CONTACT">{t("kind.CONTACT")}</option><option value="NOTE">{t("kind.NOTE")}</option></select></Field>
            <Field label={t("channel")}><input name="who" placeholder={t("channelHint")} className={inputCls} /></Field>
            <div className="md:col-span-2"><Field label={t("whatSaid")} required><textarea name="note" rows={2} required className={inputCls} /></Field></div>
            <Field label={c.stage === "POOL" ? `${t("nextContact")} *` : t("nextContact")}><input type="date" name="nextContactAt" className={inputCls} /></Field>
          </Grid>
          <button className={small}>{t("addLog")}</button>
        </form>
        <ul className="divide-y divide-hair text-sm">
          {c.events.map((e) => (
            <li key={e.id} className="flex flex-wrap gap-x-3 gap-y-0.5 py-1.5">
              <span className="whitespace-nowrap font-mono text-xs text-navy/60">{when(e.at)}</span>
              <span className="whitespace-nowrap font-semibold">{e.kind === "STAGE" ? t(`stage.${e.note}`) : t(`kind.${e.kind}`)}</span>
              {e.kind === "INTERVIEW" && <span className="whitespace-nowrap text-navy/70">{t(`result.${e.result ?? "PENDING"}`)}</span>}
              {e.who && <span className="text-navy/70">{e.who}</span>}
              {e.kind !== "STAGE" && e.note && <span className="min-w-0 flex-1 whitespace-pre-line">{e.note}</span>}
              <span className="ml-auto whitespace-nowrap text-xs text-navy/55">{who(e.byId)}</span>
            </li>
          ))}
        </ul>
      </Card>

      <div id="file" />
      <Card title={t("files")}>
        {files.length ? <ul className="flex flex-wrap gap-2 text-sm">{files.map((f) => <li key={f.url}><a href={f.url} target="_blank" rel="noreferrer" className="inline-block rounded-lg border border-navy/25 px-3 py-1.5 text-blue hover:underline">{f.name}</a></li>)}</ul> : <p className="text-sm text-navy/60">{t("noFiles")}</p>}
      </Card>
      <UploadRecognize kind="candidate" formId="f" title={t("upMore")} hint={t("upHint")} lineFields={{ fromYm: "cf", toYm: "ct", company: "cc", title: "cj", summary: "cs" }} />
      <form id="f" action={saveFile.bind(null, c.id)} className="space-y-4">
        <CandidateFormFields v={{ ...c, expectedSalary: c.expectedSalary != null ? Number(c.expectedSalary) : null, careers: (c.careers as object[] | null) ?? [], ownerCode: c.people.get(c.ownerId)?.code }} owners={hr.map((e) => ({ code: e.code, name: e.nameLocal || e.name }))} />
        <div className="flex justify-end"><button className={btnPrimary}>{u("save")}</button></div>
      </form>
    </div>
  );
}
