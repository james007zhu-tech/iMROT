/**
 * DCiT OS numbering rules (decided 2026-11-02).
 *
 * Two tiers:
 *   Master data (low frequency, core):  <1 letter><country><YYMM><serial>, serial resets monthly
 *     A = asset    ATH2610 + 4 digits  → ATH26100001
 *     C = customer CTH2610 + 3 digits  → CTH2610001
 *     E = employee ETH2610 + 3 digits  → ETH2610001
 *   Business documents (high frequency):  <2 letters><country><YYMMDD><serial>, serial resets daily
 *     IN RP PM ER TI IV BL PF DN CN DB TF RT SC PV TR PR PO → 2-digit serial  → INTH26110201; QT → 3-digit (QTTH261102001); IB OB → 3-digit
 *     IB OB (stock movements)                                  → 3-digit serial  → OBTH261102001
 *
 * The country code is never chosen by the user: it is the country of the employee who creates the record
 * (ETH… → TH, EVN… → VN, ECN… → CN). Voided numbers are kept and never reused.
 *
 * This module is pure (no I/O). `allocateNumber` in ./numbering-db.ts wraps it with the DocSequence table.
 */

export const MASTER_PREFIXES = {
  A: { name: "asset", digits: 4 },
  C: { name: "customer", digits: 3 },
  E: { name: "employee (numbers issued before 2026-12-12)", digits: 3 },
  // 碳基员工 / 硅基员工 (朱总 2026-12-12): people are ECTH, AI staff are ESTH; the number is the year and three digits — ECTH26002
  EC: { name: "employee — carbon-based (a person)", digits: 3 },
  ES: { name: "employee — silicon-based (an AI)", digits: 3 },
  S: { name: "supplier", digits: 3 }, // STH2611001 — decided 2026-11-08, same tier as customers
} as const;

export const DOC_PREFIXES = {
  QT: { name: "quotation / service order", digits: 3 }, // 3 digits since 2026-11-08 (朱总): 99 a day was reachable in testing
  PR: { name: "purchase inquiry", digits: 2 },
  PO: { name: "purchase order", digits: 2 },
  IN: { name: "inspection", digits: 2 },
  RP: { name: "repair", digits: 2 },
  PM: { name: "preventive maintenance record", digits: 2 },
  ER: { name: "equipment receiving", digits: 2 },
  TI: { name: "tax invoice", digits: 2 },
  IV: { name: "invoice", digits: 2 },
  BL: { name: "monthly statement", digits: 2 },
  PF: { name: "proforma invoice", digits: 2 },
  IB: { name: "stock in", digits: 3 },
  OB: { name: "stock out", digits: 3 },
  DN: { name: "delivery note", digits: 2 },
  CN: { name: "credit note", digits: 2 },
  DB: { name: "debit note", digits: 2 },
  TF: { name: "spare transfer", digits: 2 },
  RT: { name: "return / send back", digits: 2 },
  SC: { name: "service contract", digits: 2 },
  PV: { name: "payment voucher", digits: 2 },
  WT: { name: "withholding tax certificate (50 ทวิ)", digits: 2 }, // MD 2026-11-17: issued with a payment that withholds tax
  TR: { name: "training", digits: 2 },
  RC: { name: "receipt", digits: 2 },
  EX: { name: "expense claim", digits: 2 }, // EXTH26111101 — 朱总 2026-11-11
} as const;

export type MasterPrefix = keyof typeof MASTER_PREFIXES;
export type DocPrefix = keyof typeof DOC_PREFIXES;
export type Prefix = MasterPrefix | DocPrefix;

export const COUNTRY_CODES = ["TH", "VN", "CN"] as const;
export type CountryCode = (typeof COUNTRY_CODES)[number];

const pad = (n: number, w: number) => String(n).padStart(w, "0");
const yy = (d: Date) => pad(d.getFullYear() % 100, 2);
const mm = (d: Date) => pad(d.getMonth() + 1, 2);
const dd = (d: Date) => pad(d.getDate(), 2);

