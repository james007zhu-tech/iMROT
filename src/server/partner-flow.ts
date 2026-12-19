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
import type { Prisma } from "@prisma/client";
import { prisma } from "@/lib/db";
import { hasRole } from "@/lib/caps";
import { audit } from "@/server/audit";
import { MANUAL_STAGES, type PartnerStageKind } from "@/lib/srm";
import { canTransitionAsset } from "@/lib/lifecycle";

type Att = { name: string; url: string; kind?: string };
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
  return true;
}

const PO_PICK = { serviceOrder: { include: { assets: { include: { asset: true } } } }, supplier: true, milestones: { orderBy: { at: "asc" as const } } };
const stagesOf = (po: { milestones: { assetId: string | null; stage: string }[] }, assetId: string) => po.milestones.filter((m) => m.assetId === assetId).map((m) => m.stage);

/**
 * The partner's own progress line, from the portal. `inquiryNo` is the PRTH the partner knows the job by. 完成 needs
 * the test report or the video (a file, or a link). When the last machine is 完成 the order is made ready.
 */
export async function partnerProgress(me: { login: string; name: string; supplierId: string }, inquiryNo: string, input: { assetCode: string; stage: string; note?: string; files?: Att[]; link?: string }) {
  const inq = await prisma.purchaseInquiry.findFirst({ where: { no: inquiryNo, supplierId: me.supplierId, kind: "SUBCONTRACT" }, select: { id: true } });
  const po = inq ? await prisma.purchaseOrder.findFirst({ where: { inquiryId: inq.id, supplierId: me.supplierId, kind: "SUBCONTRACT", status: { in: ["SENT", "PARTIAL"] } }, include: PO_PICK }) : null;
  if (!po || !po.serviceOrder) throw new Error("PARTNER_NO_ORDER");
  const stage = input.stage as PartnerStageKind;
  if (!MANUAL_STAGES.includes(stage)) throw new Error("PARTNER_STAGE");
  const link = po.serviceOrder.assets.find((a) => a.asset.code === input.assetCode);
  if (!link || !atPartner(stagesOf(po, link.assetId))) throw new Error("PARTNER_MACHINE");
  if (partnerDone(stagesOf(po, link.assetId))) throw new Error("PARTNER_ALREADY_DONE");
  const url = input.link?.trim(), files = [...(input.files ?? []), ...(url && /^https?:\/\/\S+$/i.test(url) ? [{ name: "video link", url, kind: "LINK" }] : [])];
  if (stage === "COMPLETED" && !files.length) throw new Error("PARTNER_DONE_NEEDS_REPORT");
  const d = await desk();
  await prisma.subcontractMilestone.create({ data: { purchaseOrderId: po.id, assetId: link.assetId, stage, note: [input.note?.trim(), `— ${me.name} (${me.login})`].filter(Boolean).join(" "), attachments: files.length ? (files as unknown as Prisma.InputJsonValue) : undefined, byId: d.id } });
  await audit(d.id, "PARTNER_PROGRESS", po.no, { by: me.login, machine: input.assetCode, stage, files: files.length });
  const ready = stage === "COMPLETED" ? await readyIfAllDone(po.no) : null;
  return { poNo: po.no, stage, ready };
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
    select: { no: true, approvedAt: true, createdAt: true, supplier: { select: { name: true } }, milestones: { orderBy: { at: "asc" }, select: { assetId: true, stage: true, at: true, createdAt: true } }, followUps: { orderBy: { at: "desc" }, take: 1, select: { at: true } }, serviceOrder: { select: { no: true, assets: { select: { assetId: true } } } } } });
  const quiet: { no: string; who: string; days: number }[] = [], done: { no: string; who: string }[] = [];
  for (const po of pos) {
    const ids = po.serviceOrder?.assets.map((a) => a.assetId) ?? [];
    const st = (id: string) => po.milestones.filter((m) => m.assetId === id).map((m) => m.stage);
    const there = ids.filter((id) => atPartner(st(id)));
    if (!there.length) continue;
    if (there.every((id) => partnerDone(st(id)))) { done.push({ no: po.no, who: po.supplier.name }); continue; }
    const last = Math.max(0, ...po.milestones.filter((m) => m.stage !== "SENT").map((m) => m.createdAt.getTime()), ...(po.followUps[0] ? [po.followUps[0].at.getTime()] : []));
    const since = last || (po.approvedAt ?? po.createdAt).getTime(); // sent (approved) and nothing reported yet: counted from the sending
    if (since < start.getTime()) quiet.push({ no: po.no, who: po.supplier.name, days: Math.max(1, Math.floor((start.getTime() - since) / 86_400_000) + 1) });
  }
  return { quiet, done };
}
