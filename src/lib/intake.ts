/**
 * 一个入口 (朱总 2026-11-29 "不够智能" → 方案第 1、2 项): whatever is dropped into the home box is first READ as what it is
 * — a supplier's quote, a customer's PO, a bank slip, a signed delivery note, a nameplate … — and only then matched to
 * the system and proposed as one action for the person to confirm (src/server/intake.ts).
 *
 * This file is the part that needs no database: the question put to the model, the shape of its answer, and the checks
 * a reading must pass on its own — the arithmetic of the paper, the tax ID's check digit, two readings agreeing, codes
 * found in the PDF's own text. It imports nothing, so the same code runs in the app and in the test-set script
 * (scripts/dev/intake-read.mjs, on the machine that holds the test key).
 */

export const INTAKE_KINDS = ["COMPANY_PAPER", "SUPPLIER_QUOTE", "CUSTOMER_PO", "BANK_SLIP", "SIGNED_DELIVERY", "SIGNED_ACCEPTANCE", "NAMEPLATE", "SUPPLIER_DELIVERY", "ITEM_LIST", "REPAIR_LIST", "OTHER"] as const;
export type IntakeKind = (typeof INTAKE_KINDS)[number];

export interface Party { name?: string; nameLocal?: string; taxId?: string; branchCode?: string; address?: string; phone?: string; email?: string; contactName?: string }
export interface ReadLine { partNo?: string; description?: string; qty?: number; unit?: string; unitPrice?: number; amount?: number; /** ITEM_LIST: the customer's own code for the item, and its make */ customerCode?: string; brand?: string }
/** REPAIR_LIST: one machine a customer wants repaired, as their list names it. */
export interface ReadMachine { customerAssetNo?: string; equipmentType?: string; brand?: string; model?: string; serialNumber?: string; location?: string; fault?: string }
export interface Reading {
  /** which of the files handed over make up this document (0-based) */
  files: number[];
  kind: IntakeKind;
  confidence: number;
  summary: string;
  issuer?: Party;
  recipient?: Party;
  docNo?: string;
  docDate?: string;
  /** every document number printed on it other than its own: ours (QTTH…, PRTH…, POTH…, DNTH…, IVTH…, PFTH…, ATH…) and theirs */
  refs: string[];
  currency?: string;
  discount?: number;
  subtotal?: number;
  vatAmount?: number;
  total?: number;
  lines: ReadLine[];
  machines?: ReadMachine[];
  leadTimeDays?: number;
  paymentTerms?: string;
  validUntil?: string;
  payment?: { paidAt?: string; amount?: number; payerName?: string; payeeName?: string; bankRef?: string };
  signed?: { hasSignature?: boolean; signedBy?: string; signedAt?: string };
  nameplate?: { equipmentType?: string; brand?: string; series?: string; model?: string; serialNumber?: string; ratedPowerKw?: number; ratedVoltageV?: number; ratedCurrentA?: number };
  /** field paths the model itself is not sure of, e.g. "docNo", "lines.2.partNo", "issuer.taxId" */
  lowConfidence: string[];
  notes?: string;
}
export interface ReadResult { documents: Reading[]; /** the person's message asks for something other than filing these papers (translate, explain, compare …) */ otherRequest: boolean }

const S = { type: "string" }, N = { type: "number" };
const PARTY = { type: "object", properties: { name: { ...S, description: "legal name in Latin letters, exactly as printed" }, nameLocal: { ...S, description: "legal name in Thai or Chinese, exactly as printed" }, taxId: { ...S, description: "tax ID, digits only (Thai: 13 digits)" }, branchCode: { ...S, description: "branch number; 00000 = head office (สำนักงานใหญ่)" }, address: S, phone: S, email: S, contactName: { ...S, description: "the person named as contact / sales / buyer" } } };

