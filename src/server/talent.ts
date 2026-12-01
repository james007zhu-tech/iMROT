/**
 * 人才池 (朱总 2026-12-01) — the service. Rules in src/lib/talent.ts. HR and the MD only (`can.staff`): a candidate's
 * file holds a person's CV, contacts and what we think of them. HR sees the candidates of its own company, the MD all.
 * Nothing is deleted; every change is on the file's own timeline (CandidateEvent) and in the audit log.
 */
import type { Prisma } from "@prisma/client";
import { prisma } from "@/lib/db";
import { can, hasRole } from "@/lib/caps";
import { localIso } from "@/lib/dates";
import { contactDue, moveProblem, type Stage } from "@/lib/talent";
import { audit } from "@/server/audit";

type Actor = { id: string; code: string; role: string; extraRoles?: string[] | null; entityId: string };
async function actor(code: string): Promise<Actor> {
  const me = await prisma.employee.findUniqueOrThrow({ where: { code } });
  if (!can.staff(me)) throw new Error("NO_PERMISSION");
  return me;
}
const scope = (me: Actor): Prisma.CandidateWhereInput => (hasRole(me, "MD") ? {} : { entityId: me.entityId });
const day = (s?: string | null) => (s && /^\d{4}-\d{2}-\d{2}/.test(s) ? new Date(`${s.slice(0, 10)}T00:00:00Z`) : null);
/** Today in Bangkok, as the date it is (UTC midnight) — what the dates typed on a form are compared with. */
export const todayLocal = (now = new Date()) => new Date(`${localIso(now)!.slice(0, 10)}T00:00:00Z`);
const txt = (v: unknown, max = 2000) => { const s = String(v ?? "").trim(); return s ? s.slice(0, max) : null; };

export interface CandidateInput {
  name: string; nameLocal?: string; nationality?: string; phone?: string; email?: string; lineId?: string; position: string; source?: string;
  rating?: number; education?: string; experienceYears?: number; skills?: string; expectedSalary?: number; availableFrom?: string; readyWhen?: string; note?: string;
  careers?: { fromYm?: string; toYm?: string; company?: string; title?: string; summary?: string }[];
  attachments?: { name: string; url: string; kind?: string }[];
}
const fields = (d: CandidateInput) => ({
  name: d.name.trim(), nameLocal: txt(d.nameLocal, 200), nationality: txt(d.nationality, 80), phone: txt(d.phone, 60), email: txt(d.email, 200), lineId: txt(d.lineId, 80), position: d.position.trim(), source: txt(d.source, 200),
  rating: d.rating && d.rating >= 1 && d.rating <= 5 ? Math.round(d.rating) : null, education: txt(d.education, 300), experienceYears: d.experienceYears != null && d.experienceYears >= 0 && d.experienceYears < 70 ? Math.round(d.experienceYears) : null,
  skills: txt(d.skills, 600), expectedSalary: d.expectedSalary && d.expectedSalary > 0 ? d.expectedSalary : null, availableFrom: txt(d.availableFrom, 200), readyWhen: txt(d.readyWhen, 400), note: txt(d.note),
});

/** A CV came in: the file is opened as NEW. The same person twice (same phone or e-mail in the company) is refused with the file that exists. */
export async function createCandidate(actorCode: string, d: CandidateInput) {
  const me = await actor(actorCode);
  if (!d.name?.trim()) throw new Error("TALENT_NAME_REQUIRED");
  if (!d.position?.trim()) throw new Error("TALENT_POSITION_REQUIRED");
  const f = fields(d);
  const same = [f.phone ? { phone: f.phone } : null, f.email ? { email: { equals: f.email, mode: "insensitive" as const } } : null].filter(Boolean) as Prisma.CandidateWhereInput[];
  if (same.length) { const twin = await prisma.candidate.findFirst({ where: { entityId: me.entityId, OR: same }, select: { id: true } }); if (twin) throw new Error(`TALENT_EXISTS:${twin.id}`); }
  return prisma.$transaction(async (tx) => {
    const c = await tx.candidate.create({ data: { ...f, entityId: me.entityId, ownerId: me.id, createdById: me.id, careers: (d.careers ?? []) as Prisma.InputJsonValue, attachments: (d.attachments ?? []) as Prisma.InputJsonValue } });
    await tx.candidateEvent.create({ data: { candidateId: c.id, at: new Date(), kind: "STAGE", note: "NEW", byId: me.id } });
    await audit(me.id, "CANDIDATE_CREATED", c.id, { position: c.position }, tx);
    return c;
  });
}

