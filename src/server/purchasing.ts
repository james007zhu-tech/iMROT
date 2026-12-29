/**
 * SCM purchasing (流程图 2026-11-07): INTH needs parts → PRTH inquiry → supplier quotes compared → costs flow back
 * into the QTTH (margin) → customer signs → POTH → goods arrive on an IBTH against the POTH.
 * PRTH and POTH can also be raised on their own (stock replenishment, parts sale) — serviceOrderNo is optional.
 */
import { isMango } from "@/lib/agent";
import { mangoActor } from "@/server/mango";
import { assertNotSettled } from "./job-cost";
import { convertAmount, fxFields, rateForNew } from "@/server/fx";
import { randomBytes } from "node:crypto";
import { actorWith } from "@/server/guard";
import { can, hasRole } from "@/lib/caps";

const audit = (actorId: string, action: string, target: string, detail?: object) => prisma.auditLog.create({ data: { actorId, action, target, detail: detail as Prisma.InputJsonValue } });
import { z } from "zod";
import { prisma } from "@/lib/db";
import { allocateNumber } from "@/lib/numbering-db";
import { totals, round2 } from "@/lib/money";
import { assertNotLocked } from "@/server/slm";
import { recomputeMargin, partnerCostByAsset } from "@/server/slm-docs";
import { paymentTermsText } from "@/lib/srm";
import { findPart, normPartNo, recordStockDoc, resolveParts, createPart } from "@/server/scm";
import { Prisma } from "@prisma/client";
import { nameKey } from "@/lib/intake";
import { COLUMNS, cleanContacts, countryCodeOf, countryOfTaxId, currencyFor, emailOk, parseTable, sameSupplier, splitEmails, tableToRows, taxIdProblem, toCsv, webLink, type Contact } from "@/lib/supplier";

const Att = z.object({ name: z.string(), url: z.string(), kind: z.string().optional() });

// ───────────── suppliers ─────────────
const ContactZ = z.object({ name: z.string().optional(), role: z.string().optional(), phone: z.string().optional(), email: z.string().optional(), line: z.string().optional() });
export const SupplierInput = z.object({
  name: z.string().trim().min(1), nameLocal: z.string().optional(), taxId: z.string().optional(), branchCode: z.string().optional(),
  contactName: z.string().optional(), phone: z.string().optional(), email: z.string().optional(), address: z.string().optional(),
  /** left out = the country's own currency (a Chinese supplier is not paid in baht by default) */
  currency: z.string().optional(), paymentTerms: z.string().optional(), leadTimeDays: z.number().int().min(0).optional(),
  // 采购建档实测 (朱总 2026-12-01)
  countryCode: z.string().optional(), note: z.string().optional(), lineId: z.string().optional(), brands: z.string().optional(), products: z.string().optional(),
  platform: z.string().optional(), website: z.string().optional(), city: z.string().optional(), province: z.string().optional(), postalCode: z.string().optional(),
  contacts: z.array(ContactZ).optional(),
  /** the person has seen the supplier of the same name and says this is another company */
  allowSameName: z.boolean().optional(),
});
type SupplierData = z.infer<typeof SupplierInput>;
const TEXT = ["nameLocal", "branchCode", "contactName", "phone", "address", "paymentTerms", "note", "lineId", "brands", "products", "platform", "city", "province", "postalCode"] as const;

/** Suppliers already on file under the same company name (legal form, spaces and case do not count). */
export async function sameNameSuppliers(names: (string | undefined | null)[], exceptId?: string) {
  const all = await prisma.supplier.findMany({ where: exceptId ? { id: { not: exceptId } } : {}, orderBy: { code: "asc" }, select: { id: true, code: true, name: true, nameLocal: true } });
  const mine = names.filter(Boolean);
  return all.filter((x) => mine.some((n) => sameSupplier(n, x.name) || sameSupplier(n, x.nameLocal)));
}

/**
 * What goes on the supplier's file, checked the same way whoever writes it (the form, the import, a quote, the assistant):
 * the country decides the currency when none is given; a tax number must pass its country's check; e-mails are one to a
 * field (several typed together become further contacts); the link is one a person can press.
 */
function supplierFile(d: SupplierData, before?: { taxId: string | null; countryCode: string; currency: string }) {
  const squashed = d.taxId?.replace(/[\s-]/g, "") || undefined;
  const said = d.countryCode ? countryCodeOf(d.countryCode) : null;
  if (d.countryCode && !said) throw new Error(`COUNTRY_UNKNOWN:${d.countryCode}`);
  const country = said ?? before?.countryCode ?? countryOfTaxId(squashed) ?? "TH";
  const taxId = country === "TH" || country === "CN" ? squashed?.toUpperCase() : d.taxId?.trim() || undefined;
  // a country nobody stated is checked only when the number has that country's shape (the rule of the intake)
  if (taxId && (taxId !== before?.taxId || country !== before?.countryCode) && (said || before || /^\d{13}$/.test(taxId))) { const bad = taxIdProblem(country, taxId); if (bad) throw new Error(`${bad}:${taxId}`); }
  const mails = splitEmails(d.email);
  const people = cleanContacts(d.contacts ?? []);
  const wrong = [...mails.bad, ...people.map((c) => c.email).filter((e): e is string => !!e && !emailOk(e))];
  if (wrong.length) throw new Error(`EMAIL_BAD:${wrong.join(", ")}`);
  for (const e of mails.good.slice(1)) if (!people.some((c) => c.email?.toLowerCase() === e)) people.push({ email: e });
  const website = d.website?.trim() ? webLink(d.website) : null;
  if (d.website?.trim() && !website) throw new Error(`WEBSITE_BAD:${d.website.trim().slice(0, 80)}`);
  const text = Object.fromEntries(TEXT.map((k) => [k, d[k]?.trim() || null])) as Record<(typeof TEXT)[number], string | null>;
  return {
    ...text, name: d.name, taxId: taxId ?? null, branchCode: text.branchCode ?? (country === "TH" && taxId ? "00000" : null), email: mails.good[0] ?? null, website,
    countryCode: country, currency: (d.currency?.trim() || before?.currency || currencyFor(country)).toUpperCase(), leadTimeDays: d.leadTimeDays ?? null,
    contacts: people.length ? (people as unknown as Prisma.InputJsonValue) : Prisma.DbNull,
  };
}

export async function createSupplier(input: z.input<typeof SupplierInput> & { actorCode: string }) {
  await actorWith(input.actorCode, can.purchase); // 六角色: 供应商归 PUR
  const { actorCode, ...rest } = input;
  const d = SupplierInput.parse(rest);
  const data = supplierFile(d);
  if (data.taxId && (await prisma.supplier.findUnique({ where: { taxId: data.taxId } }))) throw new Error(`SUPPLIER_EXISTS:${data.taxId}`);
  // 查重 (朱总 2026-12-01): the same company is one file — refused with the file that exists, unless the person says it is another company
  if (!d.allowSameName) { const [same] = await sameNameSuppliers([d.name, d.nameLocal]); if (same) throw new Error(`SUPPLIER_SAME_NAME:${same.code ?? ""} ${same.name}`.trim()); }
  const actor = await prisma.employee.findUniqueOrThrow({ where: { code: actorCode } });
  return prisma.$transaction(async (tx) => {
    const code = await allocateNumber(tx, { prefix: "S", createdByEmployeeCode: actor.code, entityId: actor.entityId });
    const made = await tx.supplier.create({ data: { ...data, taxId: data.taxId ?? undefined, code, entityId: actor.entityId } });
    await tx.auditLog.create({ data: { actorId: actor.id, action: "SUPPLIER_CREATED", target: code } });
    return made;
  });
}

