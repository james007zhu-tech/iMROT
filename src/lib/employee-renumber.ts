/**
 * 碳基员工 ECTH / 硅基员工 ESTH (朱总 2026-12-12) — which new number each file gets. Pure, so it can be tested and shown
 * before anything is changed; src/server/employee-renumber.ts applies it.
 */
import { EMPLOYEE_CODE, employeePrefix, kindOfEmployeeCode, type EmployeeKindCode } from "./numbering";

export type Renumber = { id: string; name: string; from: string; to: string; kind: EmployeeKindCode; kept: boolean };
type Row = { id: string; code: string; name: string; kind: EmployeeKindCode };

/**
 * The new number of every file whose number does not yet say what it is. Pure: rows in, plan out.
 *  - 碳基: the year and the three digits the person already has — ETH26002 → ECTH26002, ETH2611001 → ECTH26001. Where two
 *    old numbers would land on the same new one (ETH2610001 and ETH2611001), the earlier keeps it and the later takes
 *    the lowest number of that year nobody has.
 *  - 硅基: numbered from 001 in each year, in the order of their old numbers — a series of their own.
 *  - a number already in the new form that matches its kind is not touched.
 */
export function planRenumber(rows: Row[], silicon: Set<string> = new Set(), reserved: string[] = []): Renumber[] {
  rows = rows.filter((r) => EMPLOYEE_CODE.test(r.code)); // anything that is not an employee number is left alone (see `unreadable`)
  const kindOf = (r: Row): EmployeeKindCode => (silicon.has(r.code) ? "SILICON" : r.kind);
  const used = new Map<string, Set<number>>(); // "ECTH26" → serials taken
  const take = (key: string, n: number) => { const s = used.get(key) ?? new Set<number>(); s.add(n); used.set(key, s); };
  const free = (key: string, want?: number) => { const s = used.get(key) ?? new Set<number>(); if (want && want <= 999 && !s.has(want)) return want; let n = 1; while (s.has(n)) n++; if (n > 999) throw new Error(`RENUMBER_FULL:${key}`); return n; };
  const parts = (code: string) => { const m = EMPLOYEE_CODE.exec(code); if (!m) throw new Error(`RENUMBER_BAD_CODE:${code}`); return { country: m[2], yy: m[3].slice(0, 2), serial: Number(m[3].slice(-3)), long: m[3].length > 5 }; };
  const settled = (r: Row) => { const k = kindOfEmployeeCode(r.code); return k !== null && k === kindOf(r) && parts(r.code).long === false; };
  // a number that was once somebody's (a file that changed kind) is never given to anyone again
  for (const c of reserved) { const m = /^(EC|ES)(TH|VN|CN)(\d{2})(\d{3})$/.exec(c); if (m) take(`${m[1]}${m[2]}${m[3]}`, Number(m[4])); }
  for (const r of rows) if (settled(r)) { const p = parts(r.code); take(`${employeePrefix(kindOf(r))}${p.country}${p.yy}`, p.serial); }
  const todo = rows.filter((r) => !settled(r)).sort((a, b) => { const A = parts(a.code), B = parts(b.code); return Number(A.long) - Number(B.long) || a.code.localeCompare(b.code); }); // the short numbers people already go by first
  const out: Renumber[] = [];
  for (const r of todo) {
    const p = parts(r.code), kind = kindOf(r), key = `${employeePrefix(kind)}${p.country}${p.yy}`;
    const n = kind === "SILICON" ? free(key) : free(key, p.serial);
    take(key, n);
    out.push({ id: r.id, name: r.name, from: r.code, to: `${key}${String(n).padStart(3, "0")}`, kind, kept: kind === "CARBON" && n === p.serial });
  }
  return out.sort((a, b) => a.to.localeCompare(b.to));
}
/** Files whose number is not an employee number at all — never produced by the system; listed so that somebody looks. */
export const unreadable = (rows: { code: string; name: string }[]) => rows.filter((r) => !EMPLOYEE_CODE.test(r.code));
