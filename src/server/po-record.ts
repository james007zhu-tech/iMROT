/**
 * PO 留痕 (朱总 2026-12-30, from the 硅基员工's list: "盖章 PO 被 MARGIN_APPROVAL_REQUIRED / QUOTE_COST_MISSING / REPLACE_UNANSWERED
 * 拦死 … 需允许先挂 PO 原件/交期留痕，已确认单支持补录正式 PO 号"). Putting the customer's PO on file and starting the work were one
 * step (`confirmCustomerPo`), so every gate on the start also kept the PO itself out of the system. They are two things:
 *
 *  - `recordCustomerPo` puts the PO on file — its number verbatim, the original, when it arrived, the delivery date it asks
 *    for — on any order that is not closed. It **starts nothing and passes no gate**: the cost on every line, the MD's
 *    margin approval and the 替换 question stand exactly as before, and the answer says which of them still stand
 *    between this PO and the work (`blockedBy`).
 *  - On an order already confirmed (the customer said yes without a PO, or the formal PO came later) the same call is
 *    the 补录: the number and the original are added, the order stays where it is.
 *
 * Nothing is overwritten silently: a number that replaces another keeps the old one in the audit log.
 */
import type { Prisma } from "@prisma/client";
import { prisma } from "@/lib/db";
import { can } from "@/lib/caps";
import { quoteMayGoOut } from "@/lib/margin";
import { isTradeMode } from "@/lib/modes";
import { keepCustomerRef } from "@/lib/numbering";
import { actorWith } from "@/server/guard";
import { mayOpenOrder } from "@/server/scope";

type Att = { name: string; url: string; kind: string };
const BEFORE_YES = ["RECEIVED", "ASSIGNED", "DIAGNOSING", "QUOTE_PENDING"];

/** What still stands between a PO on file and the start of the work — the gates of `confirmCustomerPo`, read without passing them. */
export async function poBlocks(o: { id: string; status: string; mode: string; marginApproval: string | null; replacesEquipment: boolean | null; quoteSentAt: Date | null }): Promise<string[]> {
  if (!BEFORE_YES.includes(o.status)) return [];
  const out: string[] = [];
  if (o.status !== "QUOTE_PENDING" || !o.quoteSentAt) out.push("QUOTE_NOT_SENT");
  if (o.marginApproval === "NO_COST") out.push("QUOTE_COST_MISSING");
  else if (!quoteMayGoOut(o.marginApproval as never)) out.push("MARGIN_APPROVAL_REQUIRED");
  if (o.mode !== "PARTNER_REPAIR") {
    const pending = await prisma.quoteLine.findMany({ where: { serviceOrderId: o.id, unitCost: null, qty: { gt: 0 }, unitPrice: { gt: 0 } }, select: { lineNo: true }, orderBy: { lineNo: "asc" } });
    if (pending.length) out.push(`QUOTE_COST_PENDING:${pending.map((l) => l.lineNo).join("、")}`);
  }
  if (isTradeMode(o.mode)) {
    if (o.replacesEquipment == null) out.push("REPLACE_UNANSWERED");
    else if (o.replacesEquipment) { const gaps = await (await import("@/server/replacement")).replacementGaps(o.id); if (gaps.length) out.push(`REPLACE_MISSING:${gaps.join("、")}`); }
  }
  return out;
}

export interface PoOnFile { no: string; status: string; confirmed: boolean; customerRef: string | null; receivedAt: Date | null; dueOn: Date | null; files: Att[]; blockedBy: string[] }
/** The PO as it is on file for an order. */
export async function poOnFile(no: string): Promise<PoOnFile | null> {
  const o = await prisma.serviceOrder.findUnique({ where: { no }, select: { id: true, no: true, status: true, mode: true, marginApproval: true, replacesEquipment: true, quoteSentAt: true, customerRef: true, poReceivedAt: true, poDueOn: true, attachments: true } });
  if (!o) return null;
  return { no: o.no, status: o.status, confirmed: !BEFORE_YES.includes(o.status), customerRef: o.customerRef, receivedAt: o.poReceivedAt, dueOn: o.poDueOn, files: ((o.attachments as Att[] | null) ?? []).filter((a) => a.kind === "PO"), blockedBy: await poBlocks(o) };
}

/**
 * Put the customer's PO on file (before the customer's yes is confirmed) or add the formal PO to a confirmed order (补录).
 * MD and Sales, on the orders they may open. At least the number or one file. The work is not started; no gate is passed.
 */
export async function recordCustomerPo(input: { no: string; actorCode: string; customerRef?: string; dueOn?: string; attachments?: { name: string; url: string }[]; note?: string }): Promise<PoOnFile & { recorded: "ON_FILE" | "SUPPLEMENTED"; replaced?: string }> {
  const actor = await actorWith(input.actorCode, can.confirmPo);
  const no = input.no.trim().toUpperCase();
  const o = await prisma.serviceOrder.findUnique({ where: { no }, select: { id: true, no: true, status: true, customerRef: true, poReceivedAt: true, attachments: true } });
  if (!o) throw new Error(`ORDER_NOT_FOUND:${no}`);
  if (!(await mayOpenOrder(actor, o.id))) throw new Error("NO_PERMISSION");
  if (["CLOSED", "CANCELLED"].includes(o.status)) throw new Error(`ORDER_CLOSED:${o.no}`);
  const ref = keepCustomerRef(input.customerRef) ?? null;
  const files: Att[] = (input.attachments ?? []).filter((a) => a?.url && a?.name).map((a) => ({ name: String(a.name).slice(0, 200), url: String(a.url), kind: "PO" }));
  if (!ref && !files.length) throw new Error("PO_NUMBER_OR_FILE_REQUIRED");
  let dueOn: Date | undefined;
  if (input.dueOn?.trim()) { if (!/^\d{4}-\d{2}-\d{2}$/.test(input.dueOn.trim())) throw new Error(`PO_DUE_DATE_BAD:${input.dueOn}`); dueOn = new Date(`${input.dueOn.trim()}T00:00:00+07:00`); if (Number.isNaN(dueOn.getTime())) throw new Error(`PO_DUE_DATE_BAD:${input.dueOn}`); }
  const had = (o.attachments as Att[] | null) ?? [];
  const added = files.filter((f) => !had.some((h) => h.url === f.url));
  const supplemented = !BEFORE_YES.includes(o.status);
  const replaced = ref && o.customerRef && o.customerRef !== ref ? o.customerRef : undefined;
  await prisma.$transaction([
    prisma.serviceOrder.update({ where: { id: o.id }, data: { ...(ref ? { customerRef: ref } : {}), ...(dueOn ? { poDueOn: dueOn } : {}), poReceivedAt: o.poReceivedAt ?? new Date(), ...(added.length ? { attachments: [...had, ...added] as unknown as Prisma.InputJsonValue } : {}) } }),
    prisma.auditLog.create({ data: { actorId: actor.id, action: supplemented ? "PO_SUPPLEMENTED" : "PO_ON_FILE", target: o.no, detail: { customerRef: ref, ...(replaced ? { before: replaced } : {}), dueOn: input.dueOn?.trim() || undefined, files: added.map((f) => f.name), note: input.note?.slice(0, 500) } as Prisma.InputJsonValue } }),
  ]);
  const now = (await poOnFile(o.no))!;
  return { ...now, recorded: supplemented ? "SUPPLEMENTED" : "ON_FILE", ...(replaced ? { replaced } : {}) };
}