/** The supplier's file changed by a person: the same checks as a new one, and the audit says which fields moved. */
export async function updateSupplier(input: z.input<typeof SupplierInput> & { actorCode: string; id: string }) {
  const actor = await actorWith(input.actorCode, can.purchase);
  const { actorCode: _a, id, ...rest } = input;
  const d = SupplierInput.parse(rest);
  const old = await prisma.supplier.findUniqueOrThrow({ where: { id } });
  const data = supplierFile(d, old);
  if (data.taxId && data.taxId !== old.taxId && (await prisma.supplier.findUnique({ where: { taxId: data.taxId } }))) throw new Error(`SUPPLIER_EXISTS:${data.taxId}`);
  const renamed = nameKey(d.name) !== nameKey(old.name) || nameKey(d.nameLocal) !== nameKey(old.nameLocal);
  if (renamed && !d.allowSameName) { const [same] = await sameNameSuppliers([d.name, d.nameLocal], id); if (same) throw new Error(`SUPPLIER_SAME_NAME:${same.code ?? ""} ${same.name}`.trim()); }
  const changed = Object.keys(data).filter((k) => JSON.stringify((old as Record<string, unknown>)[k] ?? null) !== JSON.stringify((data as Record<string, unknown>)[k] === Prisma.DbNull ? null : ((data as Record<string, unknown>)[k] ?? null)));
  const saved = await prisma.supplier.update({ where: { id }, data });
  if (changed.length) await audit(actor.id, "SUPPLIER_UPDATED", saved.code ?? saved.id, { fields: changed });
  return saved;
}

/** The note on the supplier's file, written where it is read (the supplier's page). */
export async function saveSupplierNote(input: { code: string; actorCode: string; note: string }) {
  const actor = await actorWith(input.actorCode, can.purchase);
  const saved = await prisma.supplier.update({ where: { code: input.code }, data: { note: input.note.trim() || null } });
  await audit(actor.id, "SUPPLIER_UPDATED", input.code, { fields: ["note"] });
  return saved;
}

/**
 * 从询价单带进来 (朱总 2026-12-01): the supplier a quote came from. On file already (by tax number, then by name) → that
 * one; otherwise the file is opened from what the quote says, so nobody types a supplier twice.
 */
export async function supplierForQuote(input: { actorCode: string; name: string; taxId?: string; currency?: string; inquiryNo?: string }) {
  await actorWith(input.actorCode, can.purchase);
  const taxId = input.taxId?.replace(/[\s-]/g, "").toUpperCase() || undefined;
  const known = (taxId ? await prisma.supplier.findUnique({ where: { taxId } }) : null) ?? (await sameNameSuppliers([input.name]))[0];
  if (known) return { supplier: await prisma.supplier.findUniqueOrThrow({ where: { id: known.id } }), created: false };
  const country = countryOfTaxId(taxId) ?? ({ CNY: "CN", JPY: "JP", THB: "TH" } as Record<string, string>)[input.currency ?? ""];
  return { supplier: await createSupplier({ actorCode: input.actorCode, name: input.name, taxId, countryCode: country, currency: input.currency, note: input.inquiryNo ? `← ${input.inquiryNo}` : undefined }), created: true };
}

// ───────────── 批量导入 ─────────────
export interface ImportLine { line: number; name: string; status: "new" | "exists" | "twice" | "problem" | "created"; code?: string; problem?: string }
/**
 * 批量导入 (朱总 2026-12-01): a table pasted from a spreadsheet or a CSV file. Shown first (commit false), written only
 * when the person says so. A supplier already on file — same tax number or same name — is left as it is and named;
 * a row with a problem is named with its problem and the others still go in.
 */
export async function importSuppliers(input: { actorCode: string; text: string; commit?: boolean }): Promise<{ rows: ImportLine[]; unknown: string[] }> {
  await actorWith(input.actorCode, can.purchase);
  const { rows, unknown } = tableToRows(parseTable(input.text));
  if (!rows.length) throw new Error("IMPORT_EMPTY");
  if (rows.length > 500) throw new Error(`IMPORT_TOO_MANY:${rows.length}`);
  const all = await prisma.supplier.findMany({ orderBy: { code: "asc" }, select: { code: true, name: true, nameLocal: true, taxId: true } });
  const seen: { name: string; nameLocal?: string; taxId?: string }[] = [], out: ImportLine[] = [];
  for (const [i, r] of rows.entries()) {
    const line = i + 2, name = r.name?.trim() || r.nameLocal?.trim() || "";
    const put = (status: ImportLine["status"], more: Partial<ImportLine> = {}) => out.push({ line, name, status, ...more });
    if (!name) { put("problem", { problem: "NAME_MISSING" }); continue; }
    const taxId = r.taxId?.replace(/[\s-]/g, "").toUpperCase() || undefined;
    const on = all.find((x) => (taxId && x.taxId === taxId) || sameSupplier(name, x.name) || sameSupplier(name, x.nameLocal) || sameSupplier(r.nameLocal, x.name) || sameSupplier(r.nameLocal, x.nameLocal));
    if (on) { put("exists", { code: on.code ?? undefined }); continue; }
    if (seen.some((x) => (taxId && x.taxId === taxId) || sameSupplier(name, x.name) || sameSupplier(name, x.nameLocal))) { put("twice"); continue; }
    const lead = r.leadTimeDays ? Number(r.leadTimeDays.replace(/[^\d.]/g, "")) : undefined;
    const data = { ...r, name, taxId, leadTimeDays: lead != null && Number.isFinite(lead) ? Math.round(lead) : undefined };
    try {
      const parsed = SupplierInput.parse(data);
      supplierFile(parsed); // the checks of the form, before anything is written
      if (input.commit) { const made = await createSupplier({ ...data, actorCode: input.actorCode }); put("created", { code: made.code ?? undefined }); }
      else put("new");
      seen.push({ name, nameLocal: r.nameLocal, taxId });
    } catch (e) { put("problem", { problem: (e as Error).message.slice(0, 120) }); }
  }
  if (input.commit) { const actor = await prisma.employee.findUniqueOrThrow({ where: { code: input.actorCode } }); await audit(actor.id, "SUPPLIERS_IMPORTED", "suppliers", { created: out.filter((x) => x.status === "created").length, rows: rows.length }); }
  return { rows: out, unknown };
}

