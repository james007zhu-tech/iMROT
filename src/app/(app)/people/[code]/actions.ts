"use server";
/** Server actions of the ETH file page. Kept in their own module so nothing but `code` is bound (rule: actions never close over translators or helpers). */
import { setEmployeeKind } from "@/server/employee-renumber";
import { hasRole } from "@/lib/caps";
import { currentEmployee, grantReveal } from "@/server/auth";
import { saveLetterDetails } from "@/server/salary-letter";
import { addCredential, addQuickCredentials, addReview, addSalaryRecord, auditSalaryView, authorizeEmployeeReveal, removeCredential, setCareers, updateEmployee, updateOwnContacts } from "@/server/opd";
import { redirect } from "next/navigation";
import { can } from "@/lib/caps";
import { issueResetLink } from "@/server/password-reset";
import { guarded } from "@/lib/action-result";
import { ALLOWANCE_ROWS, DEDUCTION_ROWS, readContacts, readEmployeeForm } from "@/components/EmployeeFormFields";

const str = (f: FormData, k: string) => { const v = String(f.get(k) ?? "").trim(); return v || undefined; };
const num = (f: FormData, k: string) => { const v = str(f, k); return v === undefined ? undefined : Number(v); };
const back = (code: string) => `/people/${code}`;

export async function save(code: string, f: FormData) {
  await guarded(async () => {
    const me = await currentEmployee();
    const { profile, careers, quick, attachments } = readEmployeeForm(f);
    await updateEmployee({ ...profile, actorCode: me.code, code, role: f.get("role") as "ENGINEER", ...(hasRole(me, "MD") ? { extraRoles: f.getAll("extraRoles").map(String) as "ENGINEER"[], approver: f.get("approver") === "on" } : {}), active: f.get("active") === "on", locale: str(f, "locale"), password: str(f, "password"), attachments });
    await setCareers(me.code, code, careers);
    await addQuickCredentials(me.code, code, quick);
    return "saved";
  }, back(code));
}
export async function saveOwn(code: string, f: FormData) {
  await guarded(async () => { const me = await currentEmployee(); await updateOwnContacts(me.code, readContacts(f)); return "saved"; }, back(code));
}
export async function reveal(code: string, f: FormData) {
  await guarded(async () => {
    const me = await currentEmployee();
    await authorizeEmployeeReveal(me.code, String(f.get("password") ?? ""), code);
    await grantReveal(me.code, code);
    if (can.staff(me)) await auditSalaryView(me.code, code);
    return "revealed";
  }, back(code));
}
export async function credential(code: string, f: FormData) {
  await guarded(async () => { const me = await currentEmployee(); await addCredential(me.code, code, { kind: f.get("kind") as "PASSPORT", title: str(f, "title"), number: str(f, "number"), issuedAt: str(f, "issuedAt"), expiresAt: str(f, "expiresAt"), remindDays: num(f, "remindDays") ?? 90, note: str(f, "note") }); return "saved"; }, `${back(code)}#credentials`);
}
export async function dropCredential(code: string, f: FormData) {
  await guarded(async () => { const me = await currentEmployee(); await removeCredential(me.code, String(f.get("id"))); return "saved"; }, `${back(code)}#credentials`);
}
export async function salary(code: string, f: FormData) {
  await guarded(async () => {
    const me = await currentEmployee();
    const allowances = Array.from({ length: ALLOWANCE_ROWS }, (_, i) => ({ name: str(f, `an${i}`) ?? "", amount: num(f, `aa${i}`) ?? 0 })).filter((a) => a.name && a.amount > 0);
    const otherDeductions = Array.from({ length: DEDUCTION_ROWS }, (_, i) => ({ name: str(f, `dn${i}`) ?? "", amount: num(f, `da${i}`) ?? 0 })).filter((a) => a.name && a.amount > 0);
    const taxDeductions: Record<string, string | number> = {};
    for (const k of ["maritalStatus", "spouseNoIncome", "children", "parentsSupported", "lifeInsurance", "homeLoanInterest", "pvdDeclared", "otherDeductionsNote"]) { const v = str(f, `tx_${k}`); if (v !== undefined) taxDeductions[k] = ["children", "parentsSupported", "lifeInsurance", "homeLoanInterest", "pvdDeclared"].includes(k) ? Number(v) : v; }
    await addSalaryRecord(me.code, code, { effectiveFrom: String(f.get("effectiveFrom")), currency: str(f, "currency") ?? "THB", baseSalary: num(f, "baseSalary") ?? 0, variablePay: num(f, "variablePay"), quarterlyPay: num(f, "quarterlyPay"), allowances, ssoWageBase: num(f, "ssoWageBase"), ssoEmployeeRate: num(f, "ssoEmployeeRate"), ssoEmployerRate: num(f, "ssoEmployerRate"), pvdEmployeeRate: num(f, "pvdEmployeeRate"), pvdEmployerRate: num(f, "pvdEmployerRate"), taxDeductions, whtMonthly: num(f, "whtMonthly"), otherDeductions, reason: str(f, "reason") ?? "", note: str(f, "note"), approvedByCode: str(f, "approvedByCode"), approvedAt: str(f, "approvedAt") });
    return "saved";
  }, `${back(code)}#letter`); // last step of an adjustment: the 调薪通知单
}
export async function review(code: string, f: FormData) {
  await guarded(async () => { const me = await currentEmployee(); await addReview(me.code, code, { period: str(f, "period") ?? "", kind: f.get("kind") as "QUARTERLY", score: num(f, "score"), grade: str(f, "grade"), reviewedAt: String(f.get("reviewedAt")), conclusion: str(f, "conclusion"), improvements: str(f, "improvements"), visibleToEmployee: f.get("visibleToEmployee") === "on", confirmProbation: f.get("confirmProbation") === "on" }); return "saved"; }, `${back(code)}#reviews`);
}


