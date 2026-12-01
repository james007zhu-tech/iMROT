"use server";
import { currentEmployee } from "@/server/auth";
import { guarded } from "@/lib/action-result";
import { readCandidateForm } from "@/lib/talent-form";
import type { Stage } from "@/lib/talent";
import { interviewResult, logContact, moveCandidate, planInterview, updateCandidate } from "@/server/talent";

const s = (f: FormData, k: string) => String(f.get(k) ?? "").trim() || undefined;
const back = (id: string, at = "") => `/people/talent/${id}${at}`;

export async function saveFile(id: string, f: FormData) {
  await guarded(async () => { const me = await currentEmployee(); await updateCandidate(me.code, id, readCandidateForm(f)); return "saved"; }, back(id, "#file"));
}
export async function move(id: string, to: string, f: FormData) {
  await guarded(async () => { const me = await currentEmployee(); await moveCandidate(me.code, id, to as Stage, { reason: s(f, "reason"), nextContactAt: s(f, "nextContactAt"), readyWhen: s(f, "readyWhen"), employeeCode: s(f, "employeeCode") }); return "saved"; }, back(id));
}
export async function plan(id: string, f: FormData) {
  await guarded(async () => { const me = await currentEmployee(); await planInterview(me.code, id, { at: s(f, "at") ?? "", who: s(f, "who"), note: s(f, "note") }); return "saved"; }, back(id, "#interviews"));
}
export async function result(id: string, eventId: string, f: FormData) {
  await guarded(async () => { const me = await currentEmployee(); await interviewResult(me.code, eventId, { result: s(f, "result") ?? "", note: s(f, "note") }); return "saved"; }, back(id, "#interviews"));
}
export async function contact(id: string, f: FormData) {
  await guarded(async () => { const me = await currentEmployee(); await logContact(me.code, id, { kind: s(f, "kind") === "NOTE" ? "NOTE" : "CONTACT", note: s(f, "note") ?? "", who: s(f, "who"), nextContactAt: s(f, "nextContactAt") }); return "saved"; }, back(id, "#log"));
}