/** The suppliers as a table that the import reads back (column names are the import's own). */
export async function exportSuppliers(actorCode: string): Promise<string> {
  await actorWith(actorCode, can.purchasing);
  const all = await prisma.supplier.findMany({ orderBy: { code: "asc" } });
  const people = (c: unknown) => (Array.isArray(c) ? (c as Contact[]).map((x) => [x.name, x.role, x.phone, x.email, x.line].filter(Boolean).join(" / ")).join("; ") : "");
  return toCsv([["code", ...COLUMNS, "contacts", "isPartner"], ...all.map((s) => [s.code ?? "", ...COLUMNS.map((c) => (s as Record<string, unknown>)[c] ?? ""), people(s.contacts), s.isPartner ? "yes" : ""])]);
}

// ───────────── PRTH ─────────────
export type InquiryLine = { lineNo: number; partSku?: string; vendorPartNo?: string; description: string; qty: number; unit: string; assetCode?: string };
export const InquiryInput = z.object({
  actorCode: z.string(),
  kind: z.enum(["PARTS", "SUBCONTRACT"]).default("PARTS"),
  serviceOrderNo: z.string().optional(),
  neededBy: z.coerce.date().optional(),
  note: z.string().optional(),
  lines: z.array(z.object({ partSku: z.string().optional(), vendorPartNo: z.string().optional(), description: z.string().min(1), qty: z.number().positive(), unit: z.string().default("pcs"), assetCode: z.string().optional(),
    /** internal to us (硅基员工反馈 2026-12-23): the specification, new or used, our own estimate with ITS currency, the day it is needed, how it ships, where it was found — kept on the line for purchasing; never printed on what a supplier gets */
    spec: z.string().optional(), condition: z.enum(["NEW", "USED"]).optional(), estUnitCost: z.number().nonnegative().optional(), currency: z.string().length(3).optional(), neededBy: z.string().optional(), shipMode: z.string().optional(), sourceUrl: z.string().optional(), note: z.string().optional() })).min(1, "INQUIRY_NEEDS_LINE"),
  attachments: z.array(Att).optional(),
});

/**
 * 转采购必须有料号 (朱总 2026-11-15): every line bought must be a part in the library — by our SKU or the maker's
 * number. Returns the lines with the library's SKU filled in; throws BUY_NEEDS_SKU with the line numbers that have none.
 */
export async function withSkus<T extends { partSku?: string; vendorPartNo?: string }>(lines: T[]): Promise<T[]> {
  const out: T[] = [], missing: number[] = [];
  for (const [i, l] of lines.entries()) {
    const part = (await findPart(l.partSku).catch(() => null)) ?? (await findPart(l.vendorPartNo).catch(() => null));
    if (!part) missing.push(i + 1);
    out.push(part ? { ...l, partSku: part.sku, vendorPartNo: l.vendorPartNo || part.vendorPartNo } : l);
  }
  if (missing.length) throw new Error(`BUY_NEEDS_SKU:${missing.join("、")}`);
  return out;
}

/** The part lines of an order that have no part number yet — what stands between the quote and purchasing. */
export async function skuGaps(no: string): Promise<{ lineNo: number; description: string }[]> {
  const o = await prisma.serviceOrder.findUniqueOrThrow({ where: { no }, include: { lines: { orderBy: { lineNo: "asc" } }, inspections: { where: { draft: false } } } });
  const trade = o.mode === "DOMESTIC_TRADE" || o.mode === "INTERNATIONAL_TRADE";
  if (trade) {
    if (o.lines.length) return o.lines.filter((l) => !l.partId && !l.charge).map((l) => ({ lineNo: l.lineNo, description: l.description })); // freight, insurance … of the Incoterm are not goods: no part number
    const req = (o.requestLines as { sku?: string; description: string }[] | null) ?? [];
    const gaps: { lineNo: number; description: string }[] = [];
    for (const [i, r] of req.entries()) if (!(await findPart(r.sku).catch(() => null))) gaps.push({ lineNo: i + 1, description: r.description });
    return gaps;
  }
  // 维修: the parts the inspection says the repair needs; labour and pure-repair lines need no number
  const needs = o.inspections.flatMap((i) => ((i.needs as { kind: string; partSku?: string; description: string }[] | null) ?? []).filter((n) => n.kind === "PART" && !n.partSku));
  return needs.map((n) => { const l = o.lines.find((x) => x.description === n.description); return l && l.partId ? null : { lineNo: l?.lineNo ?? 0, description: n.description }; }).filter((x): x is { lineNo: number; description: string } => !!x);
}

/** 默认备件供应商 (朱总 2026-12-29, rule 129): the one supplier a PARTS inquiry goes to by itself — set on the supplier's file, one per entity. */
export async function defaultPartsSupplier(entityId?: string | null) {
  return prisma.supplier.findFirst({ where: { partsDefault: true, active: true, ...(entityId ? { OR: [{ entityId }, { entityId: null }] } : {}) }, orderBy: { createdAt: "asc" }, select: { id: true, code: true, name: true, currency: true, portalSlug: true } });
}
export const shareToken = () => randomBytes(18).toString("base64url");
/** Raise a PRTH. From a service order it carries the order's parts that are not in stock; or any lines by hand. */
export async function createInquiry(input: z.input<typeof InquiryInput>) {
  const d = InquiryInput.parse(input);
  if (d.kind === "PARTS") d.lines = await withSkus(d.lines);
  const actor = await prisma.employee.findUniqueOrThrow({ where: { code: d.actorCode } });
  const order = d.serviceOrderNo ? await prisma.serviceOrder.findUniqueOrThrow({ where: { no: d.serviceOrderNo }, include: { assets: true } }) : null;
  if (order) assertNotLocked(order);
  const lines: InquiryLine[] = d.lines.map((l, i) => ({ lineNo: i + 1, ...l }));
  // 默认备件供应商 (rule 129): a PARTS inquiry is shown to it in its portal from the start; the link is the paper without a sign-in (rule 130)
  const asked = d.kind === "PARTS" ? await defaultPartsSupplier(order?.entityId ?? actor.entityId) : null;
  return prisma.$transaction(async (tx) => {
    const no = await allocateNumber(tx, { prefix: "PR", createdByEmployeeCode: actor.code, entityId: order?.entityId ?? actor.entityId });
    const inq = await tx.purchaseInquiry.create({ data: { no, entityId: order?.entityId ?? actor.entityId, serviceOrderId: order?.id, kind: d.kind, requestedById: actor.id, neededBy: d.neededBy, note: d.note, lines: lines as unknown as Prisma.InputJsonValue, attachments: d.attachments as Prisma.InputJsonValue | undefined, ...(d.kind === "PARTS" ? { askedSupplierId: asked?.id, shareToken: shareToken() } : {}) } });
    await tx.document.create({ data: { no, type: "PR", entityId: inq.entityId, countryCode: no.slice(2, 4), customerId: order?.customerId, serviceOrderId: order?.id, createdById: actor.id } });
    for (const a of order?.assets ?? []) await tx.assetEvent.create({ data: { assetId: a.assetId, type: "STATUS_CHANGED", actorId: actor.id, serviceOrderId: order!.id, sourceDocNo: no, summary: `${no} · ${lines.length} lines`, payload: { inquiry: no, lines: lines.length } as Prisma.InputJsonValue } });
    return inq;
  });
}

