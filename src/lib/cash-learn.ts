/**
 * 现金计划的学习 (朱总 2026-11-30 21:51: "付款的习惯你也要记住 … 通过后台的学习累积把它搞清楚，形成明确的现金计划").
 * Pure: from the payments that were made (the cash book), what comes back every month — to whom, on which day, how much.
 *
 * The cash book is typed by people: the same landlord is written three ways, and a month's rent is sometimes paid on
 * the 2nd and sometimes on the 30th. So nothing here trusts the payee's spelling:
 *   FIXED     the same amount under the same heading in at least four of the last six months (three, when it began
 *             lately), about once a month, and still paid in one of the last two — the rent, a lease. A payment that
 *             stopped is not planned, and a round sum that turns up now and then is not a fixed payment;
 *   PAYROLL   the month's wages together — what a month usually comes to, and the day the largest part is paid;
 *   TAX       what goes to the Revenue Department and the Social Security Office in a month, together;
 *   EVERYDAY  the rest of the running expenses in a month, together — one line, so the plan does not understate the month.
 * The day is the habit of the latest payments, not an average over the half-year: two month-ends in a row mean "the
 * last day of the month" even when the spring was paid on the 5th.
 */
export interface PaidRow { day: string; category: string; sub: string; payee: string; amount: number }
export type LearnKind = "FIXED" | "PAYROLL" | "TAX" | "EVERYDAY";
export interface Learned {
  /** stable across runs: what the row in the fixed payments is recognised by */
  key: string;
  kind: LearnKind; payee: string; purpose: string; amount: number; min?: number; max?: number;
  /** 1–31; 31 = the last day of the month */
  dayOfMonth: number;
  /** what it was learned from: the months it was paid in, with the day and the amount of each */
  months: string[]; days: number[]; amounts: number[];
}

const monthOf = (day: string) => day.slice(0, 7);
const dom = (day: string) => Number(day.slice(8, 10));
const lastDay = (month: string) => { const [y, m] = month.split("-").map(Number); return new Date(Date.UTC(y, m, 0)).getUTCDate(); };
const med = (xs: number[]) => { const s = [...xs].sort((a, b) => a - b), m = s.length >> 1; return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2; };
const r2 = (n: number) => Math.round(n * 100) / 100;

/** The day of the month a payment is made on, from its latest occurrences (oldest first). */
export function habitDay(days: string[]): number {
  const last = days.slice(-2);
  if (last.length === 2 && last.every((d) => dom(d) >= lastDay(monthOf(d)) - 1)) return 31;
  return Math.round(med(days.slice(-3).map(dom)));
}

const EXPENSE = new Set(["运营费用", "财务费用"]);

/** What the cash book says comes back every month, as it stands when `month` (YYYY-MM) is planned. */
export function learnPayments(all: PaidRow[], month: string): Learned[] {
  const rows = all.filter((r) => r.amount > 0 && /^\d{4}-\d{2}-\d{2}$/.test(r.day) && monthOf(r.day) < month).sort((a, b) => a.day.localeCompare(b.day));
  // the six latest months the book has something to say about (a month with a handful of lines was hardly kept)
  const count = new Map<string, number>();
  for (const r of rows) count.set(monthOf(r.day), (count.get(monthOf(r.day)) ?? 0) + 1);
  const window = [...count].filter(([, n]) => n >= 5).map(([m]) => m).sort().slice(-6);
  if (window.length < 3) return [];
  const recent = new Set(window.slice(-2)), inWin = new Set(window);
  const win = rows.filter((r) => inWin.has(monthOf(r.day)));
  const out: Learned[] = [], used = new Set<PaidRow>();

  // ── the same amount under the same heading, month after month
  const series = new Map<string, PaidRow[]>();
  for (const r of win) if (EXPENSE.has(r.category) && r.amount >= 1000) { const k = `${r.sub}|${Math.round(r.amount)}`; series.set(k, [...(series.get(k) ?? []), r]); }
  for (const [k, rs] of series) {
    const months = [...new Set(rs.map((r) => monthOf(r.day)))];
    // steady, not a coincidence of round sums: four of the six months — or three when it began lately and has not missed since —
    // still paid in one of the last two, and about once a month
    const at = months.map((m) => window.indexOf(m)).sort((a, b) => a - b);
    const sinceItBegan = months.length === 3 && at[2] - at[0] === 2 && at[2] >= window.length - 2; // three months running, up to now
    if (!(months.length >= 4 || sinceItBegan) || !months.some((m) => recent.has(m)) || rs.length > months.length + 1) continue;
    for (const r of rs) used.add(r);
    out.push({ key: `FIXED|${k}`, kind: "FIXED", payee: [...rs].reverse().find((r) => r.payee.trim())?.payee.trim() ?? rs[0].sub, purpose: rs[0].sub, amount: r2(rs[0].amount), dayOfMonth: habitDay(rs.map((r) => r.day)), months, days: rs.map((r) => dom(r.day)), amounts: rs.map((r) => r.amount) });
  }

  // ── what a month comes to, for the kinds of payment that are made every month but not in one sum
  const group = (kind: Exclude<LearnKind, "FIXED">, pick: (r: PaidRow) => boolean, dayOf: (monthRows: PaidRow[]) => string) => {
    const rs = win.filter((r) => pick(r) && !used.has(r));
    const byMonth = new Map<string, PaidRow[]>();
    for (const r of rs) byMonth.set(monthOf(r.day), [...(byMonth.get(monthOf(r.day)) ?? []), r]);
    const months = [...byMonth.keys()].sort();
    if (months.length < 3 || !months.some((m) => recent.has(m))) return;
    const totals = months.map((m) => r2(byMonth.get(m)!.reduce((s, r) => s + r.amount, 0)));
    const late = totals.slice(-3); // the latest three months say more about next month than the spring does
    out.push({ key: kind, kind, payee: "", purpose: "", amount: r2(med(late)), min: Math.min(...late), max: Math.max(...late), dayOfMonth: kind === "EVERYDAY" ? 15 : habitDay(months.map((m) => dayOf(byMonth.get(m)!))), months, days: months.map((m) => dom(dayOf(byMonth.get(m)!))), amounts: totals });
  };
  const largest = (rs: PaidRow[]) => [...rs].sort((a, b) => b.amount - a.amount || b.day.localeCompare(a.day))[0].day;
  group("PAYROLL", (r) => r.category === "运营成本" && r.sub === "工资", largest);
  group("TAX", (r) => r.category === "税金", largest);
  group("EVERYDAY", (r) => EXPENSE.has(r.category), largest);
  return out.sort((a, b) => a.dayOfMonth - b.dayOfMonth || b.amount - a.amount);
}