export const READ_TOOL = {
  name: "report_documents",
  description: "Report what the files are, one entry per business document.",
  input_schema: {
    type: "object",
    required: ["documents", "otherRequest"],
    properties: {
      otherRequest: { type: "boolean", description: "true when the person's message asks for something other than registering these papers in the system (translate, summarise, explain, compare, draft a reply …)" },
      documents: {
        type: "array",
        items: {
          type: "object",
          required: ["files", "kind", "confidence", "summary", "refs", "lines", "lowConfidence"],
          properties: {
            files: { type: "array", items: N, description: "0-based indexes of the files that make up this document" },
            kind: { type: "string", enum: [...INTAKE_KINDS] },
            confidence: { ...N, description: "0..1 — how sure you are of the kind" },
            summary: { ...S, description: "one short line: what this is, from whom, for what" },
            issuer: { ...PARTY, description: "the company that issued the paper (for COMPANY_PAPER: the company the paper is about)" },
            recipient: { ...PARTY, description: "the company it is addressed to" },
            docNo: { ...S, description: "the paper's own number, character for character" },
            docDate: { ...S, description: "YYYY-MM-DD (Thai Buddhist year − 543)" },
            refs: { type: "array", items: S, description: "every other document number printed on the paper (quotation no., PO no., our reference, delivery note no. …), character for character" },
            currency: { ...S, description: "ISO code, e.g. THB, USD, CNY" },
            discount: { ...N, description: "total discount taken off the sum of the lines, if any" },
            subtotal: { ...N, description: "amount before VAT (after discount)" },
            vatAmount: N,
            total: { ...N, description: "grand total including VAT" },
            lines: { type: "array", description: "the printed line items in order; [] when the paper has none", items: { type: "object", properties: { partNo: { ...S, description: "part / model / order number of the item exactly as printed (the maker's number or the specification, not the customer's own item code)" }, description: S, qty: N, unit: S, unitPrice: N, amount: { ...N, description: "the line's printed amount" }, customerCode: { ...S, description: "ITEM_LIST only: the customer's own code for the item (material no., item code), character for character" }, brand: { ...S, description: "ITEM_LIST only: the make, when the list states it" } } } },
            machines: { type: "array", description: "REPAIR_LIST only: the machines listed, in order", items: { type: "object", properties: { customerAssetNo: { ...S, description: "the customer's own number for the machine (equipment no., asset tag), character for character" }, equipmentType: { type: "string", enum: ["VFD", "MOTOR", "PLC", "PANEL", "DRIVE_TRAIN", "SENSOR", "OTHER"] }, brand: S, model: { ...S, description: "model / type / order number as printed" }, serialNumber: { ...S, description: "the maker's serial number, only when the list prints one" }, location: { ...S, description: "where the machine is installed (line, area), as printed" }, fault: { ...S, description: "what the list says is wrong, in the list's own words" } } } },
            leadTimeDays: { ...N, description: "delivery time in days, when stated" },
            paymentTerms: S,
            validUntil: { ...S, description: "quote validity date YYYY-MM-DD" },
            payment: { type: "object", description: "BANK_SLIP only", properties: { paidAt: { ...S, description: "YYYY-MM-DD" }, amount: N, payerName: S, payeeName: S, bankRef: { ...S, description: "the bank's transaction reference, character for character" } } },
            signed: { type: "object", description: "signed papers only", properties: { hasSignature: { type: "boolean", description: "a handwritten signature or company stamp of the receiving party is on the paper" }, signedBy: { ...S, description: "the signer's name ONLY when it is written or printed legibly" }, signedAt: { ...S, description: "YYYY-MM-DD written next to the signature" } } },
            nameplate: { type: "object", description: "NAMEPLATE only", properties: { equipmentType: { type: "string", enum: ["VFD", "MOTOR", "PLC", "PANEL", "DRIVE_TRAIN", "SENSOR", "OTHER"], description: "what the plate is on. VFD = frequency converter / inverter / drive, also its power module or control unit, a servo drive, a soft starter; MOTOR = electric motor of any kind (induction, servo, gear motor) — the plate of the motor itself, not of the machine it drives; PLC = controller, CPU, I/O module, HMI panel; PANEL = a whole cabinet; DRIVE_TRAIN = gearbox, coupling, mechanical transmission only; SENSOR = encoder, sensor, transmitter; OTHER = none of these: a blower, fan, pump, compressor or other driven machine (its plate may also state the motor power)" }, brand: S, series: S, model: { ...S, description: "type / order code exactly as printed" }, serialNumber: { ...S, description: "the maker's serial number exactly as printed. Plates name it in many ways: S/N, Ser. No., Serial No., No., Fabr.-Nr., Masch.-Nr., 出厂编号, 产品编号, 制造编号, 机号, 编号, หมายเลขเครื่อง — a number stamped or handwritten into such a box counts. Not the model / type, not a standard (GB/T, IEC), not a date" }, ratedPowerKw: N, ratedVoltageV: N, ratedCurrentA: N } },
            lowConfidence: { type: "array", items: S, description: "paths of the fields you could not read with certainty: docNo, total, issuer.taxId, lines.0.partNo (0-based) …" },
            notes: { ...S, description: "what could not be read, or anything a person should check" },
          },
        },
      },
    },
  },
} as const;

