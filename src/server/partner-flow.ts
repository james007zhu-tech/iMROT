/**
 * 流程简化 第 6 步 (开发说明 §5.2, 朱总 2026-12-19) — partner repair, after the customer accepted:
 *   · the POTH raised from the partner's quote goes straight to the MD (nobody asks first); approved → sent, and the
 *     partner sees it in the portal: start the repair;
 *   · the partner reports its own progress in the portal (到厂 / 拆检 / 维修中 / 测试 / 完成, photos); 完成 needs the test
 *     report or the video;
 *   · a day without news → the KAM is reminded and writes a follow-up line on the POTH;
 *   · every machine 完成 → the order is ready: DNTH and IVTH are written at once (我方不复测 — the partner's test
 *     report stands), the KAM arranges the one trip; 已从合作伙伴取回 is one tap and writes the 外协返回 record behind it.
 */
import { logisticsGaps, measureGaps, type Logistics, type Measures } from "@/lib/partner-accept";
import type { Prisma } from "@prisma/client";
import { prisma } from "@/lib/db";
import { hasRole } from "@/lib/caps";
import { audit } from "@/server/audit";
import { MANUAL_STAGES, type PartnerStageKind } from "@/lib/srm";
import { canTransitionAsset } from "@/lib/lifecycle";
import { mediaKind } from "@/lib/media-kind";

type Att = { name: string; url: string; kind?: string; /** capture time read from the file (lib/capture-time), ISO */ takenAt?: string | null };
type Ms = { assetId: string | null; stage: string; checkResult?: string | null; at?: Date };
/** The rule began on this day: a 完成 reported before it was never waiting for sales (those orders moved on under the earlier rule). */
export const EVIDENCE_RULE_FROM = new Date("2026-12-22T04:00:00Z");
/** 销售验收 (朱总 2026-12-22): the verdict on a machine's latest 完成 in its present stay — OK, REDO (sent back for new photos / video), WAITING, or null when the partner has not reported 完成. */
export function evidenceState(ms: Ms[], assetId: string): "OK" | "REDO" | "WAITING" | null {
  const mine = ms.filter((m) => m.assetId === assetId), from = mine.map((m) => m.stage).lastIndexOf("SENT");
  const last = mine.slice(Math.max(from, 0)).filter((m) => m.stage === "COMPLETED").at(-1);
  return !last ? null : last.checkResult === "OK" || (!last.checkResult && !!last.at && last.at < EVIDENCE_RULE_FROM) ? "OK" : last.checkResult === "REDO" ? "REDO" : "WAITING";
}
const isVideo = (f: Att) => mediaKind(f.name) === "video" || mediaKind(f.url) === "video";
const isMedia = (f: Att) => isVideo(f) || mediaKind(f.name) === "image" || mediaKind(f.url) === "image";
const desk = () => prisma.employee.findFirstOrThrow({ where: { active: true, role: "MD" }, orderBy: { code: "asc" } });

/** One machine's stages in its present stay at the partner (since the last SENT). */
export function cycleOf(stages: string[]): string[] { const at = stages.lastIndexOf("SENT"); return at < 0 ? [] : stages.slice(at); }
/** The partner is done with it (完成 in this stay), or — as before 12-19 — our own retest passed. Nothing in the stay = not done. */
export const partnerDone = (stages: string[]) => { const c = cycleOf(stages); return Math.max(c.lastIndexOf("COMPLETED"), c.lastIndexOf("RETEST_PASSED")) > c.lastIndexOf("RETEST_FAILED"); }; // a retest of ours that failed takes the 完成 back until the rework is reported
const atPartner = (stages: string[]) => { const c = cycleOf(stages); return c.length > 0 && !c.includes("RETURNED"); };