export function isMasterPrefix(p: string): p is MasterPrefix {
  return p in MASTER_PREFIXES;
}
export function isDocPrefix(p: string): p is DocPrefix {
  return p in DOC_PREFIXES;
}

/** Period key for the DocSequence row: "2611" for master data, "261102" for documents. */
export function periodKey(prefix: Prefix, date: Date): string {
  if (prefix === "EC" || prefix === "ES") return yy(date); // employees count by the year: "不需要月份"
  return isMasterPrefix(prefix) ? `${yy(date)}${mm(date)}` : `${yy(date)}${mm(date)}${dd(date)}`;
}

export function serialDigits(prefix: Prefix): number {
  return isMasterPrefix(prefix) ? MASTER_PREFIXES[prefix].digits : DOC_PREFIXES[prefix].digits;
}

/**
 * An employee number: ECTH26002 (a person) / ESTH26001 (an AI) since 2026-12-12 — E, C or S, the country, the year, three
 * digits. The numbers issued before then (ETH2611001, ETH26002) are still read, so nothing that names one breaks.
 */
export const EMPLOYEE_CODE = /^E([CS]?)(TH|VN|CN)(\d{5,7})$/;
export type EmployeeKindCode = "CARBON" | "SILICON";
/** 碳基 / 硅基 as the number says it; an old ETH number says nothing (null). */
export function kindOfEmployeeCode(code: string): EmployeeKindCode | null {
  const k = EMPLOYEE_CODE.exec(code)?.[1];
  return k === "C" ? "CARBON" : k === "S" ? "SILICON" : null;
}
export const employeePrefix = (kind: EmployeeKindCode): "EC" | "ES" => (kind === "SILICON" ? "ES" : "EC");

/**
 * Country of everything an employee creates comes from their own code: ETH2610001 → TH. The accounts created for the
 * last test round carry the short form the MD gave them, ETH26002 … ETH26010 (2026-11-19 P0: every one of them failed
 * here with "Not a valid employee code"), so 5 to 7 digits are accepted.
 */
export function countryFromEmployeeCode(employeeCode: string): CountryCode {
  const m = EMPLOYEE_CODE.exec(employeeCode);
  if (!m) throw new Error(`Not a valid employee code: ${employeeCode}`);
  return m[2] as CountryCode;
}

/**
 * 税票编号 (朱总 2026-11-23: 「税票把前缀改掉，流水号接着来」): the old system numbered tax invoices UVID + YYMM + one serial
 * that ran on across the months (last one UVID2611207). Ours keep that shape under our own prefix and carry the serial
 * on: TITH2611208, TITH2611209 … TITH2612215. The serial is also the invoice's place in the book (เล่มที่ / เลขที่).
 * Three digits at least; it simply grows past 999.
 */
export const TAX_INVOICE_RUN = "RUN";
export function taxInvoiceNo(country: CountryCode, date: Date, serial: number): string {
  if (serial < 1) throw new Error(`Serial ${serial} out of range for TI${country}`);
  return `TI${country}${yy(date)}${mm(date)}${pad(serial, 3)}`;
}
/** The running serial inside a tax invoice number of the new shape; null for any other number. */
export const taxInvoiceSerial = (no: string): number | null => { const m = /^TI(?:TH|VN|CN)\d{4}(\d{3,})$/.exec(no); return m ? Number(m[1]) : null; };

/** Build the number for a given serial. Throws if the serial overflows the width. */
export function formatNumber(prefix: Prefix, country: CountryCode, date: Date, serial: number): string {
  const digits = serialDigits(prefix);
  if (serial < 1 || serial > 10 ** digits - 1) {
    throw new Error(`Serial ${serial} out of range for ${prefix}${country} (${digits} digits)`);
  }
  return `${prefix}${country}${periodKey(prefix, date)}${pad(serial, digits)}`;
}