/** Who "we" are on a paper: the legal entity the signed-in person works for. */
export interface Us { name: string; nameLocal?: string; taxId?: string; /** the language the person reads: summary and notes are written in it */ locale?: string }

export function readSystem(us: Us): string {
  return `You sort and read business papers for ${us.name}${us.nameLocal ? ` (${us.nameLocal})` : ""}${us.taxId ? `, tax ID ${us.taxId}` : ""} — "we". We repair and maintain industrial drives, motors and automation, and trade in such parts, in Thailand. Our own numbers look like QTTH… (quotation / order), PFTH… (proforma), PRTH… (our inquiry to a supplier), POTH… (our purchase order), DNTH… (our delivery note), IVTH… (our invoice), ATH… (a machine).

Decide what each paper is:
- COMPANY_PAPER — master data of ONE company other than us: company certificate (DBD หนังสือรับรอง), VAT registration ภ.พ.20, business card, bank book cover, company profile. Several such papers of the same company are ONE document.
- SUPPLIER_QUOTE — a quotation addressed to us by a supplier.
- CUSTOMER_PO — a purchase order / work order a customer issued to us.
- BANK_SLIP — a bank transfer slip, payment advice or remittance.
- SIGNED_DELIVERY — one of OUR delivery notes (DNTH…) carrying the customer's signature or stamp.
- SIGNED_ACCEPTANCE — OUR acceptance sheet or service report carrying the customer's signature.
- NAMEPLATE — a photo of a machine's rating plate.
- SUPPLIER_DELIVERY — a supplier's delivery note or goods invoice for things delivered to us.
- ITEM_LIST — a list or table of goods (parts, hardware, materials) with quantities that a customer wants prices for: a purchase requisition, a screenshot of their ERP or spreadsheet, a photographed list. It has no prices of ours and is not an order. Give every row in "lines" (partNo = the maker's part / model number or the specification; customerCode = the customer's own item code; brand when stated).
- REPAIR_LIST — a customer's list or system screenshot of machines to be repaired (drives, motors …), one machine a row. Give every row in "machines"; "lines" stays [].
- OTHER — anything else (a request for a price written as a letter with no item list, a fault report, a contract, a résumé, a screenshot of a chat …).

Rules. Copy numbers, codes, part numbers, serial numbers and names character for character; when a character cannot be read with certainty, still give your best reading and list the field in lowConfidence — never repair a code from memory of similar codes. Leave a field out when the paper does not state it; never compute a figure the paper does not print. Numbers without thousands separators or currency signs. Dates as YYYY-MM-DD; a Thai Buddhist year is the Christian year + 543. A tax ID is digits only. Unrelated papers are separate documents. Write "summary" and "notes" in ${us.locale === "th" ? "Thai" : us.locale === "en" ? "English" : "Chinese"}; put in notes only what a person must check or what could not be read — nothing when there is nothing. Answer only by calling the report_documents tool, once, with every document in it — no text before or after.`;
}

export interface InFile { name: string; mediaType: string; base64: string }
const IMAGE = ["image/jpeg", "image/png", "image/webp", "image/gif"];