/** 调薪通知单 details (greeting, title on the letter, thanks in three languages) — then download from the same card. */
export async function letter(code: string, recordId: string, f: FormData) {
  await guarded(async () => {
    const me = await currentEmployee();
    await saveLetterDetails(me.code, recordId, { salutation: str(f, "salutation"), employeeNo: str(f, "employeeNo"), position: str(f, "position"), praiseTh: str(f, "praiseTh"), praiseEn: str(f, "praiseEn"), praiseZh: str(f, "praiseZh") });
  }, `${back(code)}#letter`);
}

/** 忘记密码: the MD issues a single-use link and passes it on; the password is typed by its owner only. */
export async function resetLink(code: string) {
  let to = `${back(code)}?error=SAVE_FAILED`;
  try {
    const me = await currentEmployee();
    const r = await issueResetLink({ employeeCode: code, actorCode: me.code });
    to = `${back(code)}?reset=${r.token}#account`;
  } catch (e) { to = `${back(code)}?error=${encodeURIComponent((e as Error).message.split("\n")[0])}`; }
  redirect(to);
}

/** 碳基 ↔ 硅基 (朱总 2026-12-12; the MD only): the file's kind changes and with it its number — ECTH… ↔ ESTH…. */
export async function changeKind(code: string, f: FormData) {
  await guarded(async () => {
    const me = await currentEmployee();
    const r = await setEmployeeKind({ code, kind: f.get("kind") === "SILICON" ? "SILICON" : "CARBON", actorCode: me.code });
    return { ok: "kindChanged", to: `/people/${r.code}` };
  }, back(code));
}

/** 硅基员工档案 (朱总 2026-12-19): the bot's own short file — identity, owner, scope, platform, where its data goes. */
export async function saveSilicon(code: string, f: FormData) {
  await guarded(async () => {
    const me = await currentEmployee();
    const { updateSiliconFile } = await import("@/server/opd");
    const s = (k: string) => String(f.get(k) ?? "").trim();
    await updateSiliconFile({ actorCode: me.code, code, name: s("name"), position: s("position"), role: s("role") as "SALES", extraRoles: f.getAll("extraRoles").map(String) as "SALES"[], ownerCode: s("ownerCode"), joinedAt: s("joinedAt") ? new Date(`${s("joinedAt")}T00:00:00+07:00`) : null, locale: s("locale") || undefined, scope: s("scope"), platform: s("platform"), dataTo: s("dataTo") });
    return "saved";
  }, back(code));
}
/** 在岗 / 暂停 / 停用 — the MD's three buttons on a bot's file. */
export async function siliconState(code: string, f: FormData) {
  await guarded(async () => {
    const me = await currentEmployee();
    const { setAgentState } = await import("@/server/agent-keys");
    const to = String(f.get("to")) as "ON" | "PAUSED" | "OFF";
    await setAgentState({ actorCode: me.code, code, to, note: String(f.get("note") ?? "") });
    return to === "ON" ? "agentOn" : to === "PAUSED" ? "agentPaused" : "agentOff";
  }, back(code));
}
