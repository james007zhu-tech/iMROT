/** 人才池: the candidate form as it comes back from the browser (shared by "new" and the file page). */
import type { CandidateInput } from "@/server/talent";

export const CANDIDATE_CAREER_ROWS = 6;
export function readCandidateForm(f: FormData): CandidateInput & { ownerCode?: string } {
  const s = (k: string) => { const v = String(f.get(k) ?? "").trim(); return v || undefined; };
  const n = (k: string) => { const v = Number(String(f.get(k) ?? "").replace(/,/g, "")); return Number.isFinite(v) && String(f.get(k) ?? "").trim() ? v : undefined; };
  const careers = Array.from({ length: CANDIDATE_CAREER_ROWS }, (_, i) => ({ fromYm: s(`cf${i}`), toYm: s(`ct${i}`), company: s(`cc${i}`), title: s(`cj${i}`), summary: s(`cs${i}`) })).filter((r) => r.company);
  let attachments: { name: string; url: string; kind?: string }[] = [];
  try { attachments = JSON.parse(String(f.get("attachments") || "[]")); } catch { /* no files */ }
  return { name: s("name") ?? "", nameLocal: s("nameLocal"), nationality: s("nationality"), phone: s("phone"), email: s("email"), lineId: s("lineId"), position: s("position") ?? "", source: s("source"), rating: n("rating"), education: s("education"),
    experienceYears: n("experienceYears"), skills: s("skills"), expectedSalary: n("expectedSalary"), availableFrom: s("availableFrom"), readyWhen: s("readyWhen"), note: s("note"), careers, attachments, ownerCode: s("ownerCode") };
}