/** The Messages API request for one reading. */
export function readingRequest(files: InFile[], text: string | undefined, us: Us): Record<string, unknown> {
  const content: unknown[] = [];
  files.forEach((f, i) => {
    content.push({ type: "text", text: `File ${i}: ${f.name}` });
    if (f.mediaType === "application/pdf") content.push({ type: "document", source: { type: "base64", media_type: "application/pdf", data: f.base64 } });
    else if (IMAGE.includes(f.mediaType)) content.push({ type: "image", source: { type: "base64", media_type: f.mediaType, data: f.base64 } });
    else if (f.mediaType.startsWith("text/") || /\.(txt|csv|eml|md)$/i.test(f.name)) content.push({ type: "text", text: Buffer.from(f.base64, "base64").toString("utf8").slice(0, 30000) });
    else content.push({ type: "text", text: "(a file of a type that cannot be read here — report it as OTHER)" });
  });
  content.push({ type: "text", text: text?.trim() ? `The person wrote with these files: ${text.trim().slice(0, 2000)}` : "The person handed these files over without a message." });
  // no forced tool_choice: the current models refuse it ("type tool and any are not supported for this model" — found with
  // the test key, 2026-11-30); the system text asks for the tool and toolInput() still takes a JSON answer given as text
  return { max_tokens: 6000, system: readSystem(us), tools: [READ_TOOL], messages: [{ role: "user", content }] };
}

const numOf = (v: unknown): number | undefined => { if (v == null || v === "") return undefined; const n = typeof v === "number" ? v : Number(String(v).replace(/[,\s]/g, "")); return Number.isFinite(n) ? n : undefined; };
const strOf = (v: unknown): string | undefined => { const s = v == null ? "" : String(v).trim(); return s && !/^(null|n\/a|none|-|unknown)$/i.test(s) ? s : undefined; };
const dateOf = (v: unknown): string | undefined => { const s = strOf(v); if (!s) return undefined; const m = /^(\d{4})-(\d{1,2})-(\d{1,2})/.exec(s); if (!m) return undefined; let y = Number(m[1]); if (y > 2400) y -= 543; return `${y}-${m[2].padStart(2, "0")}-${m[3].padStart(2, "0")}`; };
function partyOf(v: unknown): Party | undefined {
  if (!v || typeof v !== "object") return undefined;
  const p = v as Record<string, unknown>;
  const taxId = strOf(p.taxId)?.replace(/\D/g, "");
  const out: Party = { name: strOf(p.name), nameLocal: strOf(p.nameLocal), taxId: taxId || undefined, branchCode: strOf(p.branchCode)?.replace(/\D/g, "").padStart(5, "0").slice(-5), address: strOf(p.address), phone: strOf(p.phone), email: strOf(p.email), contactName: strOf(p.contactName) };
  return Object.values(out).some(Boolean) ? out : undefined;
}