/** The POTHs the system raised at the customer's yes go to the MD at once. */
export async function askApprovalBySystem(poNos: string[]) {
  const d = await desk();
  for (const no of poNos) {
    const po = await prisma.purchaseOrder.findUnique({ where: { no } });
    if (!po || po.kind !== "SUBCONTRACT" || po.status !== "DRAFT" || po.approvalAskedAt || po.approvedAt) continue;
    await prisma.purchaseOrder.update({ where: { id: po.id }, data: { approvalAskedAt: new Date(), approvalAskedBy: "SYSTEM", approvalNote: null } });
    await audit(d.id, "PO_APPROVAL_ASKED", po.no, { by: "system", total: Number(po.total), currency: po.currency });
  }
}
/** Approved by the MD → a partner POTH is sent by itself: it is in the partner's portal from this moment. */
export async function sendAfterApproval(poNo: string) {
  const po = await prisma.purchaseOrder.findUnique({ where: { no: poNo } });
  if (!po || po.kind !== "SUBCONTRACT" || po.status !== "DRAFT" || !po.approvedAt) return false;
  await prisma.purchaseOrder.update({ where: { id: po.id }, data: { status: "SENT" } });
  await audit((await desk()).id, "PO_SENT", po.no, { by: "system", after: "MD approval" });
  await dispatchIfHandedOver(po.no).catch((e) => console.warn(`[partner] dispatch ${po.no}: ${(e as Error).message.slice(0, 120)}`));
  return true;
}
/**
 * 订单生效就是维修中 (朱总 2026-12-28: after the POTH "下一步是 OBTH" was one more thing to press — "从 ERTH 到 ATH 到 OBTH 到
 * PRTH 都是一键完成"). The machines went to the partner for the quote, and that hand-over stands on the PRTH (who, when,
 * how). So once the POTH is in force the system writes each machine's 外送 record (OBTH) itself from that hand-over — no
 * form. A machine with no hand-over on record is left for a person: the chain then says so.
 */
/** The same for every partner POTH in force — the hourly pass: orders that were in force before this rule, a hand-over entered late. */
export async function dispatchAllHandedOver(): Promise<string[]> {
  const out: string[] = [];
  for (const po of await prisma.purchaseOrder.findMany({ where: { kind: "SUBCONTRACT", status: { in: ["SENT", "PARTIAL"] }, approvedAt: { not: null } }, select: { no: true }, take: 200 }))
    out.push(...(await dispatchIfHandedOver(po.no).catch((e) => { console.warn(`[partner] dispatch ${po.no}: ${(e as Error).message.slice(0, 120)}`); return []; })));
  return out;
}
export async function dispatchIfHandedOver(poNo: string): Promise<string[]> {
  const po = await prisma.purchaseOrder.findUnique({ where: { no: poNo }, include: PO_PICK });
  if (!po?.serviceOrder || po.kind !== "SUBCONTRACT" || !po.approvedAt || !["SENT", "PARTIAL"].includes(po.status)) return [];
  const { handoverOf, dispatchToPartner } = await import("@/server/srm");
  const d = await desk(), out: string[] = [];
  for (const a of po.serviceOrder.assets) {
    if (cycleOf(stagesOf(po, a.assetId)).length) continue; // already out on this POTH
    const h = await handoverOf(po.serviceOrder.id, a.assetId);
    if (!h || h.handover.supplierId !== po.supplierId) continue;
    const r = await dispatchToPartner({ poNo: po.no, actorCode: d.code, assetCode: a.asset.code, accessories: h.item.accessories.map((x) => `${x.item} × ${x.qty}`).join("\n") || undefined, condition: h.item.condition, carriedBy: [h.handover.deliveredBy, h.handover.carrier].filter(Boolean).join(" · "), partnerSigned: h.handover.receivedBy, movedAt: new Date(h.handover.at) });
    out.push(r.no);
  }
  if (out.length) await audit(d.id, "PARTNER_DISPATCH_AUTO", po.no, { by: "system", obth: out });
  return out;
}

const PO_PICK = { serviceOrder: { include: { assets: { include: { asset: true } } } }, supplier: true, milestones: { orderBy: { at: "asc" as const } } };
const stagesOf = (po: { milestones: { assetId: string | null; stage: string }[] }, assetId: string) => po.milestones.filter((m) => m.assetId === assetId).map((m) => m.stage);

/**
 * The partner's own progress line, from the portal. `inquiryNo` is the PRTH the partner knows the job by. 完成 needs
 * the test report or the video (a file, or a link). When the last machine is 完成 the order is made ready.
 */
