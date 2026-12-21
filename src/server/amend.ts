/**
 * 点单据编号进入表单本身 (朱总 2026-11-29: "进入到这个表单的实际内容"; 22:55: "维修报告我点进去之后不是表单，你没有改完").
 * A report that is already issued — ERTH, INTH, RPTH, PMTH — opens as the very form it was written on, and what it says
 * can still be corrected there. These functions are that correction:
 *   · until the order is accepted (验收锁定) or billed; afterwards the form is read-only;
 *   · by the MD or an engineer (an ERTH also by sales, who often take the machine in);
 *   · only what the report *says* — findings, cause, work, tests, the test video, conclusions, attachments, and the
 *     parts and hours an inspection says the repair needs (one INTH per ERTH: later findings are added to it). What moved
 *     stock or pay (parts used and their OBTH, start and finish times, which machine, who did it) is not changed here;
 *   · a repair report still has to pass its own finishing rules (a passed run test, the final test video);
 *   · the number stays, the machine's timeline is brought in line, and every change is written to the log with the old
 *     and the new text.
 */
import { Prisma } from "@prisma/client";
import { prisma } from "@/lib/db";
import { hasRole } from "@/lib/caps";
import { audit } from "@/server/audit";
import { isSettled } from "@/server/job-cost";
import { finishGap, videoGap } from "@/lib/work-gate";
import { parseAccessories, checkNeedsStock, costNeeds } from "@/server/slm-docs";

type OrderLock = { id: string; no: string; status: string; lockedAt: Date | null } | null | undefined;
const OPEN = ["RECEIVED", "ASSIGNED", "DIAGNOSING", "QUOTE_PENDING", "IN_PROGRESS", "ACCEPTANCE_PENDING"];

/** May the reports of this order still be corrected? (no order = a report on the machine alone: yes) */
export async function reportsOpen(order: OrderLock): Promise<boolean> {
  if (!order) return true;
  return !order.lockedAt && OPEN.includes(order.status) && !(await isSettled(order.id));
}
export const mayAmend = (who: Parameters<typeof hasRole>[0], type: string) => hasRole(who, "MD", "ENGINEER") || (type === "ER" && hasRole(who, "SALES"));

async function gate(actorCode: string, type: string, no: string, order: OrderLock) {
  const actor = await prisma.employee.findUniqueOrThrow({ where: { code: actorCode } });
  if (!mayAmend(actor, type)) throw new Error(`REPORT_AMEND_ROLE:${no}`);
  if (!(await reportsOpen(order))) throw new Error(`REPORT_LOCKED:${no}`);
  return actor;
}
const clip = (x: unknown) => (typeof x === "string" ? (x.length > 300 ? `${x.slice(0, 300)}…` : x) : x instanceof Date ? x.toISOString() : x instanceof Prisma.Decimal ? Number(x) : x ?? null);
/** {field: [old, new]} for what really changed */
function changed(before: Record<string, unknown>, after: Record<string, unknown>) {
  const out: Record<string, [unknown, unknown]> = {};
  for (const k of Object.keys(after)) { const a = clip(before[k]), b = clip(after[k]); if (JSON.stringify(a ?? null) !== JSON.stringify(b ?? null)) out[k] = [a, b]; }
  return out;
}
type Att = { name: string; url: string; kind?: string };
type Test = { test: string; criterion?: string; result?: string; recordId?: string; pass?: boolean };
const blank = (s: string | undefined | null) => (s?.trim() ? s.trim() : null);