/** The model's tool input, made safe: known kinds only, numbers as numbers, dates as dates, empty things gone. */
export function parseReading(input: unknown, fileCount: number): ReadResult {
  const raw = (input ?? {}) as { documents?: unknown; otherRequest?: unknown };
  const docs = Array.isArray(raw.documents) ? raw.documents : [];
  const documents: Reading[] = docs.filter((d) => d && typeof d === "object").map((d) => {
    const r = d as Record<string, unknown>;
    const kind = (INTAKE_KINDS as readonly string[]).includes(String(r.kind)) ? (String(r.kind) as IntakeKind) : "OTHER";
    const files = (Array.isArray(r.files) ? r.files : []).map(Number).filter((n) => Number.isInteger(n) && n >= 0 && n < fileCount);
    const lines = (Array.isArray(r.lines) ? r.lines : []).filter((l) => l && typeof l === "object").map((l) => { const x = l as Record<string, unknown>; return { partNo: strOf(x.partNo), description: strOf(x.description), qty: numOf(x.qty), unit: strOf(x.unit), unitPrice: numOf(x.unitPrice), amount: numOf(x.amount), customerCode: strOf(x.customerCode), brand: strOf(x.brand) }; }).filter((l) => l.partNo || l.description);
    const machines = (Array.isArray(r.machines) ? r.machines : []).filter((m) => m && typeof m === "object").map((m) => { const x = m as Record<string, unknown>; return { customerAssetNo: strOf(x.customerAssetNo), equipmentType: strOf(x.equipmentType), brand: strOf(x.brand), model: strOf(x.model), serialNumber: strOf(x.serialNumber), location: strOf(x.location), fault: strOf(x.fault) }; }).filter((m) => m.customerAssetNo || m.model || m.serialNumber);
    const pay = r.payment && typeof r.payment === "object" ? (r.payment as Record<string, unknown>) : null;
    const sg = r.signed && typeof r.signed === "object" ? (r.signed as Record<string, unknown>) : null;
    const np = r.nameplate && typeof r.nameplate === "object" ? (r.nameplate as Record<string, unknown>) : null;
    const conf = numOf(r.confidence);
    return {
      files: files.length ? [...new Set(files)] : fileCount === 1 ? [0] : [],
      kind, confidence: conf == null ? 0 : Math.max(0, Math.min(1, conf)), summary: strOf(r.summary) ?? "",
      issuer: partyOf(r.issuer), recipient: partyOf(r.recipient), docNo: strOf(r.docNo), docDate: dateOf(r.docDate),
      refs: [...new Set((Array.isArray(r.refs) ? r.refs : []).map(strOf).filter((x): x is string => !!x))],
      currency: strOf(r.currency)?.toUpperCase().replace(/^BAHT$|^฿$|^บาท$/, "THB"), discount: numOf(r.discount), subtotal: numOf(r.subtotal), vatAmount: numOf(r.vatAmount), total: numOf(r.total), lines, machines: machines.length ? machines : undefined,
      leadTimeDays: numOf(r.leadTimeDays), paymentTerms: strOf(r.paymentTerms), validUntil: dateOf(r.validUntil),
      payment: pay ? { paidAt: dateOf(pay.paidAt), amount: numOf(pay.amount), payerName: strOf(pay.payerName), payeeName: strOf(pay.payeeName), bankRef: strOf(pay.bankRef) } : undefined,
      signed: sg ? { hasSignature: sg.hasSignature === true, signedBy: strOf(sg.signedBy), signedAt: dateOf(sg.signedAt) } : undefined,
      nameplate: np ? { equipmentType: strOf(np.equipmentType), brand: strOf(np.brand), series: strOf(np.series), model: strOf(np.model), serialNumber: strOf(np.serialNumber), ratedPowerKw: numOf(np.ratedPowerKw), ratedVoltageV: numOf(np.ratedVoltageV), ratedCurrentA: numOf(np.ratedCurrentA) } : undefined,
      lowConfidence: (Array.isArray(r.lowConfidence) ? r.lowConfidence : []).map(strOf).filter((x): x is string => !!x),
      notes: strOf(r.notes),
    } satisfies Reading;
  });
  return { documents, otherRequest: raw.otherRequest === true };
}

/** The tool input out of a Messages API answer; a model that answered in text instead is taken at its JSON. */
export function toolInput(answer: unknown): unknown {
  const content = (answer as { content?: { type: string; name?: string; input?: unknown; text?: string }[] } | null)?.content ?? [];
  const hit = content.find((c) => c.type === "tool_use" && c.name === READ_TOOL.name);
  if (hit) return hit.input;
  const text = content.filter((c) => c.type === "text").map((c) => c.text ?? "").join("\n");
  const a = text.indexOf("{"), b = text.lastIndexOf("}");
  if (a >= 0 && b > a) { try { const j = JSON.parse(text.slice(a, b + 1)) as { documents?: unknown }; if (Array.isArray(j.documents)) return j; } catch { /* not JSON */ } }
  throw new Error("INTAKE_NO_READING");
}

// ───────────────────────── checks a reading must pass on its own ─────────────────────────

export type Level = "ok" | "warn" | "fail";
export interface Check { level: Level; code: string; p?: Record<string, string | number> }

const r2 = (n: number) => Math.round(n * 100) / 100;
const near = (a: number, b: number, tol = 0.05) => Math.abs(a - b) <= tol;
export const money = (n: number) => r2(n).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 });

/** Thai 13-digit tax ID: the last digit is (11 − Σ dᵢ × (14 − i), i = 1…12, mod 11) mod 10. */
export function thaiTaxIdOk(id: string): boolean {
  if (!/^\d{13}$/.test(id)) return false;
  let sum = 0;
  for (let i = 0; i < 12; i++) sum += Number(id[i]) * (13 - i);
  return (11 - (sum % 11)) % 10 === Number(id[12]);
}