export async function partnerProgress(me: { login: string; name: string; supplierId: string }, inquiryNo: string, input: { assetCode: string; stage: string; note?: string; files?: Att[]; link?: string; /** 完工数据 (朱总 2026-12-28) */ measures?: Measures }) {
  const inq = await prisma.purchaseInquiry.findFirst({ where: { no: inquiryNo, supplierId: me.supplierId, kind: "SUBCONTRACT" }, select: { id: true } });
  const po = inq ? await prisma.purchaseOrder.findFirst({ where: { inquiryId: inq.id, supplierId: me.supplierId, kind: "SUBCONTRACT", status: { in: ["SENT", "PARTIAL"] } }, include: PO_PICK }) : null;
  if (!po || !po.serviceOrder) throw new Error("PARTNER_NO_ORDER");
  const stage = input.stage as PartnerStageKind;
  if (!MANUAL_STAGES.includes(stage)) throw new Error("PARTNER_STAGE");
  const link = po.serviceOrder.assets.find((a) => a.asset.code === input.assetCode);
  // the 外送 record is the system's to write (dispatchIfHandedOver): a partner reporting on a machine it holds is never stopped by a paper of ours that is missing
  if (link && !atPartner(stagesOf(po, link.assetId)) && (await dispatchIfHandedOver(po.no)).length) return partnerProgress(me, inquiryNo, input);
  if (!link || !atPartner(stagesOf(po, link.assetId))) throw new Error("PARTNER_MACHINE");
  // 完成 already reported: nothing more until sales sends it back for new evidence (退回补拍)
  if (partnerDone(stagesOf(po, link.assetId)) && evidenceState(po.milestones, link.assetId) !== "REDO") throw new Error("PARTNER_ALREADY_DONE");
  const url = input.link?.trim(), files: Att[] = [...(input.files ?? []), ...(url && /^https?:\/\/\S+$/i.test(url) ? [{ name: "video link", url, kind: "LINK" }] : [])];
  // 供应商的验收要通过照片、视频来提供 (朱总 2026-12-22): 完成 is proved by a video of the machine — every kind of machine, a
  // motor running under power — and every photo and video of it must say when it was taken (read from the file itself;
  // one that was forwarded through a chat app has lost it: the original is asked for). A link or a PDF may come with it,
  // never instead of it. Where it was taken is not looked at.
  if (stage === "COMPLETED") {
    const blank = files.filter((f) => isMedia(f) && !f.takenAt);
    if (blank.length) throw new Error(`PARTNER_FILE_NO_TIME:${blank.map((f) => f.name).join(", ").slice(0, 80)}`);
    if (!files.some((f) => isVideo(f) && f.takenAt)) throw new Error("PARTNER_DONE_NEEDS_VIDEO");
    // 维修完成必须要有验收报告里对应的几项数据 (朱总 2026-12-28): a motor — insulation and the resistance between the terminals; balancing that was done — its figures
    const gaps = measureGaps(link.asset.type, input.measures, "PARTNER");
    if (gaps.length) throw new Error(`PARTNER_DONE_NEEDS_DATA:${gaps.join(",")}`);
  }
  const d = await desk();
  await prisma.subcontractMilestone.create({ data: { purchaseOrderId: po.id, assetId: link.assetId, stage, note: [input.note?.trim(), `— ${me.name} (${me.login})`].filter(Boolean).join(" "), attachments: files.length ? (files as unknown as Prisma.InputJsonValue) : undefined, ...(stage === "COMPLETED" && input.measures && Object.keys(input.measures).length ? { data: input.measures as Prisma.InputJsonValue } : {}), byId: d.id } });
  await audit(d.id, "PARTNER_PROGRESS", po.no, { by: me.login, machine: input.assetCode, stage, files: files.length });
  // 完成 now waits for the sales person's look at the evidence (checkPartnerEvidence) — the order moves on from there
  return { poNo: po.no, stage, ready: null as Awaited<ReturnType<typeof readyIfAllDone>> };
}

/**
 * 供应商验收由销售负责 (朱总 2026-12-22 "验收要销售负责"): the sales person of the order (or the MD) looks at the photos and
 * videos the partner handed in with 完成 and says OK — the machine counts as done and, when every machine is, the order
 * moves on (DNTH + IVTH as before) — or REDO with the reason: the partner sees it in the portal and reports 完成 again
 * with new evidence. Nothing is deleted; the verdict stands on the milestone with who and when.
 */