async function mine(me: Actor, id: string) {
  const c = await prisma.candidate.findFirst({ where: { AND: [{ id }, scope(me)] } });
  if (!c) throw new Error("NOT_FOUND");
  return c;
}

export async function updateCandidate(actorCode: string, id: string, d: CandidateInput & { ownerCode?: string }) {
  const me = await actor(actorCode), c = await mine(me, id);
  if (!d.name?.trim()) throw new Error("TALENT_NAME_REQUIRED");
  if (!d.position?.trim()) throw new Error("TALENT_POSITION_REQUIRED");
  const owner = d.ownerCode ? await prisma.employee.findUnique({ where: { code: d.ownerCode } }) : null;
  if (owner && !can.staff(owner)) throw new Error("TALENT_OWNER_NOT_HR");
  const more = (d.attachments ?? []).filter((a) => !(c.attachments as { url: string }[]).some((x) => x.url === a.url));
  await prisma.candidate.update({ where: { id }, data: { ...fields(d), ...(owner ? { ownerId: owner.id } : {}), ...(d.careers?.length ? { careers: d.careers as Prisma.InputJsonValue } : {}), attachments: [...(c.attachments as object[]), ...more] as Prisma.InputJsonValue } });
  await audit(me.id, "CANDIDATE_UPDATED", id);
}

/** Move the file to another stage. Closing needs the reason; the pool needs the date of the next contact. */
export async function moveCandidate(actorCode: string, id: string, to: Stage, d: { reason?: string; nextContactAt?: string; readyWhen?: string; employeeCode?: string } = {}) {
  const me = await actor(actorCode), c = await mine(me, id);
  const problem = moveProblem(c.stage, to, d);
  if (problem) throw new Error(problem);
  const emp = to === "HIRED" && d.employeeCode ? await prisma.employee.findUnique({ where: { code: d.employeeCode }, select: { id: true } }) : null;
  if (to === "HIRED" && d.employeeCode && !emp) throw new Error("TALENT_NO_SUCH_EMPLOYEE");
  await prisma.$transaction(async (tx) => {
    await tx.candidate.update({ where: { id }, data: { stage: to, closedReason: to === "REJECTED" || to === "WITHDREW" ? txt(d.reason, 600) : null, nextContactAt: to === "POOL" ? day(d.nextContactAt) : null,
      ...(to === "POOL" && txt(d.readyWhen) ? { readyWhen: txt(d.readyWhen, 400) } : {}), ...(emp ? { employeeId: emp.id } : {}) } });
    await tx.candidateEvent.create({ data: { candidateId: id, at: new Date(), kind: "STAGE", note: to, who: txt(d.reason, 600) ?? txt(d.readyWhen, 400), byId: me.id } });
    await audit(me.id, "CANDIDATE_STAGE", id, { from: c.stage, to }, tx);
  });
}

/** Plan an interview (who, when). A file still in screening moves to INTERVIEW with it. */
export async function planInterview(actorCode: string, id: string, d: { at: string; who?: string; note?: string }) {
  const me = await actor(actorCode), c = await mine(me, id);
  const at = d.at ? new Date(d.at) : null;
  if (!at || Number.isNaN(at.getTime())) throw new Error("TALENT_WHEN_REQUIRED");
  if (["HIRED", "REJECTED", "WITHDREW"].includes(c.stage)) throw new Error("TALENT_CLOSED");
  await prisma.$transaction(async (tx) => {
    await tx.candidateEvent.create({ data: { candidateId: id, at, kind: "INTERVIEW", result: "PENDING", who: txt(d.who, 300), note: txt(d.note), byId: me.id } });
    if (c.stage === "NEW" || c.stage === "SCREENED" || c.stage === "POOL") { await tx.candidate.update({ where: { id }, data: { stage: "INTERVIEW", nextContactAt: null } }); await tx.candidateEvent.create({ data: { candidateId: id, at: new Date(), kind: "STAGE", note: "INTERVIEW", byId: me.id } }); }
  });
}

/** What the interview came to. The stage is not moved by it: one interview seldom decides, the person who follows the file does. */
export async function interviewResult(actorCode: string, eventId: string, d: { result: string; note?: string }) {
  const me = await actor(actorCode);
  const e = await prisma.candidateEvent.findUniqueOrThrow({ where: { id: eventId } });
  await mine(me, e.candidateId);
  if (e.kind !== "INTERVIEW" || !["PASS", "FAIL", "HOLD"].includes(d.result)) throw new Error("TALENT_RESULT_REQUIRED");
  await prisma.candidateEvent.update({ where: { id: eventId }, data: { result: d.result, note: [e.note, txt(d.note)].filter(Boolean).join("\n") || null } });
  await audit(me.id, "CANDIDATE_INTERVIEW_RESULT", e.candidateId, { result: d.result });
}