/**
 * 算术 (方案第 2 项): quantity × unit price = line amount; the lines add up to the subtotal; VAT is 7 % of it; subtotal +
 * VAT = total. One line per finding; "ok" lines say what was verified so the person sees it was looked at.
 */
export function arithmetic(d: Reading): Check[] {
  const out: Check[] = [];
  const bad: number[] = [];
  let checked = 0;
  // tolerance per line: a unit price printed to the satang, times many pieces
  d.lines.forEach((l, i) => { if (l.qty != null && l.unitPrice != null && l.amount != null) { checked++; if (!near(r2(l.qty * l.unitPrice), l.amount, Math.max(0.05, Math.abs(l.qty) * 0.005))) bad.push(i + 1); } });
  if (bad.length) out.push({ level: "fail", code: "LINE_MATH", p: { lines: bad.join("、") } });
  else if (checked) out.push({ level: "ok", code: "LINE_MATH_OK", p: { n: checked } });
  const withAmount = d.lines.filter((l) => l.amount != null);
  if (d.subtotal != null && d.lines.length && withAmount.length === d.lines.length) {
    const sum = r2(withAmount.reduce((s, l) => s + l.amount!, 0) - (d.discount ?? 0));
    out.push(near(sum, d.subtotal) ? { level: "ok", code: "SUM_OK", p: { sum: money(sum) } } : { level: "fail", code: "SUM_MISMATCH", p: { sum: money(sum), printed: money(d.subtotal) } });
  }
  if (d.subtotal != null && d.vatAmount != null) {
    if (d.vatAmount === 0) out.push({ level: "warn", code: "VAT_ZERO" });
    else if (near(r2(d.subtotal * 0.07), d.vatAmount, 0.5)) out.push({ level: "ok", code: "VAT_OK" });
    else out.push({ level: "warn", code: "VAT_RATE", p: { rate: (Math.round((d.vatAmount / d.subtotal) * 1000) / 10).toString() } });
  }
  if (d.subtotal != null && d.total != null) {
    const want = r2(d.subtotal + (d.vatAmount ?? 0));
    if (!near(want, d.total)) out.push({ level: "fail", code: "TOTAL_MISMATCH", p: { sum: money(want), printed: money(d.total) } });
    else if (d.vatAmount != null) out.push({ level: "ok", code: "TOTAL_OK" });
  }
  return out;
}

/** A Thai company's tax ID is 13 digits with a check digit; anything else on a Thai paper is a misreading. */
export function taxIdCheck(p: Party | undefined, thai: boolean): Check | null {
  if (!p?.taxId) return null;
  if (thaiTaxIdOk(p.taxId)) return { level: "ok", code: "TAX_ID_OK" };
  if (thai || p.taxId.length === 13) return { level: "fail", code: "TAX_ID_BAD", p: { id: p.taxId } };
  return null;
}

const squash = (s: string) => s.toUpperCase().replace(/[^A-Z0-9]/g, "");
/** Part numbers compared the way people copy them: spaces, dashes and case do not count; one character off is "near". */
export function partMatch(a: string | undefined | null, b: string | undefined | null): "exact" | "near" | null {
  if (!a || !b) return null;
  const x = squash(a), y = squash(b);
  if (!x || !y) return null;
  if (x === y) return "exact";
  if (Math.min(x.length, y.length) < 6 || Math.abs(x.length - y.length) > 1) return null;
  // one edit apart: a dropped, added or swapped character
  let i = 0, j = 0, edits = 0;
  while (i < x.length && j < y.length) {
    if (x[i] === y[j]) { i++; j++; continue; }
    if (++edits > 1) return null;
    if (x.length > y.length) i++; else if (y.length > x.length) j++; else { i++; j++; }
  }
  return edits + (x.length - i) + (y.length - j) <= 1 ? "near" : null;
}