export async function checkPartnerEvidence(input: { orderNo: string; assetCode: string; ok: boolean; note?: string; actorCode: string;
  /** 我方验收 (朱总 2026-12-28): our own figures (they start from the partner's), how the machine came back, the parts taken out */ measures?: Measures; logistics?: Logistics; oldParts?: string[] }) {
  const actor = await prisma.employee.findUniqueOrThrow({ where: { code: input.actorCode } });
  const o = await prisma.serviceOrder.findUniqueOrThrow({ where: { no: input.orderNo }, select: { id: true, no: true, salesId: true, assigneeId: true, customer: { select: { salesId: true, siliconId: true } }, assets: { select: { assetId: true, asset: { select: { code: true, type: true } } } } } });
  const owns = o.salesId === actor.id || o.customer.salesId === actor.id || o.customer.siliconId === actor.id;
  if (!actor.active || !(hasRole(actor, "MD") || (hasRole(actor, "SALES") && owns) || (hasRole(actor, "ENGINEER") && o.assigneeId === actor.id))) throw new Error("NO_PERMISSION");
  const link = o.assets.find((a) => a.asset.code === input.assetCode);
  if (!link) throw new Error("PARTNER_MACHINE");
  const ms = await prisma.subcontractMilestone.findMany({ where: { purchaseOrder: { serviceOrderId: o.id, kind: "SUBCONTRACT", status: { not: "CANCELLED" } }, assetId: link.assetId }, orderBy: { at: "asc" }, include: { purchaseOrder: { select: { no: true } } } });
  const from = ms.map((m) => m.stage as string).lastIndexOf("SENT");
  const last = ms.slice(Math.max(from, 0)).filter((m) => m.stage === "COMPLETED").at(-1);
  if (!last) throw new Error("EVIDENCE_NOT_HANDED_IN");
  if (last.checkResult) throw new Error(`EVIDENCE_ALREADY_CHECKED:${last.checkResult}`);
  const note = input.note?.trim() || null;
  if (!input.ok && !note) throw new Error("EVIDENCE_REDO_NEEDS_REASON");
  // 我方验收: passing it is a signed record — the figures of this kind of machine, how it came back, who signs and when.
  // The acceptor's own account is the signature (their recorded signature prints where a paper shows it).
  const now = new Date();
  let checkData: Prisma.InputJsonValue | undefined;
  if (input.ok) {
    const gaps = [...measureGaps(link.asset.type, input.measures, "US"), ...logisticsGaps(input.logistics)];
    if (gaps.length) throw new Error(`ACCEPT_NEEDS:${gaps.join(",")}`);
    checkData = { measures: input.measures ?? {}, logistics: input.logistics ?? {}, oldParts: input.oldParts ?? [], signedBy: actor.code, signedName: actor.name, signedAt: now.toISOString() } as Prisma.InputJsonValue;
  }
  await prisma.subcontractMilestone.update({ where: { id: last.id }, data: { checkResult: input.ok ? "OK" : "REDO", checkedAt: now, checkedBy: actor.code, checkNote: note, ...(checkData ? { checkData } : {}) } });
  await audit(actor.id, input.ok ? "PARTNER_EVIDENCE_OK" : "PARTNER_EVIDENCE_REDO", last.purchaseOrder.no, { machine: input.assetCode, note, ...(input.ok ? { carrier: input.logistics?.carrier, oldParts: (input.oldParts ?? []).length } : {}) });
  // every machine accepted → they are back with us (the 外协返回 record writes itself from the acceptance), then the customer's papers
  let ibNo: string | null = null;
  if (input.ok) {
    const po = await prisma.purchaseOrder.findUniqueOrThrow({ where: { no: last.purchaseOrder.no }, include: PO_PICK });
    const there = po.serviceOrder!.assets.filter((a) => atPartner(stagesOf(po, a.assetId)));
    if (there.length && there.every((a) => evidenceState(po.milestones, a.assetId) === "OK")) ibNo = (await collectFromPartner({ poNo: po.no, actorCode: actor.code }).catch((e) => { console.warn(`[partner] collect ${po.no}: ${(e as Error).message.slice(0, 120)}`); return null; }))?.ibNo ?? null;
  }
  const ready = input.ok ? await readyIfAllDone(last.purchaseOrder.no) : null;
  return { poNo: last.purchaseOrder.no, result: input.ok ? "OK" as const : "REDO" as const, ready, ibNo };
}

/**
 * Every machine of the order the partner holds is 完成: each gets its repair on record (partner, scope, warranty — what
 * our retest used to write), the order waits for the customer, and the DNTH and the IVTH are written.
 */
