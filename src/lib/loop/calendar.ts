/**
 * Work calendar for reminders. Bangkok has no daylight-saving, so UTC+7 is exact.
 * A workday is a configured weekday that is not in the holiday set. Saturday and Sunday
 * are rest days by default (the acceptance case); the overtime module still treats only
 * Sunday as rest — that difference is a config key, not a hard-coded second calendar.
 */

export interface CalendarOpts {
  /** ISO weekdays that count: 1 = Monday … 7 = Sunday. */
  workweek?: number[];
  holidays?: Iterable<string>;
  workStart?: string;
  workEnd?: string;
}

const BKK = 7 * 60 * 60 * 1000;

export function bkkDate(d: Date): string {
  const s = new Date(d.getTime() + BKK);
  const y = s.getUTCFullYear(), m = s.getUTCMonth() + 1, day = s.getUTCDate();
  return `${y}-${String(m).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
}

export function bkkMinutes(d: Date): number {
  const s = new Date(d.getTime() + BKK);
  return s.getUTCHours() * 60 + s.getUTCMinutes();
}

export function isoWeekday(dateIso: string): number {
  const [y, m, d] = dateIso.split("-").map(Number);
  const js = new Date(Date.UTC(y, m - 1, d)).getUTCDay();
  return js === 0 ? 7 : js;
}

export function hm(t: string): number {
  const [h, m] = t.split(":").map(Number);
  return h * 60 + (m || 0);
}

function holSet(opts: CalendarOpts): Set<string> {
  return opts.holidays instanceof Set ? opts.holidays : new Set(opts.holidays ?? []);
}

export function isWorkday(dateIso: string, opts: CalendarOpts = {}): boolean {
  const week = new Set(opts.workweek ?? [1, 2, 3, 4, 5]);
  if (!week.has(isoWeekday(dateIso))) return false;
  return !holSet(opts).has(dateIso);
}

export function addCalendarDays(dateIso: string, n: number): string {
  const [y, m, d] = dateIso.split("-").map(Number);
  return new Date(Date.UTC(y, m - 1, d + n)).toISOString().slice(0, 10);
}

export function calendarDaysBetween(a: string, b: string): number {
  const [ay, am, ad] = a.split("-").map(Number);
  const [by, bm, bd] = b.split("-").map(Number);
  return Math.round((Date.UTC(by, bm - 1, bd) - Date.UTC(ay, am - 1, ad)) / 86_400_000);
}

/** The n-th workday after dateIso (negative walks backward). n = 0 stays put. */
export function addWorkdays(dateIso: string, n: number, opts: CalendarOpts = {}): string {
  if (n === 0) return dateIso;
  const step = n > 0 ? 1 : -1;
  let left = Math.abs(n);
  let cur = dateIso;
  let guard = 0;
  while (left > 0 && guard++ < 4000) {
    cur = addCalendarDays(cur, step);
    if (isWorkday(cur, opts)) left--;
  }
  return cur;
}

/** Workdays strictly after `a` up to and including `b`. Negative when b is before a. */
export function workdaysBetween(a: string, b: string, opts: CalendarOpts = {}): number {
  if (a === b) return 0;
  const sign = a < b ? 1 : -1;
  let n = 0;
  let cur = a;
  let guard = 0;
  while (cur !== b && guard++ < 4000) {
    cur = addCalendarDays(cur, sign);
    if (isWorkday(cur, opts)) n += sign;
  }
  return n;
}

/** A Bangkok wall time as a UTC instant. */
export function atBkk(dateIso: string, hhmm: string): Date {
  const [h, m] = hhmm.split(":").map(Number);
  const [y, mo, d] = dateIso.split("-").map(Number);
  return new Date(Date.UTC(y, mo - 1, d, h - 7, m, 0));
}

export function isWorkTime(now: Date, opts: CalendarOpts = {}): boolean {
  const date = bkkDate(now);
  if (!isWorkday(date, opts)) return false;
  const mins = bkkMinutes(now);
  return mins >= hm(opts.workStart ?? "08:30") && mins < hm(opts.workEnd ?? "17:30");
}

/** Next 08:30 on a workday. During the working day this is the following workday, not "now". */
export function nextWorkStart(now: Date, opts: CalendarOpts = {}): Date {
  const start = opts.workStart ?? "08:30";
  const date = bkkDate(now);
  if (isWorkday(date, opts) && bkkMinutes(now) < hm(start)) return atBkk(date, start);
  let n = addCalendarDays(date, 1);
  let guard = 0;
  while (!isWorkday(n, opts) && guard++ < 400) n = addCalendarDays(n, 1);
  return atBkk(n, start);
}

export function onOrNextWorkday(dateIso: string, opts: CalendarOpts = {}): string {
  let cur = dateIso;
  let guard = 0;
  while (!isWorkday(cur, opts) && guard++ < 400) cur = addCalendarDays(cur, 1);
  return cur;
}

export function endOfWorkday(dateIso: string, opts: CalendarOpts = {}): Date {
  return atBkk(dateIso, opts.workEnd ?? "17:30");
}

/** Minutes inside the work window between two instants (lunch is not taken out; the window is the config). */
export function workMinutesBetween(a: Date, b: Date, opts: CalendarOpts = {}): number {
  if (b.getTime() <= a.getTime()) return 0;
  let total = 0;
  let day = bkkDate(a);
  const last = bkkDate(b);
  let guard = 0;
  while (day <= last && guard++ < 4000) {
    if (isWorkday(day, opts)) {
      const open = atBkk(day, opts.workStart ?? "08:30").getTime();
      const close = atBkk(day, opts.workEnd ?? "17:30").getTime();
      const from = Math.max(a.getTime(), open);
      const to = Math.min(b.getTime(), close);
      if (to > from) total += (to - from) / 60_000;
    }
    if (day === last) break;
    day = addCalendarDays(day, 1);
  }
  return total;
}