/** RPTH / PMTH */
export async function amendRepairJob(input: {
  no: string; actorCode: string;
  confirmedFault?: string; rootCause?: string; workPerformed?: string; configBackupRef?: string; laborHours?: number; travelCost?: number;
  tests?: Test[]; openIssues?: string; conclusion?: string; testVideo?: string; attachments?: Att[];
  // PMTH
  level?: string; runHours?: number; checklist?: unknown[]; hazards?: string; handled?: string; recommendation?: string; conditionRating?: string; nextDueAt?: Date; nextDueHours?: number; consumables?: string;
}) {
  const job = await prisma.repairJob.findUniqueOrThrow({ where: { no: input.no }, include: { serviceOrder: { select: { id: true, no: true, status: true, lockedAt: true } } } });
  if (!job.finishedAt) throw new Error(`REPORT_IS_DRAFT:${job.no}`); // an unfinished report is simply continued
  const pm = job.kind === "MAINTENANCE";
  const actor = await gate(input.actorCode, pm ? "PM" : "RP", job.no, job.serviceOrder);
  const files = [...((job.attachments as Att[] | null) ?? []), ...(input.attachments ?? [])];
  if (!pm) {
    const f = finishGap(input.tests ?? []); if (f) throw new Error(`REPAIR_${f}`);
    const g = videoGap(input.testVideo, files); if (g) throw new Error(`REPAIR_${g}`);
    if (!blank(input.workPerformed)) throw new Error("REPORT_NEEDS_WORK");
  }
  const say = pm
    ? { workPerformed: blank(input.handled), level: blank(input.level), runHours: input.runHours ?? null, checklist: (input.checklist ?? []) as Prisma.InputJsonValue, hazards: blank(input.hazards), handled: blank(input.handled), recommendation: blank(input.recommendation), conditionRating: blank(input.conditionRating), nextDueAt: input.nextDueAt ?? null, nextDueHours: input.nextDueHours ?? null, consumables: blank(input.consumables), openIssues: blank(input.openIssues), conclusion: blank(input.conclusion), laborHours: input.laborHours ?? null, travelCost: input.travelCost ?? null }
    : { confirmedFault: blank(input.confirmedFault), rootCause: blank(input.rootCause), workPerformed: blank(input.workPerformed), configBackupRef: blank(input.configBackupRef), laborHours: input.laborHours ?? null, travelCost: input.travelCost ?? null, tests: (input.tests ?? []) as unknown as Prisma.InputJsonValue, openIssues: blank(input.openIssues), conclusion: blank(input.conclusion), testVideo: blank(input.testVideo) };
  const diff = changed(job as unknown as Record<string, unknown>, say as Record<string, unknown>);
  if (input.attachments?.length) diff.attachments = [((job.attachments as Att[] | null) ?? []).length, files.length];
  if (!Object.keys(diff).length) return job;
  return prisma.$transaction(async (tx) => {
    const saved = await tx.repairJob.update({ where: { id: job.id }, data: { ...say, attachments: files as unknown as Prisma.InputJsonValue } });
    // the machine's timeline says what the report says
    const type = pm ? "MAINTAINED" : job.kind === "OVERHAUL" ? "OVERHAULED" : "REPAIRED";
    const work = await tx.assetEvent.findFirst({ where: { sourceDocNo: job.no, type } });
    if (work) await tx.assetEvent.update({ where: { id: work.id }, data: { summary: `${saved.rootCause ?? saved.workPerformed ?? work.summary ?? ""}`, payload: { ...((work.payload as object | null) ?? {}), confirmedFault: saved.confirmedFault, rootCause: saved.rootCause, laborHours: saved.laborHours != null ? Number(saved.laborHours) : null, hazards: saved.hazards, handled: saved.handled, nextDueAt: saved.nextDueAt, nextDueHours: saved.nextDueHours, runHours: saved.runHours, amendedAt: new Date() } as Prisma.InputJsonValue, attachments: files as unknown as Prisma.InputJsonValue } });
    if (!pm) {
      const tests = input.tests ?? [];
      const ev = await tx.assetEvent.findFirst({ where: { sourceDocNo: job.no, type: "TESTED" } });
      const data = { summary: `${tests.filter((t) => t.pass !== false).length}/${tests.length} pass`, payload: { tests } as unknown as Prisma.InputJsonValue };
      if (ev) await tx.assetEvent.update({ where: { id: ev.id }, data });
      else if (tests.length) await tx.assetEvent.create({ data: { assetId: job.assetId, type: "TESTED", actorId: actor.id, serviceOrderId: job.serviceOrderId, sourceDocNo: job.no, ...data } });
    }
    await audit(actor.id, "REPORT_AMENDED", job.no, { order: job.serviceOrder?.no, changed: diff } as Record<string, unknown>, tx);
    return saved;
  });
}

