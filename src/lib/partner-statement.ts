/**
 * 月度对账 (朱总 2026-12-24: "每月5日前按每一台自动对账，发给双方签字") — the calendar rules, nothing of the database.
 * A period is a Bangkok month, written "YYYY-MM". The statement of a month is written from the 1st of the next one and
 * must be with both sides before the 5th.
 */
const BKK = 7 * 60 * 60 * 1000;
/** The Bangkok month a moment falls in. */
export const periodOf = (d: Date): string => new Date(d.getTime() + BKK).toISOString().slice(0, 7);
/** The month before the one `today` is in — the one whose statement is due now. */
export function lastPeriod(today: Date): string {
  const [y, m] = periodOf(today).split("-").map(Number);
  return m === 1 ? `${y - 1}-12` : `${y}-${String(m - 1).padStart(2, "0")}`;
}
export const periodOk = (p: string) => /^\d{4}-(0[1-9]|1[0-2])$/.test(p);
/** The first moment after the period (Bangkok midnight of the next 1st). */
export function periodEnd(period: string): Date {
  const [y, m] = period.split("-").map(Number);
  return new Date(Date.UTC(m === 12 ? y + 1 : y, m === 12 ? 0 : m, 1) - BKK);
}
/** Both signatures are wanted before the 5th of the month after (Bangkok). */
export const signBy = (period: string): Date => new Date(periodEnd(period).getTime() + 4 * 24 * 60 * 60 * 1000);
export type StatementLine = { assetCode: string; serial: string; description: string; scope: string; poNo: string; prNo: string | null; doneAt: string; amount: number; /** no price could be read for this machine: the two sides settle it before signing */ unpriced?: boolean };
export type StatementState = "TO_SIGN" | "DISPUTED" | "PARTNER_SIGNED" | "SIGNED";
export const statementState = (s: { partnerSignedAt: Date | null; ourSignedAt: Date | null; disputedAt: Date | null }): StatementState =>
  s.partnerSignedAt && s.ourSignedAt ? "SIGNED" : s.disputedAt && !s.partnerSignedAt ? "DISPUTED" : s.partnerSignedAt ? "PARTNER_SIGNED" : "TO_SIGN";