/** Company names compared without their legal form and punctuation. */
export function nameKey(s: string | undefined | null): string {
  return (s ?? "").toLowerCase()
    .replace(/\b(co\.?,?\s*ltd\.?|company\s+limited|limited|ltd\.?|pcl\.?|public\s+company|inc\.?|corp\.?|corporation|gmbh|llc|sdn\.?\s*bhd\.?|pte\.?)\b/g, " ")
    .replace(/บริษัท|จำกัด|มหาชน|ห้างหุ้นส่วน|有限责任公司|股份有限公司|有限公司|公司/g, " ")
    .replace(/[^a-z0-9฀-๿一-鿿]/g, "");
}

/** The values of a reading that are copied character for character, with their paths. */
function verbatim(d: Reading): [string, string][] {
  const out: [string, string | undefined][] = [["docNo", d.docNo], ["issuer.taxId", d.issuer?.taxId], ["recipient.taxId", d.recipient?.taxId], ["payment.bankRef", d.payment?.bankRef], ["nameplate.model", d.nameplate?.model], ["nameplate.serialNumber", d.nameplate?.serialNumber]];
  d.refs.forEach((r, i) => out.push([`refs.${i}`, r]));
  d.lines.forEach((l, i) => out.push([`lines.${i}.partNo`, l.partNo]));
  return out.filter((x): x is [string, string] => !!x[1]);
}
// a bank slip has one amount: some readings also repeat it as "total", which is not a second figure to compare
const amounts = (d: Reading): [string, number][] => ((d.kind === "BANK_SLIP" ? [["payment.amount", d.payment?.amount ?? d.total]] : [["subtotal", d.subtotal], ["vatAmount", d.vatAmount], ["total", d.total]]) as [string, number | undefined][]).concat(d.lines.flatMap((l, i) => [[`lines.${i}.unitPrice`, l.unitPrice], [`lines.${i}.qty`, l.qty]] as [string, number | undefined][])).filter((x): x is [string, number] => x[1] != null);

/**
 * 读两遍取一致 (方案第 2 项): the paths on which two independent readings of the same files differ. A scan or a photo has
 * no text of its own to check against, so the second reading is the check.
 */
export function disagreements(a: Reading, b: Reading | undefined): string[] {
  if (!b) return ["kind"];
  const out: string[] = [];
  if (a.kind !== b.kind) out.push("kind");
  const vb = new Map(verbatim(b)), nb = new Map(amounts(b));
  for (const [path, v] of verbatim(a)) { if (path.startsWith("refs.")) { if (!b.refs.some((r) => squash(r) === squash(v))) out.push(path); } else if (squash(vb.get(path) ?? "") !== squash(v)) out.push(path); }
  for (const [path, v] of amounts(a)) { const w = nb.get(path); if (w == null || !near(v, w, 0.005)) out.push(path); }
  if (a.lines.length !== b.lines.length) out.push("lines");
  if ((a.signed?.signedBy ?? "") !== (b.signed?.signedBy ?? "")) out.push("signed.signedBy");
  return out;
}

/** The paths whose value is not found in the PDF's own text layer (codes ignoring spacing; amounts as printed digits). */
export function notInText(d: Reading, text: string): string[] {
  const flat = squash(text);
  if (flat.length < 40) return []; // no usable text layer: nothing to check against
  const digits = text.replace(/[,\s]/g, "");
  const out: string[] = [];
  for (const [path, v] of verbatim(d)) if (squash(v).length >= 4 && !flat.includes(squash(v))) out.push(path);
  for (const [path, v] of amounts(d)) { if (path.endsWith(".qty")) continue; const s = r2(v).toFixed(2), short = s.replace(/\.?0+$/, ""); if (!digits.includes(s) && !(short.length >= 3 && digits.includes(short))) out.push(path); }
  return out;
}

/** Our own document numbers found in a piece of text (the person's message, a paper's references). */
export function ourNumbers(text: string): { type: string; no: string }[] {
  const out: { type: string; no: string }[] = [];
  for (const m of text.toUpperCase().matchAll(/\b(QT|PF|PR|PO|DN|IV|TI|RC|IB|OB|ER|IN|RP|A|ST|CT)(TH)[\s-]?(\d{6,12})\b/g)) out.push({ type: m[1], no: `${m[1]}${m[2]}${m[3]}` });
  return out.filter((x, i, a) => a.findIndex((y) => y.no === x.no) === i);
}