/** Lines a service order still needs to buy: quoted parts whose stock on hand is short. */
/**
 * Parts the order is short of, from the quote lines when they exist, otherwise from the INTH needs (flow step 3:
 * the inspection lists what the repair needs, the system checks stock, the short part goes to purchasing).
 */
export async function inquiryLinesFromOrder(no: string): Promise<InquiryLine[]> {
  const o = await prisma.serviceOrder.findUniqueOrThrow({ where: { no }, include: { lines: { include: { part: true }, orderBy: { lineNo: "asc" } }, inspections: { where: { draft: false }, orderBy: { no: "desc" } } } });
  const wanted: { sku: string; vendorPartNo?: string; description: string; qty: number; unit: string; assetCode?: string }[] = [];
  const trade = o.mode === "DOMESTIC_TRADE" || o.mode === "INTERNATIONAL_TRADE";
  if (o.lines.some((l) => l.part) || (trade && o.lines.length)) {
    // 贸易: every quote line is goods, with or without a part number yet (the inquiry form asks for the missing ones)
    for (const l of o.lines) if ((l.part || trade) && !l.charge) wanted.push({ sku: l.part?.sku ?? "", vendorPartNo: l.part?.vendorPartNo, description: l.description, qty: Number(l.qty), unit: l.unit, assetCode: l.assetCode ?? undefined });
  } else if (o.inspections.length === 0 && Array.isArray(o.requestLines)) {
    // 贸易: the customer's inquiry lines; an item we have never stocked (no SKU match) is short in full
    for (const r of o.requestLines as { sku?: string; description: string; qty: number; unit: string }[]) wanted.push({ sku: r.sku ?? "", description: r.description, qty: Number(r.qty), unit: r.unit });
  } else {
    for (const insp of o.inspections) {
      const needs = (insp.needs as { kind: string; partSku?: string; vendorPartNo?: string; description: string; qty: number; unit?: string }[] | null) ?? [];
      const asset = await prisma.asset.findUnique({ where: { id: insp.assetId }, select: { code: true } });
      for (const n of needs) if (n.kind === "PART") wanted.push({ sku: n.partSku ?? "", vendorPartNo: n.vendorPartNo, description: n.description, qty: Number(n.qty), unit: n.unit ?? "pcs", assetCode: asset?.code });
    }
  }
  const out: InquiryLine[] = [];
  for (const w of wanted) {
    const part = await findPart(w.sku);
    const moves = part ? await prisma.stockMovement.findMany({ where: { partId: part.id }, select: { direction: true, qty: true } }) : [];
    const onHand = moves.reduce((s, m) => s + (m.direction === "IN" ? 1 : -1) * Number(m.qty), 0);
    const short = w.qty - onHand;
    if (short > 0) out.push({ lineNo: out.length + 1, partSku: w.sku || undefined, vendorPartNo: w.vendorPartNo ?? part?.vendorPartNo, description: w.description, qty: short, unit: w.unit, assetCode: w.assetCode });
  }
  return out;
}

/** Flow step 3: after an INTH is saved for real, raise one PRTH for the short parts — unless the order already has an open inquiry. Returns the PRTH number or null. */
export async function autoInquiryForOrder(no: string, actorCode: string): Promise<string | null> {
  const open = await prisma.purchaseInquiry.findFirst({ where: { serviceOrder: { no }, kind: "PARTS", status: { in: ["OPEN", "COMPARED"] } } });
  if (open) return null;
  const lines = await inquiryLinesFromOrder(no);
  if (!lines.length) return null;
  if ((await skuGaps(no)).length) return null; // a line has no part number yet: the order page says which, nothing is raised behind the user's back
  const inq = await createInquiry({ actorCode, serviceOrderNo: no, lines, note: "auto: short items from the inspection or the customer's inquiry" });
  return inq.no;
}

// ───────────── supplier quotes & comparison ─────────────
export const QuoteInput = z.object({
  inquiryNo: z.string(), actorCode: z.string(), supplierId: z.string(),
  quoteNo: z.string().optional(), quoteDate: z.coerce.date().optional(), validUntil: z.coerce.date().optional(),
  currency: z.string().default("THB"), vatRate: z.number().min(0).max(1).optional(), leadTimeDays: z.number().int().optional(), paymentTerms: z.string().optional(),
  warrantyDays: z.number().int().min(0).optional(), solution: z.string().optional(),
  lines: z.array(z.object({ lineNo: z.number().int().positive(), vendorPartNo: z.string().optional(), description: z.string().optional(), qty: z.number().positive(), unit: z.string().optional(), unitPrice: z.number().min(0),
    /** 价目表 (开发说明 §12): what the price is made of — the ticked items at the list's price or a typed one, the machine's specification, its share of the freight */
    items: z.array(z.object({ choice: z.string(), key: z.string().optional(), label: z.string().optional(), price: z.number(), manual: z.boolean() })).optional(), spec: z.record(z.unknown()).optional(), freight: z.number().optional(), freightName: z.string().optional(), listVersion: z.number().int().optional() })).min(1, "QUOTE_NEEDS_LINE"),
  attachments: z.array(Att).optional(),
  manualPending: z.boolean().optional(),
});
export async function addSupplierQuote(input: z.input<typeof QuoteInput>) {
  await actorWith(input.actorCode, can.purchase); // 统一角色权限表
  return writeSupplierQuote(input);
}
/** The quote itself — entered by a colleague (addSupplierQuote) or by the partner in its portal (`portalLogin`; src/server/partner-portal.ts). */
export async function writeSupplierQuote(input: z.input<typeof QuoteInput>, portalLogin?: string) {
  const d = QuoteInput.parse(input);
  const inq = await prisma.purchaseInquiry.findUniqueOrThrow({ where: { no: d.inquiryNo } });
  if (inq.status === "CANCELLED" || inq.status === "ORDERED") throw new Error(`INQUIRY_CLOSED:${inq.no}`);
  // 合作维修交接 (朱总 2026-11-30): the machines of this PRTH are in one partner's hands — only that partner quotes on it
  if (inq.supplierId && inq.supplierId !== d.supplierId) throw new Error(`PRTH_ONE_PARTNER:${inq.no}`);
  const lines = d.lines.map((l) => ({ ...l, amount: round2(l.qty * l.unitPrice) }));
  const sub = round2(lines.reduce((s, l) => s + l.amount, 0));
  const total = d.vatRate != null ? round2(sub * (1 + d.vatRate)) : undefined;
  return prisma.supplierQuote.create({ data: { inquiryId: inq.id, supplierId: d.supplierId, quoteNo: d.quoteNo, quoteDate: d.quoteDate, validUntil: d.validUntil, currency: d.currency, vatRate: d.vatRate, subtotal: sub, total, leadTimeDays: d.leadTimeDays, paymentTerms: d.paymentTerms, warrantyDays: d.warrantyDays, solution: d.solution, lines: lines as unknown as Prisma.InputJsonValue, attachments: d.attachments as Prisma.InputJsonValue | undefined, portalLogin, manualPending: !!d.manualPending } });
}