export async function readyIfAllDone(poNo: string): Promise<{ dn: string | null; iv: string | null; notes: string[] } | null> {
  const po = await prisma.purchaseOrder.findUniqueOrThrow({ where: { no: poNo }, include: PO_PICK });
  const o = po.serviceOrder;
  if (!o || o.mode !== "PARTNER_REPAIR") return null;
  const all = await prisma.subcontractMilestone.findMany({ where: { purchaseOrder: { serviceOrderId: o.id } }, orderBy: { at: "asc" }, select: { assetId: true, stage: true } });
  const st = (id: string) => all.filter((m) => m.assetId === id).map((m) => m.stage);
  if (!o.assets.every((a) => partnerDone(st(a.assetId)))) return null;
  // 销售验收: a 完成 reported by the partner counts once sales has accepted its photos and videos (our own passed retest counts as before)
  const checks = await prisma.subcontractMilestone.findMany({ where: { purchaseOrder: { serviceOrderId: o.id } }, orderBy: { at: "asc" }, select: { assetId: true, stage: true, checkResult: true, at: true } });
  if (!o.assets.every((a) => { const c = cycleOf(st(a.assetId)); return c.lastIndexOf("RETEST_PASSED") > c.lastIndexOf("COMPLETED") || evidenceState(checks, a.assetId) === "OK"; })) return null;
  const d = await desk();
  if (o.status === "IN_PROGRESS") await prisma.$transaction(async (tx) => {
    for (const a of o.assets) {
      const report = po.milestones.filter((m) => m.assetId === a.assetId && m.stage === "COMPLETED").at(-1);
      await tx.assetEvent.create({ data: { assetId: a.assetId, type: "REPAIRED", actorId: d.id, serviceOrderId: o.id, sourceDocNo: po.no,
        summary: `合作维修 ${po.supplier.code ?? po.supplier.name} · ${po.no}${po.warrantyDays != null ? ` · warranty ${po.warrantyDays} d` : ""}`,
        payload: { partner: po.supplier.code, partnerName: po.supplier.name, purchaseOrder: po.no, scope: po.scope, warrantyDays: po.warrantyDays, partnerReport: report?.note, retest: "NOT_DONE", by: "system" } as Prisma.InputJsonValue, attachments: (report?.attachments ?? undefined) as Prisma.InputJsonValue | undefined } });
      if (a.asset.status !== "ACCEPTANCE" && canTransitionAsset(a.asset.status, "ACCEPTANCE")) await tx.asset.update({ where: { id: a.assetId }, data: { status: "ACCEPTANCE" } });
    }
    await (await import("@/server/slm")).progressOrder(tx, o, "ACCEPTANCE_PENDING", d.id, po.no);
  });
  return (await import("@/server/repair-start")).deliverAndInvoice(o.no, d.code);
}

/**
 * 已从合作伙伴取回: one tap by whoever collects (or the KAM). Every machine the partner has finished comes back on one
 * 外协返回 record (IBTH, written by the system with everything that went out) and is on its way to the customer.
 */
export async function collectFromPartner(input: { poNo: string; actorCode: string; serials?: string[] }) {
  const actor = await prisma.employee.findUniqueOrThrow({ where: { code: input.actorCode } });
  if (!hasRole(actor, "MD", "SALES", "ENGINEER", "PURCHASING")) throw new Error("NO_PERMISSION");
  const po = await prisma.purchaseOrder.findUniqueOrThrow({ where: { no: input.poNo }, include: PO_PICK });
  if (!po.serviceOrder || po.kind !== "SUBCONTRACT") throw new Error(`NOT_SUBCONTRACT_PO:${po.no}`);
  const there = po.serviceOrder.assets.filter((a) => atPartner(stagesOf(po, a.assetId)));
  if (!there.length) throw new Error(`COLLECT_NOTHING:${po.no}`);
  const notDone = there.filter((a) => !partnerDone(stagesOf(po, a.assetId)));
  if (notDone.length) throw new Error(`COLLECT_NOT_DONE:${notDone.map((a) => a.asset.code).join("、")}`);
  // 核对序列号: what the collector ticked must be exactly what is there
  if (input.serials) { const miss = there.filter((a) => !input.serials!.includes(a.asset.code)); if (miss.length) throw new Error(`COLLECT_CHECK_SERIAL:${miss.map((a) => `${a.asset.code} S/N ${a.asset.serialNumber ?? ""}`).join("、")}`); }
  const back = await (await import("@/server/srm")).returnFromPartner({ poNo: po.no, actorCode: actor.code, assetCodes: there.map((a) => a.asset.code), note: "collected for delivery (no form): everything that went out is taken back as listed" });
  for (const a of there) await prisma.assetEvent.create({ data: { assetId: a.assetId, type: "STATUS_CHANGED", actorId: actor.id, serviceOrderId: po.serviceOrder.id, sourceDocNo: back.no, summary: `已从合作伙伴取回，送货途中 · ${po.no}`, payload: { custody: "IN_TRANSIT", purchaseOrder: po.no, ibth: back.no } as Prisma.InputJsonValue } });
  await audit(actor.id, "PARTNER_COLLECTED", po.no, { ibth: back.no, machines: there.map((a) => a.asset.code) });
  return { ibNo: back.no, machines: there.map((a) => a.asset.code) };
}

