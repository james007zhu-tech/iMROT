/**
 * 帐目明细 — the rules that need no database (朱总 2026-12-14). The book keeps the columns of the old 泰国公司明细账 so
 * finance writes the way it always did; what the old sheet called 收支类型 "支出-泰铢" is direction + currency here.
 */
export const LEDGER_CATEGORIES = ["主营业务收入", "其他收入", "内部资金流转", "实收资本", "运营成本", "运营费用", "财务费用", "税金", "固定资产"] as const;
export const REIMBURSE = ["NO", "NEEDED", "DONE"] as const;
export type Direction = "IN" | "OUT";

/** The categories whose money the system already books from its own papers — a line here may be the same money twice. */
export const BOOKED_ELSEWHERE: Record<string, string> = { 主营业务收入: "RECEIPT", 运营成本: "SUPPLIER_PAYMENT" };

const CCY: Record<string, string> = { 泰铢: "THB", 人民币: "CNY", 美元: "USD", 欧元: "EUR", 日元: "JPY", THB: "THB", CNY: "CNY", RMB: "CNY", USD: "USD", EUR: "EUR", JPY: "JPY", บาท: "THB" };

/** "收入-泰铢" → IN THB; "支出" → OUT; "income" / "รายรับ" → IN. */
export function readType(text: string): { direction: Direction | null; currency: string | null } {
  const t = text.trim();
  const direction: Direction | null = /^(收入|收|in|income|รายรับ|รับ)/i.test(t) ? "IN" : /^(支出|支|付|out|expense|รายจ่าย|จ่าย)/i.test(t) ? "OUT" : null;
  const tail = t.split(/[-–·\s/]+/).slice(1).join("");
  return { direction, currency: CCY[tail] ?? CCY[tail.toUpperCase()] ?? null };
}

export function readReimburse(text: string): (typeof REIMBURSE)[number] {
  const t = text.trim();
  if (/已报销|done/i.test(t)) return "DONE";
  if (/需要报销|未报销|needed|yes/i.test(t)) return "NEEDED";
  return "NO";
}

/** A day as people type it in a sheet: 2026-12-01, 2026/12/1, 1/12/2026 (day first), 1/12/2569 (Buddhist year), or an Excel day number. */
export function readDay(text: string): string | null {
  const t = text.trim();
  if (!t) return null;
  if (/^\d{5}$/.test(t)) { const d = new Date(Date.UTC(1899, 11, 30) + Number(t) * 86_400_000); return d.toISOString().slice(0, 10); }
  let m = /^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})/.exec(t);
  let y: number, mo: number, d: number;
  if (m) { y = +m[1]; mo = +m[2]; d = +m[3]; }
  else if ((m = /^(\d{1,2})[-/.](\d{1,2})[-/.](\d{4})/.exec(t))) { d = +m[1]; mo = +m[2]; y = +m[3]; }
  else return null;
  if (y > 2400) y -= 543;
  if (mo < 1 || mo > 12 || d < 1 || d > 31) return null;
  const iso = `${y}-${String(mo).padStart(2, "0")}-${String(d).padStart(2, "0")}`;
  return Number.isNaN(new Date(`${iso}T00:00:00Z`).getTime()) ? null : iso;
}

export const readAmount = (text: string) => { const n = Number(String(text ?? "").replace(/[,\s฿¥$]/g, "")); return Number.isFinite(n) ? Math.round(Math.abs(n) * 100) / 100 : NaN; };

/** The heading of a pasted column → the field it fills (Chinese, English or Thai, as the old sheet and people name them). */
const COLUMNS: [RegExp, string][] = [
  [/^(日期|date|วันที่)/i, "day"], [/收支类型|^type|ประเภทรายการ/i, "type"], [/收支账户|账户|account|บัญชี/i, "account"],
  [/^孙类别/, "item"], [/子类别|sub/i, "sub"], [/^类别|category|หมวด/i, "category"], [/金额|amount|จำนวนเงิน/i, "amount"],
  [/对方|payee|คู่ค้า|ผู้รับ/i, "payee"], [/明细|detail|รายละเอียด/i, "detail"], [/发票|凭证|voucher|invoice|เลขที่/i, "voucherNo"],
  [/经办|handled|ผู้ดำเนินการ/i, "handledBy"], [/报销|reimburse|เบิก/i, "reimburse"], [/备注|remark|note|หมายเหตุ/i, "note"], [/币种|currency|สกุล/i, "currency"],
];
export function columnOf(heading: string): string | null {
  const h = heading.trim();
  return COLUMNS.find(([re]) => re.test(h))?.[1] ?? null;
}

/** Split a pasted sheet (tab-separated from Excel, or CSV) into rows of cells. */
export function cells(text: string): string[][] {
  const lines = text.replace(/\r\n?/g, "\n").split("\n").filter((l) => l.trim());
  const tab = lines.some((l) => l.includes("\t"));
  return lines.map((l) => (tab ? l.split("\t") : csvLine(l)).map((c) => c.trim()));
}
function csvLine(line: string): string[] {
  const out: string[] = []; let cur = "", q = false;
  for (let i = 0; i < line.length; i++) {
    const c = line[i];
    if (q) { if (c === '"' && line[i + 1] === '"') { cur += '"'; i++; } else if (c === '"') q = false; else cur += c; }
    else if (c === '"') q = true; else if (c === ",") { out.push(cur); cur = ""; } else cur += c;
  }
  out.push(cur);
  return out;
}

/** The currency an account of ours is kept in ("BOC-THB-1234" → THB); cash may be any. */
export const accountCurrency = (accountId: string) => { const c = /^[^-]+-([A-Z]{3})-/.exec(accountId)?.[1] ?? null; return c === "RMB" ? "CNY" : c; }; // the bank details say RMB
