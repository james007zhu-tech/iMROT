/**
 * The MD's morning note: choices and counts. Amounts and phone numbers stay on the
 * page behind the link; the channel text does not carry them (DG1, Q3).
 */
import { bkkDate, bkkMinutes, hm, isWorkday, onOrNextWorkday } from "./calendar";
import type { CalendarOpts } from "./calendar";
import type { DecisionRow } from "./types";

export interface DigestModel {
  date: string;
  decisions: { id: string; question: string; options: string; recommended: string }[];
  exceptions: number;
  overdue30: number;
  overdue60: number;
  reworkOpen: number;
  closedYesterday: number;
  review: boolean;
}

export function reviewInDigest(today: string, opts: CalendarOpts): boolean {
  const fifth = `${today.slice(0, 7)}-05`;
  if (today < fifth) return false;
  const when = isWorkday(fifth, opts) ? fifth : onOrNextWorkday(fifth, opts);
  return today === when;
}

export function digestShouldSend(now: Date, lastSentDate: string | null, opts: CalendarOpts, digestTime: string): { send: boolean; merged: boolean } {
  const today = bkkDate(now);
  if (!isWorkday(today, opts)) return { send: false, merged: false };
  if (bkkMinutes(now) < hm(digestTime)) return { send: false, merged: false };
  if (lastSentDate === today) return { send: false, merged: false };
  const merged = !!lastSentDate && gapHasRest(lastSentDate, today, opts);
  return { send: true, merged };
}

function gapHasRest(from: string, to: string, opts: CalendarOpts): boolean {
  let d = from;
  while (d < to) {
    d = nextDay(d);
    if (d < to && !isWorkday(d, opts)) return true;
  }
  return false;
}

function nextDay(iso: string): string {
  const [y, m, day] = iso.split("-").map(Number);
  return new Date(Date.UTC(y, m - 1, day + 1)).toISOString().slice(0, 10);
}

/** Channel text: questions, options, counts. No amounts, no phone numbers. */
export function channelText(d: DigestModel): string {
  const lines = [
    `decisions ${d.decisions.length}`,
    `exceptions ${d.exceptions}`,
    `overdue30 ${d.overdue30}`,
    `overdue60 ${d.overdue60}`,
    `rework ${d.reworkOpen}`,
    `closed ${d.closedYesterday}`,
  ];
  for (const x of d.decisions) lines.push(`${x.question} | ${x.options} | ${x.recommended}`);
  if (d.review) lines.push("review");
  return lines.join("\n");
}

export function digestHasRawDetail(text: string): boolean {
  if (/\+?\d[\d\s-]{8,}\d/.test(text)) return true;
  if (/(?:THB|CNY|USD|฿|บาท)\s*[\d,]+/i.test(text)) return true;
  return false;
}

/** AI may phrase the sentence. It may not introduce a count we did not pass. */
export function acceptSummary(template: string, ai: string | null | undefined, counts: number[]): string {
  if (!ai?.trim()) return template;
  const nums = ai.match(/\d+/g)?.map(Number) ?? [];
  if (nums.some((n) => !counts.includes(n))) return template;
  return ai.trim();
}

export function decisionQuestions(rows: DecisionRow[]): DigestModel["decisions"] {
  return rows.filter((r) => r.status === "OPEN").map((r) => ({
    id: r.id,
    question: (r.question ?? "").replace(/[\d,]+\.\d{2}/g, "").replace(/(?:THB|CNY|USD)\s*[\d,]+/gi, "").trim(),
    options: "A,B,C,D",
    recommended: r.recommendedOption ?? "",
  }));
}