/** INTH */
export async function amendInspection(input: {
  no: string; actorCode: string; symptoms?: string; conditions?: string; findings?: string; probableCause?: string; recommendation?: string;
  instruments?: string; openIssues?: string; conclusion?: string; attachmentRefs?: string; tests?: Test[]; attachments?: Att[];
  /** 同一个 ERTH 只能有一个 INTH (朱总 2026-11-30): what is found later is added to the report that stands — its parts and hours too */
  needs?: Parameters<typeof checkNeedsStock>[0];
  /** 预计维修方案 (流程简化 第 3 步); left out = as it was */
  repairPlan?: string;
}) {
  const insp = await prisma.inspection.findUniqueOrThrow({ where: { no: input.no }, include: { serviceOrder: { select: { id: true, no: true, status: true, lockedAt: true, mode: true } } } });
  if (insp.draft) throw new Error(`REPORT_IS_DRAFT:${insp.no}`);
  const actor = await gate(input.actorCode, "IN", insp.no, insp.serviceOrder);
  if (!blank(input.findings)) throw new Error("REPORT_NEEDS_FINDINGS");
  const files = [...((insp.attachments as Att[] | null) ?? []), ...(input.attachments ?? [])];
  const say = { symptoms: blank(input.symptoms), conditions: blank(input.conditions), findings: blank(input.findings), probableCause: blank(input.probableCause), recommendation: blank(input.recommendation), instruments: blank(input.instruments), openIssues: blank(input.openIssues), conclusion: blank(input.conclusion), attachmentRefs: blank(input.attachmentRefs), tests: (input.tests ?? []) as unknown as Prisma.InputJsonValue };
  if (input.repairPlan !== undefined) Object.assign(say, { repairPlan: blank(input.repairPlan) });
  const diff = changed(insp as unknown as Record<string, unknown>, say as Record<string, unknown>);
  if (input.attachments?.length) diff.attachments = [((insp.attachments as Att[] | null) ?? []).length, files.length];
  const line = (n: { kind?: string; partSku?: string; description?: string; qty?: number; unit?: string; unitCost?: number }) => `${n.kind ?? "PART"} ${n.partSku ?? ""} ${n.description ?? ""} × ${n.qty ?? ""} ${n.unit ?? ""}${n.unitCost != null ? ` @ ${n.unitCost}` : ""}`.replace(/\s+/g, " ").trim();
  let needs = input.needs ? await checkNeedsStock(input.needs) : undefined;
  // our own repair: the estimate follows the corrected rows (every row costed → a new 预估成本; else the one that stood stays)
  let estimatedCost: number | undefined;
  if (needs && insp.serviceOrder?.mode === "REPAIR") { const c = await costNeeds(needs); if (c.rows.length && !c.missing.length) { needs = c.rows; estimatedCost = c.total; } }
  const was = ((insp.needs as Parameters<typeof line>[0][] | null) ?? []).map(line), now = needs?.map(line);
  const needsChanged = !!now && JSON.stringify(was) !== JSON.stringify(now);
  if (needsChanged) diff.needs = [was, now];
  if (!Object.keys(diff).length) return Object.assign(insp, { needsChanged: false, drafted: null });
  const out = await prisma.$transaction(async (tx) => {
    const saved = await tx.inspection.update({ where: { id: insp.id }, data: { ...say, attachments: files as unknown as Prisma.InputJsonValue, ...(needsChanged ? { needs: needs as unknown as Prisma.InputJsonValue, ...(estimatedCost != null ? { estimatedCost } : {}) } : {}) } });
    const ev = await tx.assetEvent.findFirst({ where: { sourceDocNo: insp.no, type: "INSPECTED" } });
    if (ev) await tx.assetEvent.update({ where: { id: ev.id }, data: { summary: `${saved.probableCause ?? saved.findings ?? ""}`, payload: { ...((ev.payload as object | null) ?? {}), findings: saved.findings, probableCause: saved.probableCause, recommendation: saved.recommendation, tests: input.tests ?? [], amendedAt: new Date() } as unknown as Prisma.InputJsonValue } });
    await audit(actor.id, "REPORT_AMENDED", insp.no, { order: insp.serviceOrder?.no, changed: diff } as Record<string, unknown>, tx);
    return Object.assign(saved, { needsChanged });
  });
  // a corrected estimate redrafts the quote while it is still the system's own draft (server/auto-quote.ts)
  const drafted = estimatedCost != null && insp.serviceOrder ? await (await import("@/server/auto-quote")).quoteFromInspections(insp.serviceOrder.no, insp.no).catch(() => null) : null;
  return Object.assign(out, { drafted });
}