/** Pick the winning quote; its prices become the costs on the service order's quote lines (margin recomputed). */
export async function selectSupplierQuote(input: { inquiryNo: string; quoteId: string; actorCode: string }) {
  await actorWith(input.actorCode, can.purchase); // 统一角色权限表
  const inq = await prisma.purchaseInquiry.findUniqueOrThrow({ where: { no: input.inquiryNo }, include: { quotes: true, serviceOrder: { include: { lines: { include: { part: true } } } } } });
  const q = inq.quotes.find((x) => x.id === input.quoteId);
  if (!q) throw new Error("QUOTE_NOT_FOUND");
  if (inq.serviceOrder) assertNotLocked(inq.serviceOrder);
  const actor = await prisma.employee.findUniqueOrThrow({ where: { code: input.actorCode } });
  const inqLines = inq.lines as InquiryLine[];
  const qLines = q.lines as { lineNo: number; unitPrice: number }[];
  // 合作维修: warranty back-to-back — the partner must cover at least what we promise; with no promise yet, theirs becomes ours
  if (inq.kind === "SUBCONTRACT" && inq.serviceOrder?.warrantyDays != null && (q.warrantyDays ?? 0) < inq.serviceOrder.warrantyDays) throw new Error(`WARRANTY_SHORT:${q.warrantyDays ?? 0}<${inq.serviceOrder.warrantyDays}`);
  // a supplier who quotes in another currency (CNY) than the order (THB): the cost on the quote line is in the order's currency, by today's rate
  const fx = inq.serviceOrder && inq.kind === "PARTS" && q.currency !== inq.serviceOrder.currency ? await convertAmount(1_000_000, q.currency, inq.serviceOrder.currency) : null;
  const inOrder = (price: number) => (fx != null ? Math.round(price * (fx / 1_000_000) * 100) / 100 : price);
  const chosen = await prisma.$transaction(async (tx) => {
    await tx.supplierQuote.updateMany({ where: { inquiryId: inq.id }, data: { selected: false } });
    await tx.supplierQuote.update({ where: { id: q.id }, data: { selected: true, manualPending: false } });
    await tx.purchaseInquiry.update({ where: { id: inq.id }, data: { status: "COMPARED" } });
    // 比价结果回流报价单: the chosen supplier price is the cost of the matching quote line (by SKU, else by description)
    if (inq.serviceOrder && inq.kind === "SUBCONTRACT") {
      if (inq.serviceOrder.warrantyDays == null && q.warrantyDays != null) await tx.serviceOrder.update({ where: { id: inq.serviceOrder.id }, data: { warrantyDays: q.warrantyDays } });
      const costs = await partnerCostByAsset(tx, inq.serviceOrder.id);
      for (const [assetCode, cost] of costs) {
        const target = inq.serviceOrder.lines.filter((l) => l.assetCode === assetCode).sort((a, b) => a.lineNo - b.lineNo)[0];
        if (target) await tx.quoteLine.update({ where: { id: target.id }, data: { unitCost: Math.round((cost / Number(target.qty)) * 100) / 100 } });
      }
      await recomputeMargin(tx, inq.serviceOrder.id, actor.id, inq.no);
    } else if (inq.serviceOrder) {
      for (const il of inqLines) {
        const price = qLines.find((x) => x.lineNo === il.lineNo)?.unitPrice;
        if (price == null) continue;
        const target = inq.serviceOrder.lines.find((l) => (il.partSku && l.part?.sku === il.partSku) || l.description === il.description);
        if (target) await tx.quoteLine.update({ where: { id: target.id }, data: { unitCost: inOrder(price) } });
      }
      await recomputeMargin(tx, inq.serviceOrder.id, actor.id, inq.no);
    }
    return q;
  });
  // 朱总 2026-12-02: with the supplier chosen, a trade order's quote for the customer is drafted and Sales is told it is ready
  if (inq.kind === "PARTS" && inq.serviceOrder?.mode === "DOMESTIC_TRADE" && !inq.serviceOrder.lines.length) await (await import("@/server/portal-auto")).draftTradeQuote(inq.serviceOrder.no).catch((e) => console.warn(`[quote] not drafted for ${inq.serviceOrder!.no}: ${(e as Error).message.slice(0, 160)}`));
  return chosen;
}

