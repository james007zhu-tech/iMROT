/**
 * 客户拒绝报价 (朱总 2026-11-09, mockup docs/mockups/quote-decline-v0.1.html). Pure rules shared by the server, the pages
 * and the tests:
 *  - only orders with machines (维修 / 合作维修 / 维保) are declined; a trade quote that is turned down is simply cancelled;
 *  - the inspection fee is what Sales writes per machine, before VAT; it may be 0 (流程简化 §10 Q3) — then nothing is invoiced;
 *  - the order closes once the machine is back with the customer (a signed DNTH, when an ERTH took it into our workshop)
 *    and the fee is invoiced (TITH) or waived;
 *  - undo (the customer changes their mind) only while no DNTH or TITH has been issued after the decline.
 */
import { localIso } from "./dates";
import { quoteJustCancels } from "./modes";

export const DECLINE_REASONS = ["PRICE", "REPLACE", "LEAD_TIME", "SELF", "OTHER"] as const;
export type DeclineReason = (typeof DECLINE_REASONS)[number];

export type DeclineFee = { assetCode: string; amount: number };

export function feeTotal(fees: DeclineFee[] | null | undefined): number {
  return Math.round((fees ?? []).reduce((s, f) => s + (Number(f.amount) || 0), 0) * 100) / 100;
}

/** Why this order cannot be declined now, or null. */
export function declineBlocker(o: { mode: string; status: string }): string | null {
  if (quoteJustCancels(o.mode)) return "TRADE_QUOTE_CANCEL";
  if (o.status !== "QUOTE_PENDING") return "DECLINE_NEEDS_QUOTE_PENDING";
  return null;
}

/**
 * Validates the decline form (流程简化 §5.3, 朱总 2026-12-19: 只在钱和法律上拦): a reason is all it needs. The customer's
 * reply is kept when there is one; the inspection fee is what Sales writes per machine and may be 0 — nothing is
 * invoiced then, and no reason is asked.
 */
export function declineInputError(d: { reason?: string; attachments?: number; waived?: boolean; waivedReason?: string; fees: DeclineFee[]; assetCodes?: string[] }): string | null {
  if (!d.reason || !DECLINE_REASONS.includes(d.reason as DeclineReason)) return "DECLINE_REASON_REQUIRED";
  for (const f of d.fees) if (!(Number(f.amount) >= 0)) return `FEE_INVALID:${f.assetCode}`;
  return null;
}

/** Where the machine stands once it has gone back unrepaired — Sales says which when declining. */
export const AFTER_RETURN = ["WAIT_PICKUP", "IN_SERVICE"] as const;
export type AfterReturn = (typeof AFTER_RETURN)[number];

export interface DeclineShape {
  status: string;
  feeDue: boolean; /// a fee was charged (not waived)
  invoiced: boolean; /// a valid (not voided) TITH exists
  returnNeeded: boolean; /// an ERTH took the machine into our workshop
  returnSigned: boolean; /// a DNTH of this order is signed
  returnIssued: boolean; /// a DNTH was issued (signed or not)
}

/** What still stands between a declined order and closing it. Empty = may close. */
export function declineCloseBlockers(o: DeclineShape): string[] {
  const out: string[] = [];
  if (o.returnNeeded && !o.returnSigned) out.push("RETURN_DNTH");
  if (o.feeDue && !o.invoiced) out.push("FEE_TITH");
  return out;
}

/** Undo only before anything went to the customer. */
export function undoDeclineBlocker(o: DeclineShape): string | null {
  if (o.status !== "DECLINED") return "NOT_DECLINED";
  if (o.returnIssued || o.invoiced) return "DECLINE_DOCS_ISSUED";
  return null;
}

/** The tax-invoice line for one machine's inspection fee: Thai first (mandatory on a Thai tax invoice), English below. */
export function feeLineText(machine: { brand?: string; model?: string; serial?: string; code: string }): { descriptionLocal: string; descriptionEn: string } {
  const what = [[machine.brand, machine.model].filter(Boolean).join(" "), machine.serial ? `S/N ${machine.serial}` : machine.code].filter(Boolean).join(" ");
  return { descriptionLocal: `ค่าตรวจเช็คและวิเคราะห์อาการเสีย — ${what}`, descriptionEn: `Inspection & diagnosis fee — ${what}` };
}

/** Printed on the return DNTH: the machine line and the remark. */
export const RETURN_UNREPAIRED = "ส่งคืนโดยไม่ได้ซ่อม\nReturned unrepaired";
/** A repaired machine going back to the customer on the delivery note, when no line of the order names it as goods. */
export const RETURN_REPAIRED = "ส่งคืนเครื่องที่ซ่อมแล้ว\nRepaired machine returned";
export function returnRemark(toldAt: Date): string {
  const d = localIso(toldAt)!.slice(0, 10);
  return `ส่งคืนโดยไม่ได้ซ่อม ลูกค้าไม่อนุมัติใบเสนอราคา (${d}) อุปกรณ์อยู่ในสภาพเดียวกับที่รับไว้\nReturned unrepaired: quotation not approved (${d}); equipment in the condition received.`;
}
