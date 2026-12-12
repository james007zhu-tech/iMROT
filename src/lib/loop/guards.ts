/**
 * Outbound drafts are checked by words, not by a model. A hit blocks "copy and send"
 * and is not recorded as an AI failure. Keyword lists come from config.
 */

export const REJECT_REASON = {
  zh: "与岗位当前需求不完全匹配",
  en: "your profile does not fully match the current needs of the position",
  th: "คุณสมบัติยังไม่ตรงกับความต้องการของตำแหน่งในปัจจุบันทั้งหมด",
} as const;

const PRICE = /(?:฿|THB|CNY|USD|RMB|บาท|元)\s*[\d,]+(?:\.\d+)?|[\d,]{3,}(?:\.\d+)?/i;

export function rejectReasonOk(reason: string): boolean {
  const s = reason.trim();
  return s === REJECT_REASON.zh || s.toLowerCase() === REJECT_REASON.en || s === REJECT_REASON.th;
}

export interface GuardCtx {
  kind: "LOST_SUPPLIER" | "REJECT_CANDIDATE" | "APOLOGY" | "REPRICE";
  selfName?: string;
  otherNames?: string[];
  customerNames?: string[];
  pressure?: string[];
  personal?: string[];
  blame?: string[];
  /** The reason field of a rejection notice, which has to be the fixed sentence. */
  reasonField?: string;
}

function hit(text: string, words: string[]): string | null {
  const low = text.toLowerCase();
  for (const w of words) {
    const n = w.trim();
    if (n.length >= 2 && low.includes(n.toLowerCase())) return n;
  }
  return null;
}

/** `DRAFT_GUARD_HIT:<category>:<word>` or null when the draft may be copied. */
export function guardDraft(text: string, ctx: GuardCtx): string | null {
  if (ctx.kind === "LOST_SUPPLIER") {
    const others = (ctx.otherNames ?? []).filter((n) => n && n !== ctx.selfName);
    const name = hit(text, others);
    if (name) return `DRAFT_GUARD_HIT:SUPPLIER:${name}`;
    const price = text.match(PRICE);
    if (price) return `DRAFT_GUARD_HIT:PRICE:${price[0]}`;
    const customer = hit(text, ctx.customerNames ?? []);
    if (customer) return `DRAFT_GUARD_HIT:CUSTOMER:${customer}`;
    const pressure = hit(text, ctx.pressure ?? []);
    if (pressure) return `DRAFT_GUARD_HIT:PRESSURE:${pressure}`;
  }
  if (ctx.kind === "REJECT_CANDIDATE") {
    if (ctx.reasonField != null && !rejectReasonOk(ctx.reasonField)) return `DRAFT_GUARD_HIT:REASON:${ctx.reasonField.slice(0, 40)}`;
    const personal = hit(text, ctx.personal ?? []);
    if (personal) return `DRAFT_GUARD_HIT:PERSONAL:${personal}`;
  }
  if (ctx.kind === "APOLOGY") {
    const blame = hit(text, ctx.blame ?? []);
    if (blame) return `DRAFT_GUARD_HIT:BLAME:${blame}`;
  }
  return null;
}

/** A reply that names no date and uses a "still in process" phrase is not a promise to pay. */
const NON_PROMISE = ["在走流程", "再看看", "内部流程", "under review", "in process", "still processing", "กำลังดำเนินการ", "ขอดูก่อน", "รอดูก่อน"];

export function classifyReply(text: string): "PROMISE_DATE" | "NON_PROMISE" | "UNKNOWN" {
  const s = text.trim();
  if (!s) return "UNKNOWN";
  const date = s.match(/\d{4}-\d{2}-\d{2}/);
  if (date) return "PROMISE_DATE";
  const low = s.toLowerCase();
  if (NON_PROMISE.some((w) => low.includes(w.toLowerCase()))) return "NON_PROMISE";
  return "UNKNOWN";
}

export function promiseWriteBlock(text: string): "COL_REPLY_NOT_PROMISE" | null {
  return classifyReply(text) === "NON_PROMISE" ? "COL_REPLY_NOT_PROMISE" : null;
}