/** 跟进记录: one sentence on the POTH, photos optional — by Sales / the KAM, purchasing or the MD. */
export async function addPoFollowUp(input: { poNo: string; actorCode: string; note: string; attachments?: Att[] }) {
  const actor = await prisma.employee.findUniqueOrThrow({ where: { code: input.actorCode } });
  if (!hasRole(actor, "MD", "SALES", "PURCHASING", "ENGINEER")) throw new Error("NO_PERMISSION");
  const note = input.note.trim();
  if (!note) throw new Error("FOLLOWUP_NEEDS_NOTE");
  const po = await prisma.purchaseOrder.findUniqueOrThrow({ where: { no: input.poNo }, select: { id: true, no: true, kind: true } });
  if (po.kind !== "SUBCONTRACT") throw new Error(`NOT_SUBCONTRACT_PO:${po.no}`);
  const row = await prisma.poFollowUp.create({ data: { purchaseOrderId: po.id, note: note.slice(0, 500), attachments: input.attachments?.length ? (input.attachments as unknown as Prisma.InputJsonValue) : undefined, byId: actor.id } });
  await audit(actor.id, "PO_FOLLOW_UP", po.no, { note: note.slice(0, 120) });
  return row;
}

/**
 * For the bell, once a day's worth: partner POTHs under way with no news today (no stage from the partner, no follow-up
 * of ours) — `quiet`; and those whose machines are all 完成 and still at the partner — `done` (arrange the trip).
 */
export async function partnerWatch(scope: Prisma.ServiceOrderWhereInput, today = new Date()) {
  const start = new Date(today); start.setHours(0, 0, 0, 0);
  const pos = await prisma.purchaseOrder.findMany({ where: { kind: "SUBCONTRACT", status: { in: ["SENT", "PARTIAL"] }, serviceOrder: { mode: "PARTNER_REPAIR", ...scope } }, take: 60,
    select: { no: true, approvedAt: true, createdAt: true, supplier: { select: { name: true } }, milestones: { orderBy: { at: "asc" }, select: { assetId: true, stage: true, at: true, createdAt: true, checkResult: true } }, followUps: { orderBy: { at: "desc" }, take: 1, select: { at: true } }, serviceOrder: { select: { no: true, assets: { select: { assetId: true } } } } } });
  const quiet: { no: string; who: string; days: number }[] = [], done: { no: string; who: string }[] = [], check: { no: string; who: string; order: string }[] = [];
  for (const po of pos) {
    const ids = po.serviceOrder?.assets.map((a) => a.assetId) ?? [];
    const st = (id: string) => po.milestones.filter((m) => m.assetId === id).map((m) => m.stage);
    const there = ids.filter((id) => atPartner(st(id)));
    if (!there.length) continue;
    // 销售验收: a 完成 that sales has not looked at yet → 请验收 (the order's partner page); sent back → the partner's turn again
    if (there.some((id) => evidenceState(po.milestones, id) === "WAITING")) check.push({ no: po.no, who: po.supplier.name, order: po.serviceOrder?.no ?? "" });
    if (there.every((id) => partnerDone(st(id)) && evidenceState(po.milestones, id) !== "REDO" && evidenceState(po.milestones, id) !== "WAITING")) { done.push({ no: po.no, who: po.supplier.name }); continue; }
    if (there.every((id) => partnerDone(st(id)) && evidenceState(po.milestones, id) === "WAITING")) continue; // nothing to chase: it waits for us
    const last = Math.max(0, ...po.milestones.filter((m) => m.stage !== "SENT").map((m) => m.createdAt.getTime()), ...(po.followUps[0] ? [po.followUps[0].at.getTime()] : []));
    const since = last || (po.approvedAt ?? po.createdAt).getTime(); // sent (approved) and nothing reported yet: counted from the sending
    if (since < start.getTime()) quiet.push({ no: po.no, who: po.supplier.name, days: Math.max(1, Math.floor((start.getTime() - since) / 86_400_000) + 1) });
  }
  return { quiet, done, check };
}