// ───────────── POTH ─────────────
export type PoLineIn = { partSku?: string; vendorPartNo?: string; description: string; qty: number; unit?: string; unitPrice: number };
export const PurchaseOrderInput = z.object({
  actorCode: z.string(), supplierId: z.string(),
  kind: z.enum(["PARTS", "SUBCONTRACT"]).default("PARTS"), warrantyDays: z.number().int().min(0).optional(), scope: z.string().optional(),
  inquiryNo: z.string().optional(), serviceOrderNo: z.string().optional(),
  expectedAt: z.coerce.date().optional(), currency: z.string().default("THB"), vatRate: z.number().min(0).max(1).optional(),
  supplierRef: z.string().optional(), paymentTerms: z.string().optional(),
  /** the buyer has seen that the order already has these goods on another POTH and wants this one as well */
  allowRepeat: z.boolean().optional(),
  lines: z.array(z.object({ partSku: z.string().optional(), vendorPartNo: z.string().optional(), description: z.string().min(1), qty: z.number().positive(), unit: z.string().default("pcs"), unitPrice: z.number().min(0) })).min(1, "PO_NEEDS_LINE"),
  attachments: z.array(Att).optional(),
});
/** `system`: raised by the system itself as the next step of a flow (the customer's PO came in) — the draft still waits for purchasing. */
export async function createPurchaseOrder(input: z.input<typeof PurchaseOrderInput>, system = false) {
  if (!system) await actorWith(input.actorCode, can.purchase); // 统一角色权限表
  const d = PurchaseOrderInput.parse(input);
  if (d.kind === "PARTS" && !d.inquiryNo) d.lines = await withSkus(d.lines);
  const actor = await prisma.employee.findUniqueOrThrow({ where: { code: d.actorCode }, include: { entity: true } });
  const inq = d.inquiryNo ? await prisma.purchaseInquiry.findUniqueOrThrow({ where: { no: d.inquiryNo }, include: { serviceOrder: true } }) : null;
  const order = d.serviceOrderNo ? await prisma.serviceOrder.findUniqueOrThrow({ where: { no: d.serviceOrderNo }, include: { assets: true } }) : inq?.serviceOrder ? await prisma.serviceOrder.findUniqueOrThrow({ where: { id: inq.serviceOrder.id }, include: { assets: true } }) : null;
  await assertNotSettled(order); // 开票即结算 (朱总 2026-11-18)
  if (order) assertNotLocked(order);
  const supplier = await prisma.supplier.findUniqueOrThrow({ where: { id: d.supplierId } });
  const kind = inq?.kind ?? d.kind;
  if (kind === "SUBCONTRACT") {
    if (!supplier.isPartner) throw new Error(`NOT_A_PARTNER:${supplier.code ?? supplier.name}`);
    // back-to-back (decided 2026-11-08): we promised the customer N days, the partner's POTH says N days
    if (order?.warrantyDays != null && d.warrantyDays !== order.warrantyDays) throw new Error(`WARRANTY_NOT_BACK_TO_BACK:${d.warrantyDays ?? "-"}≠${order.warrantyDays}`);
  }
  // The same goods bought twice for one order (trial finding 2026-11-14: three identical POTH tripled the purchase amount
  // and nothing said so). Per part number: what the order's other open POTH already buy, plus this one, against what the
  // customer ordered. More than that needs the buyer to say so.
  if (order && kind === "PARTS" && !d.allowRepeat) {
    const key = (l: { partSku?: string; vendorPartNo?: string; description?: string }) => normPartNo(l.partSku || l.vendorPartNo || l.description || "").replace(/^[A-Z0-9]{2,4}-/, "");
    const others = await prisma.purchaseOrder.findMany({ where: { serviceOrderId: order.id, kind: "PARTS", status: { not: "CANCELLED" } }, select: { no: true, lines: true } });
    const sold = ((order.poLines as { partSku?: string; description: string; qty: number; isService?: boolean }[] | null) ?? []).filter((l) => !l.isService);
    const repeats: string[] = [];
    for (const l of d.lines) {
      const k = key(l);
      const same = others.flatMap((o) => (o.lines as { partSku?: string; vendorPartNo?: string; description?: string; qty: number }[]).filter((x) => key(x) === k).map((x) => ({ no: o.no, qty: x.qty })));
      if (!same.length) continue;
      const already = same.reduce((s, x) => s + x.qty, 0);
      const need = sold.filter((x) => key(x) === k).reduce((s, x) => s + x.qty, 0);
      if (!need || already + l.qty > need + 1e-9) repeats.push(`${l.partSku || l.vendorPartNo || l.description} ${already}+${l.qty}${need ? `>${need}` : ""} (${[...new Set(same.map((x) => x.no))].join(", ")})`);
    }
    if (repeats.length) throw new Error(`PO_REPEAT:${repeats.join("; ")}`);
  }
  const paymentTerms = d.paymentTerms ?? (kind === "SUBCONTRACT" ? paymentTermsText(supplier.paymentMode, supplier.paymentDays) : undefined);
  const vatRate = d.vatRate ?? Number(actor.entity.vatRate);
  const t = totals(d.lines.map((l) => ({ qty: l.qty, unitPrice: l.unitPrice })), vatRate);
  const fxr = await rateForNew(d.currency), fx = fxr?.rateToCny || undefined;
  const lines = d.lines.map((l, i) => ({ lineNo: i + 1, ...l, amount: round2(l.qty * l.unitPrice), receivedQty: 0 }));
  return prisma.$transaction(async (tx) => {
    const no = await allocateNumber(tx, { prefix: "PO", createdByEmployeeCode: actor.code, entityId: order?.entityId ?? actor.entityId });
    const po = await tx.purchaseOrder.create({ data: { no, entityId: order?.entityId ?? actor.entityId, supplierId: d.supplierId, inquiryId: inq?.id, serviceOrderId: order?.id, kind, warrantyDays: d.warrantyDays, scope: d.scope, expectedAt: d.expectedAt, currency: d.currency, ...fxFields(fxr), subtotal: t.subtotal, vatRate, vatAmount: t.vatAmount, total: t.total, totalCny: fx ? round2(t.total * fx) : undefined, supplierRef: d.supplierRef, paymentTerms, lines: lines as unknown as Prisma.InputJsonValue, attachments: d.attachments as Prisma.InputJsonValue | undefined, createdById: actor.id } });
    await tx.document.create({ data: { no, type: "PO", entityId: po.entityId, countryCode: no.slice(2, 4), customerId: order?.customerId, serviceOrderId: order?.id, createdById: actor.id } });
    if (inq) await tx.purchaseInquiry.update({ where: { id: inq.id }, data: { status: "ORDERED" } });
    // the machines went to the partner on the PRTH: the POTH takes their custody over from that day (nothing is sent twice)
    const ho = inq?.handover as { at: string; items: { assetId: string; assetCode: string }[]; returned?: { assetCode: string }[] } | null | undefined;
    if (ho && kind === "SUBCONTRACT") for (const it of ho.items) if (!ho.returned?.some((b) => b.assetCode === it.assetCode)) await tx.subcontractMilestone.create({ data: { purchaseOrderId: po.id, assetId: it.assetId, stage: "SENT", at: new Date(ho.at), note: `handed over on ${inq!.no}`, sourceDocNo: inq!.no, byId: actor.id } });
    for (const a of order?.assets ?? []) await tx.assetEvent.create({ data: { assetId: a.assetId, type: "STATUS_CHANGED", actorId: actor.id, serviceOrderId: order!.id, sourceDocNo: no, summary: `${no} · ${d.currency} ${t.total.toFixed(2)}`, payload: { purchaseOrder: no, total: t.total } as Prisma.InputJsonValue } });
    return po;
  });
}

/** 客户回签 → 按 PRTH 生成 POTH: one draft POTH per compared inquiry of the order (from its selected quote). */
/** PUR hands a draft POTH to the MD. Every PO is approved before it leaves, whatever the amount (MD 2026-11-17). */
export async function askPoApproval(input: { no: string; actorCode: string }) {
  const actor = await actorWith(input.actorCode, can.purchase);
  const po = await prisma.purchaseOrder.findUniqueOrThrow({ where: { no: input.no } });
  if (po.status !== "DRAFT") throw new Error(`PO_NOT_DRAFT:${po.no}`);
  if (po.approvedAt) return po;
  await audit(actor.id, "PO_APPROVAL_ASKED", po.no, { total: Number(po.total), currency: po.currency });
  return prisma.purchaseOrder.update({ where: { id: po.id }, data: { approvalAskedAt: new Date(), approvalAskedBy: actor.code, approvalNote: null } });
}
/**
 * The MD's decision. A refusal sends the draft back to purchasing with the reason.
 * 护栏 (朱总 2026-12-12 "在符合规则的情况下就往前走"): 芒果 (ESTH26000) approves a PO that keeps to the chosen supplier quote
 * on an order whose margin stands (`poGuard`, src/server/guardrails.ts) — approve only, the rule in the note.
 */