/** ERTH — its content lives on the machines' RECEIVED_WORKSHOP events, one per machine taken in */
export async function amendReceiving(input: {
  no: string; actorCode: string; sender?: string; photoRefs?: string; handlingRestrictions?: string;
  /** `attachments` of an item: photos added to that machine (kept as its own); `attachments`: papers added to the whole ERTH */
  items: { assetCode: string; accessories?: string; condition?: string; fault?: string; attachments?: Att[] }[]; attachments?: Att[];
}) {
  const doc = await prisma.document.findUniqueOrThrow({ where: { no: input.no }, include: { serviceOrder: { select: { id: true, no: true, status: true, lockedAt: true } } } });
  if (doc.type !== "ER" || doc.voidedAt) throw new Error(`REPORT_LOCKED:${input.no}`);
  const actor = await gate(input.actorCode, "ER", doc.no, doc.serviceOrder);
  const evs = await prisma.assetEvent.findMany({ where: { sourceDocNo: doc.no, type: "RECEIVED_WORKSHOP" }, include: { asset: { select: { code: true } } } });
  // accessories already sent back on a delivery note are counted line by line against this list: it stays as it is then
  const returned = doc.serviceOrder ? await prisma.deliveryNote.findMany({ where: { serviceOrderId: doc.serviceOrder.id, status: { not: "DRAFT" } }, select: { lines: true } }) : [];
  const usedOnDn = returned.some((d) => ((d.lines as { key?: string; delivered?: number }[] | null) ?? []).some((l) => l.key?.startsWith(`ER:${doc.no}:`) && Number(l.delivered) > 0));
  const diff: Record<string, [unknown, unknown]> = {};
  const updates: { id: string; summary: string; payload: Prisma.InputJsonValue; attachments?: Prisma.InputJsonValue }[] = [];
  for (const ev of evs) {
    const it = input.items.find((x) => x.assetCode === ev.asset.code);
    const old = (ev.payload ?? {}) as Record<string, unknown>;
    const now = { sender: blank(input.sender), photoRefs: blank(input.photoRefs), handlingRestrictions: blank(input.handlingRestrictions), ...(it ? { accessories: blank(it.accessories), condition: blank(it.condition), fault: blank(it.fault) } : {}) };
    const d = changed(old, now);
    if (d.accessories && usedOnDn) throw new Error(`ERTH_ACCESSORIES_ON_DN:${doc.no}`);
    for (const k of Object.keys(d)) diff[["sender", "photoRefs", "handlingRestrictions"].includes(k) ? k : `${ev.asset.code}.${k}`] = d[k];
    // files are added, never taken away: the machine's own photos to its own record, the ERTH's papers to every machine's
    const more = [...(it?.attachments ?? []).map((a) => ({ ...a, own: true })), ...(input.attachments ?? [])];
    const files = more.length ? [...((ev.attachments as Att[] | null) ?? []), ...more] : undefined;
    if (it?.attachments?.length) diff[`${ev.asset.code}.photos`] = [null, it.attachments.length];
    if (Object.keys(d).length || files) updates.push({ id: ev.id, summary: `${now.condition ?? old.condition ?? ""}${(now.fault ?? old.fault) ? ` · ${now.fault ?? old.fault}` : ""}`, payload: { ...old, ...now, ...(d.accessories ? { accessoryList: parseAccessories(now.accessories ?? undefined) } : {}), amendedAt: new Date() } as unknown as Prisma.InputJsonValue, attachments: files as unknown as Prisma.InputJsonValue | undefined });
  }
  if (input.attachments?.length) diff.attachments = [0, input.attachments.length];
  if (!updates.length) return doc;
  return prisma.$transaction(async (tx) => {
    for (const x of updates) await tx.assetEvent.update({ where: { id: x.id }, data: { summary: x.summary, payload: x.payload, ...(x.attachments ? { attachments: x.attachments } : {}) } });
    await audit(actor.id, "REPORT_AMENDED", doc.no, { order: doc.serviceOrder?.no, changed: diff } as Record<string, unknown>, tx);
    return doc;
  });
}