export interface ParsedNumber {
  prefix: Prefix;
  country: CountryCode;
  period: string;
  serial: number;
  tier: "master" | "document";
}

/** Parse any DCiT number back into its parts; returns null when it does not match the rules. */
export function parseNumber(raw: string): ParsedNumber | null {
  const no = raw.replace(/^TEST-/, ""); // TEST 号段 parses as the number behind the mark
  const emp = /^(EC|ES)(TH|VN|CN)(\d{2})(\d{3})$/.exec(no);
  if (emp) return { prefix: emp[1] as MasterPrefix, country: emp[2] as CountryCode, period: emp[3], serial: Number(emp[4]), tier: "master" };
  const master = /^([ACES])(TH|VN|CN)(\d{4})(\d{3,4})$/.exec(no);
  if (master) {
    const prefix = master[1] as MasterPrefix;
    const digits = MASTER_PREFIXES[prefix].digits;
    if (master[4].length !== digits) return null;
    return { prefix, country: master[2] as CountryCode, period: master[3], serial: Number(master[4]), tier: "master" };
  }
  // 税票 since 2026-11-23: TITH + YYMM + a serial that never starts again (TITH2611208) — see taxInvoiceNo
  const ti = /^TI(TH|VN|CN)(\d{4})(\d{3})$/.exec(no);
  if (ti) return { prefix: "TI", country: ti[1] as CountryCode, period: ti[2], serial: Number(ti[3]), tier: "document" };
  const doc = /^([A-Z]{2})(TH|VN|CN)(\d{6})(\d{2,3})$/.exec(no);
  if (doc && isDocPrefix(doc[1])) {
    const prefix = doc[1];
    // QT moved from 2 to 3 digits on 2026-11-08: numbers issued before then stay valid.
    if (doc[4].length !== DOC_PREFIXES[prefix].digits && !(prefix === "QT" && doc[4].length === 2)) return null;
    return { prefix, country: doc[2] as CountryCode, period: doc[3], serial: Number(doc[4]), tier: "document" };
  }
  return null;
}

/** The number of the customer's own document is never rewritten — it is stored verbatim beside ours. */
export function keepCustomerRef(ref: string | null | undefined): string | null {
  const v = ref?.trim();
  return v ? v : null;
}

/**
 * 工资单 number (朱总 2026-11-11: "ESTH2611E002"): ES + country + pay month YYMM + E + the employee's own serial.
 * No counter: a person has one payslip a month, so the number follows from the month and the employee code.
 */
export function payslipNo(month: string, employeeCode: string): string {
  const m = /^E[CS]?(TH|VN|CN)\d{2,4}(\d{3})$/.exec(employeeCode); // ECTH26002 → E002; before 2026-12-12: ETH2611002 → E002, ETH26002 → E002
  if (!m || !/^\d{4}-\d{2}$/.test(month)) throw new Error(`Cannot number a payslip for ${employeeCode} ${month}`);
  return `ES${m[1]}${month.slice(2, 4)}${month.slice(5, 7)}E${m[2]}`;
}


/**
 * TEST 号段 (朱总 2026-11-15): until the system is live, everything that closes the money loop — tax invoice, invoice,
 * receipt, statement, credit and debit note — is numbered TEST-TITH…, from its own counter, so no real number is used
 * up and no test paper can be mistaken for a real one. Real numbers start when LIVE_NUMBERS=on is set in .env at launch.
 */
export const TEST_MARK = "TEST-";
export const MONEY_PREFIXES: readonly string[] = ["TI", "IV", "RC", "BL", "CN", "DB"];
export const liveNumbers = () => (process.env.LIVE_NUMBERS ?? "off").trim().toLowerCase() === "on";
export const isTestNo = (no: string) => no.startsWith(TEST_MARK);
/** The country inside one of our numbers, TEST- or not: TEST-TITH26111501 → TH. */
export const countryOfNo = (no: string) => no.replace(TEST_MARK, "").slice(2, 4);