export async function decidePurchaseOrder(input: { no: string; actorCode: string; approve: boolean; note?: string }) {
  if (isMango(input.actorCode) && !input.approve) throw new Error("AGENT_APPROVES_ONLY");
  const actor = isMango(input.actorCode) ? await mangoActor() : await actorWith(input.actorCode, (w) => hasRole(w, "MD"), "MD_ONLY");
  const po = await prisma.purchaseOrder.findUniqueOrThrow({ where: { no: input.no } });
  if (po.status !== "DRAFT" || !po.approvalAskedAt) throw new Error(`PO_NOT_WAITING:${po.no}`);
  if (!input.approve && !input.note?.trim()) throw new Error("REASON_REQUIRED");
  await audit(actor.id, input.approve ? "PO_APPROVED" : "PO_REFUSED", po.no, { total: Number(po.total), note: input.note });
  const saved = await prisma.purchaseOrder.update({ where: { id: po.id }, data: input.approve ? { approvedAt: new Date(), approvedBy: actor.code, approvalNote: input.note?.trim() || null } : { approvalAskedAt: null, approvalNote: input.note!.trim() } });
  // 合作维修 (流程简化 §5.2): approved → sent by itself; the partner sees the order in its portal and starts
  if (input.approve && saved.kind === "SUBCONTRACT" && (await (await import("@/server/partner-flow")).sendAfterApproval(saved.no))) return prisma.purchaseOrder.findUniqueOrThrow({ where: { id: po.id } });
  return saved;
}
/** Approved → sent to the supplier. */
export async function sendPurchaseOrder(input: { no: string; actorCode: string }) {
  const sent = await sendPurchaseOrder0(input);
  // 合作维修: a POTH in force = 维修中 — the 外送 record writes itself from the hand-over on the PRTH (partner-flow)
  if (sent.kind === "SUBCONTRACT") await (await import("@/server/partner-flow")).dispatchIfHandedOver(sent.no).catch((e) => console.warn(`[partner] dispatch ${sent.no}: ${(e as Error).message.slice(0, 120)}`));
  return sent;
}
async function sendPurchaseOrder0(input: { no: string; actorCode: string }) {
  const actor = await actorWith(input.actorCode, can.purchase);
  const po = await prisma.purchaseOrder.findUniqueOrThrow({ where: { no: input.no } });
  if (po.status !== "DRAFT") throw new Error(`PO_NOT_DRAFT:${po.no}`);
  if (!po.approvedAt) throw new Error(`PO_NOT_APPROVED:${po.no}`);
  // 国际贸易 (朱总 2026-11-30): 客户确认 → 收预付款并开收据 → 向供应商下采购单 — the POTH of an export order does not leave
  // before the advance on its PFTH is in (the draft and the MD's approval may be ready before that)
  if (po.serviceOrderId) await (await import("@/server/export")).assertAdvanceIn(await prisma.serviceOrder.findUnique({ where: { id: po.serviceOrderId }, select: { id: true, no: true, mode: true } }));
  await audit(actor.id, "PO_SENT", po.no);
  return prisma.purchaseOrder.update({ where: { id: po.id }, data: { status: "SENT" } });
}

type AwardedInquiry = Prisma.PurchaseInquiryGetPayload<{ include: { quotes: { include: { supplier: true } }; serviceOrder: { select: { warrantyDays: true } } } }>;
/** The POTH of one inquiry whose supplier quote is chosen — a draft that waits for the MD like every purchase order. Null when the chosen quote is missing or the goods already stand on another POTH. */
async function poFromInquiry(inq: AwardedInquiry, actorCode: string) {
  const q = inq.quotes[0];
  if (!q) return null;
  const il = inq.lines as InquiryLine[];
  const lines = (q.lines as { lineNo: number; vendorPartNo?: string; description?: string; qty: number; unit?: string; unitPrice: number }[]).map((l) => { const src = il.find((x) => x.lineNo === l.lineNo); return { partSku: src?.partSku, vendorPartNo: l.vendorPartNo ?? src?.vendorPartNo, description: l.description ?? src?.description ?? "", qty: l.qty, unit: l.unit ?? src?.unit ?? "pcs", unitPrice: l.unitPrice }; });
  const sub = inq.kind === "SUBCONTRACT";
  const expectedAt = sub && q.leadTimeDays ? new Date(Date.now() + q.leadTimeDays * 86_400_000) : undefined;
  // goods the order already buys on another POTH are not bought again by this automatic step
  const po = await createPurchaseOrder({ actorCode, supplierId: q.supplierId, inquiryNo: inq.no, kind: inq.kind, warrantyDays: sub ? (inq.serviceOrder?.warrantyDays ?? q.warrantyDays ?? undefined) : undefined, scope: sub ? (q.solution ?? undefined) : undefined, expectedAt, currency: q.currency, vatRate: q.vatRate != null ? Number(q.vatRate) : undefined, paymentTerms: q.paymentTerms ?? undefined, supplierRef: q.quoteNo ?? undefined, lines }, true).catch((e: Error) => { if (/^PO_REPEAT/.test(e.message)) return null; throw e; });
  return po;
}
export async function raisePurchaseOrdersForOrder(no: string, actorCode: string) {
  const inqs = await prisma.purchaseInquiry.findMany({ where: { serviceOrder: { no }, status: "COMPARED" }, include: { quotes: { where: { selected: true }, include: { supplier: true } }, serviceOrder: { select: { warrantyDays: true } } } });
  const made: string[] = [];
  for (const inq of inqs) { const po = await poFromInquiry(inq, actorCode); if (po) made.push(po.no); }
  return made;
}
/**
 * 硅基员工反馈 2026-12-22: "PRTH 目前仍无生成 POTH 的接口，状态还是 OPEN". One step for an inquiry: the named supplier's quote
 * is chosen (the same rules as the comparison page — purchasing rights, warranty back-to-back, the order not locked),
 * and its POTH is written as a DRAFT with the MD asked to approve it. **Nothing is sent to the supplier here: every POTH
 * is approved by the MD first.** An inquiry that already has a live POTH answers with that one.
 */
export async function awardInquiry(input: { inquiryNo: string; supplierCode?: string; actorCode: string }) {
  const inq = await prisma.purchaseInquiry.findUnique({ where: { no: input.inquiryNo }, include: { quotes: { include: { supplier: { select: { code: true } } } } } });
  if (!inq) throw new Error(`INQUIRY_NOT_FOUND:${input.inquiryNo}`);
  const live = await prisma.purchaseOrder.findFirst({ where: { inquiryId: inq.id, status: { not: "CANCELLED" } }, select: { no: true, status: true } });
  if (live) return { inquiry: inq.no, po: live.no, status: live.status, existed: true };
  if (!inq.quotes.length) throw new Error(`INQUIRY_HAS_NO_QUOTE:${inq.no}`);
  const want = input.supplierCode?.trim().toUpperCase();
  const q = want ? inq.quotes.find((x) => x.supplier.code === want) : inq.quotes.find((x) => x.selected) ?? (inq.quotes.length === 1 ? inq.quotes[0] : undefined);
  if (!q) throw new Error(want ? `QUOTE_NOT_FOUND:${want}` : `INQUIRY_NEEDS_SUPPLIER:${inq.quotes.map((x) => x.supplier.code).join(",")}`);
  if (!q.selected || inq.status !== "COMPARED") await selectSupplierQuote({ inquiryNo: inq.no, quoteId: q.id, actorCode: input.actorCode });
  const full = await prisma.purchaseInquiry.findUniqueOrThrow({ where: { id: inq.id }, include: { quotes: { where: { selected: true }, include: { supplier: true } }, serviceOrder: { select: { warrantyDays: true } } } });
  const po = await poFromInquiry(full, input.actorCode);
  if (!po) { const again = await prisma.purchaseOrder.findFirst({ where: { inquiryId: inq.id, status: { not: "CANCELLED" } }, select: { no: true, status: true } }); if (again) return { inquiry: inq.no, po: again.no, status: again.status, existed: true }; throw new Error(`PO_REPEAT:${inq.no}`); }
  if (po.status === "DRAFT" && !po.approvedAt && !po.approvalAskedAt) await askPoApproval({ no: po.no, actorCode: input.actorCode });
  const now = await prisma.purchaseOrder.findUniqueOrThrow({ where: { id: po.id }, select: { no: true, status: true, approvedAt: true } });
  return { inquiry: inq.no, po: now.no, status: now.status, approved: !!now.approvedAt, existed: false };
}

