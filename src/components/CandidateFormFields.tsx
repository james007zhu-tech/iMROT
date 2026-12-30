import { getTranslations } from "next-intl/server";
import { Card, Field, Grid, inputCls } from "@/components/ui";
import { CANDIDATE_CAREER_ROWS } from "@/lib/talent-form";
import { TableAlign } from "@/components/TableAlign";

type Row = { fromYm?: string; toYm?: string; company?: string; title?: string; summary?: string };
export interface CandidateValues { name?: string; nameLocal?: string | null; nationality?: string | null; phone?: string | null; email?: string | null; lineId?: string | null; position?: string; source?: string | null; rating?: number | null; education?: string | null;
  experienceYears?: number | null; skills?: string | null; expectedSalary?: number | null; availableFrom?: string | null; readyWhen?: string | null; note?: string | null; careers?: Row[]; ownerCode?: string }

/** 人才池: the fields of a candidate's file — the upload box above the form fills them from a CV. */
export async function CandidateFormFields({ v = {}, owners }: { v?: CandidateValues; owners?: { code: string; name: string }[] }) {
  const t = await getTranslations("talent");
  const rows = Array.from({ length: CANDIDATE_CAREER_ROWS }, (_, i) => v.careers?.[i] ?? {});
  const cell = "w-full rounded border border-navy/25 px-1.5 py-1 text-sm";
  return (
    <>
      <Card title={t("who")} accent>
        <Grid>
          <Field label={t("name")} required><input name="name" required defaultValue={v.name ?? ""} className={inputCls} /></Field>
          <Field label={t("nameLocal")}><input name="nameLocal" defaultValue={v.nameLocal ?? ""} className={inputCls} /></Field>
          <Field label={t("position")} required><input name="position" required defaultValue={v.position ?? ""} className={inputCls} /></Field>
          <Field label={t("source")}><input name="source" defaultValue={v.source ?? ""} placeholder={t("sourceHint")} className={inputCls} /></Field>
          <Field label={t("phone")}><input name="phone" defaultValue={v.phone ?? ""} className={inputCls} /></Field>
          <Field label={t("email")}><input name="email" type="email" defaultValue={v.email ?? ""} className={inputCls} /></Field>
          <Field label="LINE"><input name="lineId" defaultValue={v.lineId ?? ""} className={inputCls} /></Field>
          <Field label={t("nationality")}><input name="nationality" defaultValue={v.nationality ?? ""} className={inputCls} /></Field>
        </Grid>
      </Card>
      <Card title={t("what")}>
        <Grid>
          <Field label={t("education")}><input name="education" defaultValue={v.education ?? ""} className={inputCls} /></Field>
          <Field label={t("experienceYears")}><input name="experienceYears" inputMode="numeric" defaultValue={v.experienceYears ?? ""} className={inputCls} /></Field>
          <div className="md:col-span-2"><Field label={t("skills")}><input name="skills" defaultValue={v.skills ?? ""} className={inputCls} /></Field></div>
          <Field label={t("expectedSalary")}><input name="expectedSalary" inputMode="decimal" defaultValue={v.expectedSalary ?? ""} className={inputCls} /></Field>
          <Field label={t("availableFrom")}><input name="availableFrom" defaultValue={v.availableFrom ?? ""} className={inputCls} /></Field>
          <Field label={t("rating")}><select name="rating" defaultValue={v.rating ?? ""} className={inputCls}><option value="">—</option>{[5, 4, 3, 2, 1].map((n) => <option key={n} value={n}>{n} · {t(`rate${n}`)}</option>)}</select></Field>
          {owners && <Field label={t("owner")}><select name="ownerCode" defaultValue={v.ownerCode ?? ""} className={inputCls}>{owners.map((o) => <option key={o.code} value={o.code}>{o.name}</option>)}</select></Field>}
          <div className="md:col-span-2"><Field label={t("readyWhen")}><input name="readyWhen" defaultValue={v.readyWhen ?? ""} placeholder={t("readyWhenHint")} className={inputCls} /></Field></div>
          <div className="md:col-span-2"><Field label={t("note")}><textarea name="note" rows={3} defaultValue={v.note ?? ""} className={inputCls} /></Field></div>
        </Grid>
      </Card>
      <Card title={t("careers")}>
        <div className="overflow-x-auto">
          <table className="w-full min-w-[640px] border-collapse text-sm">
            <TableAlign />
            <thead><tr className="text-left text-xs text-navy/60"><th className="w-24 whitespace-nowrap py-1 pr-2 font-normal">{t("from")}</th><th className="w-24 whitespace-nowrap py-1 pr-2 font-normal">{t("until")}</th><th className="whitespace-nowrap py-1 pr-2 font-normal">{t("company")}</th><th className="whitespace-nowrap py-1 pr-2 font-normal">{t("jobTitle")}</th><th className="whitespace-nowrap py-1 font-normal">{t("duties")}</th></tr></thead>
            <tbody>{rows.map((r, i) => (
              <tr key={i}>
                <td className="py-0.5 pr-2"><input name={`cf${i}`} defaultValue={r.fromYm ?? ""} placeholder={i === 0 ? "2022-03" : undefined} className={cell} /></td>
                <td className="py-0.5 pr-2"><input name={`ct${i}`} defaultValue={r.toYm ?? ""} className={cell} /></td>
                <td className="py-0.5 pr-2"><input name={`cc${i}`} defaultValue={r.company ?? ""} className={cell} /></td>
                <td className="py-0.5 pr-2"><input name={`cj${i}`} defaultValue={r.title ?? ""} className={cell} /></td>
                <td className="py-0.5"><input name={`cs${i}`} defaultValue={r.summary ?? ""} className={cell} /></td>
              </tr>))}
            </tbody>
          </table>
        </div>
      </Card>
    </>
  );
}