/** We were in touch (or a note for the file). In the pool, a contact sets the date of the next one — a person there is never left without. */
export async function logContact(actorCode: string, id: string, d: { kind: "CONTACT" | "NOTE"; note: string; who?: string; nextContactAt?: string }) {
  const me = await actor(actorCode), c = await mine(me, id);
  if (!d.note?.trim()) throw new Error("TALENT_NOTE_REQUIRED");
  if (d.kind === "CONTACT" && c.stage === "POOL" && !day(d.nextContactAt)) throw new Error("TALENT_NEXT_CONTACT_REQUIRED");
  await prisma.$transaction(async (tx) => {
    await tx.candidateEvent.create({ data: { candidateId: id, at: new Date(), kind: d.kind, who: txt(d.who, 100), note: txt(d.note), byId: me.id } });
    if (d.kind === "CONTACT" && c.stage === "POOL") await tx.candidate.update({ where: { id }, data: { nextContactAt: day(d.nextContactAt) } });
  });
}

// ───────────── reading ─────────────

export async function listCandidates(me: Actor) {
  if (!can.staff(me)) return [];
  const rows = await prisma.candidate.findMany({ where: scope(me), orderBy: [{ updatedAt: "desc" }], take: 1000, include: { events: { where: { kind: "INTERVIEW" }, orderBy: { at: "desc" }, take: 1 } } });
  const owners = new Map((await prisma.employee.findMany({ where: { id: { in: [...new Set(rows.map((r) => r.ownerId))] } }, select: { id: true, name: true, nameLocal: true } })).map((e) => [e.id, e.nameLocal || e.name]));
  const today = todayLocal();
  return rows.map((r) => ({ ...r, owner: owners.get(r.ownerId) ?? "", due: contactDue(r, today), interview: r.events[0] ?? null }));
}

export async function candidateFile(me: Actor, id: string) {
  if (!can.staff(me)) return null;
  const c = await prisma.candidate.findFirst({ where: { AND: [{ id }, scope(me)] }, include: { events: { orderBy: [{ at: "desc" }, { createdAt: "desc" }] } } });
  if (!c) return null;
  const ids = [...new Set([c.ownerId, c.createdById, ...c.events.map((e) => e.byId)])];
  const people = new Map((await prisma.employee.findMany({ where: { id: { in: ids } }, select: { id: true, code: true, name: true, nameLocal: true } })).map((e) => [e.id, e]));
  const employee = c.employeeId ? await prisma.employee.findUnique({ where: { id: c.employeeId }, select: { code: true, name: true } }) : null;
  return { ...c, people, employee, due: contactDue(c, todayLocal()) };
}

/** For the bell of who follows the file: a person in the pool to get in touch with today (or earlier), an interview held with no result written. */
export async function talentNotices(me: { id: string; role: string; extraRoles?: string[] | null }, now = new Date()): Promise<{ kind: "talentContact" | "talentInterview"; id: string; name: string; position: string; days: number }[]> {
  if (!can.staff(me)) return [];
  const today = todayLocal(now);
  const [pool, held] = await Promise.all([
    prisma.candidate.findMany({ where: { ownerId: me.id, stage: "POOL", nextContactAt: { lte: today } }, select: { id: true, name: true, position: true, stage: true, nextContactAt: true }, take: 30 }),
    prisma.candidateEvent.findMany({ where: { kind: "INTERVIEW", result: "PENDING", at: { lt: now }, candidate: { ownerId: me.id, stage: { in: ["INTERVIEW", "OFFER"] } } }, select: { at: true, candidate: { select: { id: true, name: true, position: true } } }, take: 30 }),
  ]);
  return [
    ...pool.map((c) => ({ kind: "talentContact" as const, id: c.id, name: c.name, position: c.position, days: contactDue(c, today) ?? 0 })),
    ...held.map((e) => ({ kind: "talentInterview" as const, id: e.candidate.id, name: e.candidate.name, position: e.candidate.position, days: -Math.max(0, Math.floor((now.getTime() - e.at.getTime()) / 86_400_000)) })),
  ];
}
