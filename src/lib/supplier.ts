/**
 * 供应商档案 — the rules found missing when purchasing filed real suppliers (朱总 2026-12-01).
 * Pure: what currency a country's supplier is paid in, whether a tax number can be right, e-mails one to a field,
 * when two suppliers are the same company, and the table that goes in and out in bulk.
 */
import { nameKey, thaiTaxIdOk } from "./intake";

/** The currency a supplier of this country is usually paid in — the default on a new file, never forced. */
export function currencyFor(country: string | undefined | null): string {
  const c = (country ?? "TH").toUpperCase();
  if (c === "TH") return "THB";
  if (c === "CN") return "CNY";
  if (c === "JP") return "JPY";
  if (["DE", "FR", "IT", "ES", "NL", "AT", "BE", "FI", "IE", "PT", "GR", "LU"].includes(c)) return "EUR";
  return "USD";
}
export const CURRENCIES = ["THB", "CNY", "USD", "EUR", "JPY"] as const;

const USCC = "0123456789ABCDEFGHJKLMNPQRTUWXY", USCC_W = [1, 3, 9, 27, 19, 26, 16, 17, 20, 29, 25, 13, 8, 24, 10, 30, 28];
/** China's unified social credit code (GB 32100-2015): 18 characters, the last one a check character. */
export function usccOk(v: string): boolean {
  const s = v.replace(/[\s-]/g, "").toUpperCase();
  if (s.length !== 18 || [...s].some((ch) => !USCC.includes(ch))) return false;
  const sum = USCC_W.reduce((a, w, i) => a + w * USCC.indexOf(s[i]), 0);
  return USCC[(31 - (sum % 31)) % 31] === s[17];
}

/** The country a tax number belongs to when nobody said: only what its own check proves. */
export function countryOfTaxId(taxId: string | undefined | null): "TH" | "CN" | null {
  const v = (taxId ?? "").replace(/[\s-]/g, "");
  return thaiTaxIdOk(v) ? "TH" : usccOk(v) ? "CN" : null;
}
/** Twelve digits → a Thai tax number with its check digit (for forms that make one up: tests, demos). */
export function thaiTaxIdFrom(twelve: string): string {
  let sum = 0;
  for (let i = 0; i < 12; i++) sum += Number(twelve[i]) * (13 - i);
  return twelve + String((11 - (sum % 11)) % 10);
}

const COUNTRY_WORDS: Record<string, string> = { thailand: "TH", "泰国": "TH", "ไทย": "TH", "ประเทศไทย": "TH", china: "CN", "中国": "CN", "จีน": "CN", japan: "JP", "日本": "JP", "ญี่ปุ่น": "JP", germany: "DE", "德国": "DE", usa: "US", "united states": "US", "美国": "US", taiwan: "TW", "台湾": "TW", korea: "KR", "韩国": "KR", singapore: "SG", "新加坡": "SG", malaysia: "MY", "马来西亚": "MY", vietnam: "VN", "越南": "VN", "hong kong": "HK", "香港": "HK", india: "IN", "印度": "IN", italy: "IT", "意大利": "IT" };
/** "TH", "Thailand", "泰国" → TH; null when it is no country this file knows. */
export function countryCodeOf(v: string | undefined | null): string | null {
  const s = (v ?? "").trim();
  if (!s) return null;
  if (/^[A-Za-z]{2}$/.test(s)) return s.toUpperCase();
  return COUNTRY_WORDS[s.toLowerCase()] ?? null;
}
/** The countries offered first on the form; any other two-letter code is kept as it is. */
export const COUNTRIES = ["TH", "CN", "JP", "TW", "KR", "SG", "MY", "VN", "HK", "IN", "DE", "IT", "US"] as const;

/** A link people can press: with its scheme, and nothing that is not a web address. */
export function webLink(v: string | undefined | null): string | null {
  const s = (v ?? "").trim();
  if (!s) return null;
  const u = /^https?:\/\//i.test(s) ? s : `https://${s}`;
  try { const x = new URL(u); return /\./.test(x.hostname) && !/\s/.test(s) ? u : null; } catch { return null; }
}

/** A code the page translates when the tax number cannot be right for the country; null when it can (or the country has no rule here). */
export function taxIdProblem(country: string | undefined | null, taxId: string | undefined | null): string | null {
  const v = (taxId ?? "").replace(/[\s-]/g, "");
  if (!v) return null;
  const c = (country ?? "TH").toUpperCase();
  if (c === "TH") return thaiTaxIdOk(v) ? null : "TAX_ID_NOT_THAI";
  if (c === "CN") return usccOk(v) ? null : "TAX_ID_NOT_USCC";
  return null;
}

const EMAIL = /^[^\s@;,]+@[^\s@;,]+\.[^\s@;,]{2,}$/;
export const emailOk = (v: string) => EMAIL.test(v.trim());
/** "a@x.com; b@x.com" typed into one field → the addresses one by one (what is not an address is returned in `bad`). */
export function splitEmails(v: string | undefined | null): { good: string[]; bad: string[] } {
  const parts = (v ?? "").split(/[;,\s，；、]+/).map((x) => x.trim()).filter(Boolean);
  return { good: [...new Set(parts.filter(emailOk).map((x) => x.toLowerCase()))], bad: parts.filter((x) => !emailOk(x)) };
}