/**
 * Photos added to ONE machine of an ERTH as its own (硅基员工反馈 2026-12-21: a partner-repair route was held for photos and
 * a bot had no way to put them on). Only adds — nothing else on the note is touched, a photo already there is not
 * added twice. The same gate as amending the note (MD, engineer, sales; while its order is open).
 */
export async function addReceivingPhotos(input: { no: string; actorCode: string; assetCode: string; files: Att[] }) {
  const doc = await prisma.document.findUniqueOrThrow({ where: { no: input.no }, include: { serviceOrder: { select: { id: true, no: true, status: true, lockedAt: true } } } });
  if (doc.type !== "ER" || doc.voidedAt) throw new Error(`REPORT_LOCKED:${input.no}`);
  const actor = await gate(input.actorCode, "ER", doc.no, doc.serviceOrder);
  const ev = await prisma.assetEvent.findFirst({ where: { sourceDocNo: doc.no, type: "RECEIVED_WORKSHOP", asset: { code: input.assetCode } } });
  if (!ev) throw new Error(`ASSET_NOT_ON_ERTH:${input.assetCode}`);
  const had = (ev.attachments as (Att & { own?: boolean })[] | null) ?? [];
  const fresh = input.files.filter((f) => /^\/api\/uploads\/[A-Za-z0-9._-]+$/.test(f.url) && !had.some((x) => x.url === f.url && x.own)).map((f) => ({ name: f.name, url: f.url, kind: f.kind ?? "ER_PHOTO", own: true }));
  if (!fresh.length) return 0;
  await prisma.$transaction(async (tx) => {
    await tx.assetEvent.update({ where: { id: ev.id }, data: { attachments: [...had, ...fresh] as unknown as Prisma.InputJsonValue, payload: { ...((ev.payload as object | null) ?? {}), amendedAt: new Date() } as unknown as Prisma.InputJsonValue } });
    await audit(actor.id, "REPORT_AMENDED", doc.no, { order: doc.serviceOrder?.no, changed: { [`${input.assetCode}.photos`]: [null, fresh.length] } } as Record<string, unknown>, tx);
  });
  return fresh.length;
}

/** What the form of an issued report may do for this person: change it, or only show it — and why. */
export async function editState(me: Parameters<typeof hasRole>[0], type: string, order: OrderLock): Promise<{ editable: boolean; why: "reportAmendNote" | "reportLocked" | "reportViewOnly" }> {
  const open = await reportsOpen(order);
  return !open ? { editable: false, why: "reportLocked" } : mayAmend(me, type) ? { editable: true, why: "reportAmendNote" } : { editable: false, why: "reportViewOnly" };
}