/** Goods arrived: one IBTH (one or more lines) against the POTH; the PO goes PARTIAL or RECEIVED. */
export async function receivePurchaseOrder(input: { poNo: string; actorCode: string; supplierRef?: string; movedAt?: Date; received: { lineNo: number; qty: number; batch?: string; /** 库位: where it is put (朱总 2026-12-25) */ bin?: string }[]; newParts?: { lineNo: number; brandCode?: string; vendorPartNo: string; name: string }[]; confirmedLines?: number[]; attachments?: { name: string; url: string; kind?: string }[] }) {
  await actorWith(input.actorCode, can.stock); // 到货入库: whoever runs the store — PUR, the MD, the engineers (朱总 2026-11-27)
  const po = await prisma.purchaseOrder.findUniqueOrThrow({ where: { no: input.poNo }, include: { serviceOrder: true } });
  if (po.status === "CANCELLED" || po.status === "RECEIVED") throw new Error(`PO_CLOSED:${po.no}`);
  if (!po.approvedAt) throw new Error(`PO_NOT_APPROVED:${po.no}`); // nothing is received on a PO the MD has not approved
  if (po.kind === "SUBCONTRACT") throw new Error(`PO_IS_SUBCONTRACT:${po.no}`); // the machine comes back on a 外协返回 IBTH (srm.returnFromPartner)
  const lines = po.lines as { lineNo: number; partSku?: string; vendorPartNo?: string; description: string; qty: number; unit: string; unitPrice: number; receivedQty: number }[];
  const take = input.received.filter((r) => r.qty > 0);
  if (!take.length) throw new Error("RECEIPT_EMPTY");
  for (const r of take) {
    const l = lines.find((x) => x.lineNo === r.lineNo);
    if (!l) throw new Error(`PO_LINE_NOT_FOUND:${r.lineNo}`);
    if (r.qty > l.qty - l.receivedQty + 1e-9) throw new Error(`RECEIPT_OVER:${r.lineNo}`);
  }
  // 入库必须有料号 (朱总 2026-11-15). A line whose part is not in the library is made into one from what the receipt
  // form shows for it (brand, maker's number, name — taken from the POTH, the person can correct them). Nothing is made
  // silently; lines that still have none are named.
  // 需求清单 v3 P0-06: a line that names no SKU but whose maker's number matches a part of the library is only a
  // suggestion — it goes into stock under that SKU once the person has ticked it, never silently.
  // 朱总 2026-12-25 "在入库时也要必须填库位": looked at before any part is made — a line whose part has no place yet (or is
  // not in the library yet) must say where the goods are put
  const noBin: string[] = [];
  for (const r of take) {
    if (r.bin?.trim()) continue;
    const l = lines.find((x) => x.lineNo === r.lineNo)!;
    const part = (await findPart(l.partSku).catch(() => null)) ?? (await findPart(l.vendorPartNo).catch(() => null)) ?? (await findPart(input.newParts?.find((x) => x.lineNo === r.lineNo)?.vendorPartNo).catch(() => null));
    if (!part?.binLocation) noBin.push(`#${r.lineNo}${part ? ` ${part.sku}` : ""}`);
  }
  if (noBin.length) throw new Error(`BIN_REQUIRED:${noBin.join("; ")}`);
  const missing: number[] = [], unconfirmed: string[] = [];
  for (const r of take) {
    const l = lines.find((x) => x.lineNo === r.lineNo)!;
    if (await findPart(l.partSku).catch(() => null)) continue;
    const guess = await findPart(l.vendorPartNo).catch(() => null);
    if (guess) { if (input.confirmedLines?.includes(r.lineNo)) { l.partSku = guess.sku; continue; } unconfirmed.push(`${r.lineNo}（${guess.sku}）`); continue; }
    const np = input.newParts?.find((x) => x.lineNo === r.lineNo);
    if (!np?.vendorPartNo?.trim() || !np.name?.trim()) { missing.push(r.lineNo); continue; }
    const made = (await findPart(np.vendorPartNo).catch(() => null)) ?? (await createPart({ brandCode: np.brandCode || undefined, vendorPartNo: np.vendorPartNo.trim(), name: np.name.trim(), unit: l.unit }));
    l.partSku = made.sku; l.vendorPartNo = l.vendorPartNo || made.vendorPartNo;
    await prisma.auditLog.create({ data: { actorId: (await prisma.employee.findUniqueOrThrow({ where: { code: input.actorCode } })).id, action: "PART_CREATED_ON_RECEIPT", target: made.sku, detail: { po: po.no, line: l.lineNo } } });
  }
  if (missing.length) throw new Error(`PO_LINE_NO_SKU:${missing.join("、")}`);
  if (unconfirmed.length) throw new Error(`PO_LINE_SKU_UNCONFIRMED:${unconfirmed.join("、")}`);
  const ib = await recordStockDoc({ actorCode: input.actorCode, direction: "IN", serviceOrderNo: po.serviceOrder?.no, supplierRef: input.supplierRef ?? po.supplierRef ?? undefined, costCurrency: po.currency, movedAt: input.movedAt, lines: take.map((r) => { const l = lines.find((x) => x.lineNo === r.lineNo)!; return { partSku: (l.partSku || l.vendorPartNo)!, qty: r.qty, batch: r.batch, bin: r.bin, unitCost: l.unitPrice }; }) }, { costFromPo: true });
  // the line keeps the library's SKU from now on, so the next receipt and the stock page agree on the part
  const skuOf = new Map(take.map((r, i) => [r.lineNo, ib.lines[i]?.part?.sku]));
  const updatedLines = lines.map((l) => { const r = take.find((x) => x.lineNo === l.lineNo); return r ? { ...l, partSku: skuOf.get(l.lineNo) ?? l.partSku, receivedQty: round2(l.receivedQty + r.qty) } : l; });
  const complete = updatedLines.every((l) => l.receivedQty + 1e-9 >= l.qty);
  await prisma.$transaction(async (tx) => {
    await tx.stockMovement.updateMany({ where: { no: ib.no }, data: { purchaseOrderId: po.id } });
    await tx.purchaseOrder.update({ where: { id: po.id }, data: { lines: updatedLines as unknown as Prisma.InputJsonValue, status: complete ? "RECEIVED" : "PARTIAL", attachments: input.attachments?.length ? ([...((po.attachments as unknown[] | null) ?? []), ...input.attachments] as Prisma.InputJsonValue) : undefined } });
  });
  // 入库即暂估: what came in is owed from today, invoice or not (dynamic import: srm already imports this file)
  await (await import("@/server/srm")).syncAccrual(po.id, input.movedAt ?? new Date());
  return { ibthNo: ib.no, status: complete ? "RECEIVED" : "PARTIAL" };
}