export interface Contact { name?: string; role?: string; phone?: string; email?: string; line?: string }
export const CONTACT_ROWS = 4;
export const cleanContacts = (rows: Contact[]): Contact[] => rows.map((r) => Object.fromEntries(Object.entries(r).map(([k, v]) => [k, typeof v === "string" ? v.trim() : v]).filter(([, v]) => v)) as Contact).filter((r) => r.name || r.phone || r.email || r.line);

/** Two names are the same company when they are equal once the legal form, spaces and case are gone. */
export const sameSupplier = (a: string | undefined | null, b: string | undefined | null) => { const x = nameKey(a), y = nameKey(b); return x.length >= 2 && x === y; };

// ───────────── the table in and out ─────────────

export const COLUMNS = ["name", "nameLocal", "countryCode", "taxId", "branchCode", "contactName", "phone", "email", "lineId", "address", "city", "province", "postalCode", "currency", "paymentTerms", "leadTimeDays", "brands", "products", "platform", "website", "note"] as const;
export type Column = (typeof COLUMNS)[number];
/** Headings people actually type, in three languages → the column. */
const ALIAS: Record<string, Column> = {
  name: "name", "company": "name", "supplier": "name", "供应商": "name", "名称": "name", "公司名称": "name", "英文名称": "name", "ชื่อ": "name", "ชื่อบริษัท": "name",
  namelocal: "nameLocal", "中文名称": "nameLocal", "本地名称": "nameLocal", "泰文名称": "nameLocal", "ชื่อไทย": "nameLocal",
  countrycode: "countryCode", country: "countryCode", "国家": "countryCode", "ประเทศ": "countryCode",
  taxid: "taxId", "税号": "taxId", "tax id": "taxId", "เลขผู้เสียภาษี": "taxId", branchcode: "branchCode", "分支": "branchCode", "สาขา": "branchCode",
  contactname: "contactName", contact: "contactName", "联系人": "contactName", "ผู้ติดต่อ": "contactName",
  phone: "phone", tel: "phone", "电话": "phone", "手机": "phone", "โทร": "phone", "โทรศัพท์": "phone",
  email: "email", "e-mail": "email", "邮箱": "email", "อีเมล": "email", lineid: "lineId", line: "lineId",
  address: "address", "地址": "address", "ที่อยู่": "address", city: "city", "城市": "city", province: "province", "省": "province", "省份": "province", "จังหวัด": "province", postalcode: "postalCode", zip: "postalCode", "邮编": "postalCode", "รหัสไปรษณีย์": "postalCode",
  currency: "currency", "币种": "currency", "สกุลเงิน": "currency", paymentterms: "paymentTerms", "付款条件": "paymentTerms", "账期": "paymentTerms", leadtimedays: "leadTimeDays", "交期": "leadTimeDays", "交期天数": "leadTimeDays",
  brands: "brands", brand: "brands", "品牌": "brands", "ยี่ห้อ": "brands", products: "products", product: "products", "产品": "products", "主营": "products", "สินค้า": "products",
  platform: "platform", "平台": "platform", website: "website", url: "website", link: "website", "链接": "website", "店铺链接": "website", "网址": "website", note: "note", notes: "note", remark: "note", "备注": "note", "หมายเหตุ": "note",
};
/** Headings the export writes and the import has no use for. */
const IGNORED = new Set(["code", "sth", "编号", "no", "#", "ispartner", "contacts"]);
const headKey = (h: string) => h.trim().toLowerCase();
export const columnOf = (heading: string): Column | null => ALIAS[headKey(heading)] ?? ALIAS[headKey(heading).replace(/[\s_*:：（）()]+/g, "")] ?? null;

/** A table pasted from a spreadsheet (tabs) or saved as CSV (commas, quotes) → rows of cells. */
export function parseTable(text: string): string[][] {
  const src = text.replace(/^﻿/, "").replace(/\r\n?/g, "\n");
  const sep = (src.split("\n")[0] ?? "").includes("\t") ? "\t" : ",";
  const rows: string[][] = []; let row: string[] = [], cell = "", quoted = false;
  for (let i = 0; i < src.length; i++) {
    const ch = src[i];
    if (quoted) { if (ch === '"' && src[i + 1] === '"') { cell += '"'; i++; } else if (ch === '"') quoted = false; else cell += ch; }
    else if (ch === '"' && cell === "") quoted = true;
    else if (ch === sep) { row.push(cell.trim()); cell = ""; }
    else if (ch === "\n") { row.push(cell.trim()); rows.push(row); row = []; cell = ""; }
    else cell += ch;
  }
  if (cell || row.length) { row.push(cell.trim()); rows.push(row); }
  return rows.filter((r) => r.some((c) => c));
}

export type ImportRow = Partial<Record<Column, string>>;
/** The rows of a table by column; headings nobody knows are reported, not guessed. */
export function tableToRows(table: string[][]): { rows: ImportRow[]; unknown: string[] } {
  const [head, ...body] = table;
  if (!head) return { rows: [], unknown: [] };
  const cols = head.map(columnOf);
  return { rows: body.map((r) => Object.fromEntries(cols.map((c, i) => [c, r[i]]).filter(([c, v]) => c && v)) as ImportRow), unknown: head.filter((h, i) => h && !cols[i] && !IGNORED.has(headKey(h))) };
}

const cell = (v: unknown) => { const s = String(v ?? ""); return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s; };
export const toCsv = (rows: unknown[][]) => "﻿" + rows.map((r) => r.map(cell).join(",")).join("\r\n");
