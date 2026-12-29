/**
 * 门户进来的东西，系统自己往下办 (朱总 2026-12-02 13:55):
 *   "五金备件采购可以直接走到报价单；维修的机器走到 ERTH，必须要人工确认。"
 *
 *  物料询价 (ITEM_LIST): the list is read → every row gets a part number (the customer's code we learnt, a part on
 *    file, or a new part made from brand + maker's number) → a 国内贸易 order (QTTH) with the rows → what is not in
 *    stock goes on a PRTH (the order's own rule at creation). When purchasing has chosen the supplier's quote the
 *    customer's quote is drafted (cost = the chosen price, price = what this customer last paid, else the floor) and
 *    Sales is told it is ready: Sales looks at it and sends it — nothing goes to the customer before that.
 *  待修设备清单 (REPAIR_LIST): the list is read → each machine is matched to the customer's files (serial number, their
 *    own number, model + place when only one fits) → the request becomes a repair request with its machines, for a
 *    colleague to arrange the collection. The ERTH is written only when a colleague confirms the machines are in our
 *    hands (receiveRequest) — the system never writes it by itself.
 *
 * Nothing here decides a price for the customer or moves a machine. When the papers are not such a list, or cannot be
 * read, the request stays what it was: papers on the desk for a colleague.
 */
import { requestFrom } from "@/lib/portal";
import { Prisma } from "@prisma/client";
import { prisma } from "@/lib/db";
import { disagreements, type Reading } from "@/lib/intake";
import { readPapers, type IntakeFile } from "@/server/intake";
import { createPart, findPart } from "@/server/scm";
import { createServiceOrder } from "@/server/slm";
import { setQuoteLines } from "@/server/slm-docs";
import { marginFloor } from "@/server/modes";
import { audit } from "@/server/audit";
import type { ReqMachine } from "@/server/portal-desk";

export interface AutoLine { lineNo: number; customerCode?: string; brand?: string; partNo?: string; description: string; qty: number; unit: string; sku?: string; madeSku?: boolean; doubt?: boolean }
const clean = (v?: string | null) => (v ?? "").trim() || undefined;
async function desk() {
  const e = await prisma.employee.findFirst({ where: { active: true, role: "MD" }, orderBy: { code: "asc" }, include: { entity: true } });
  if (!e) throw new Error("NO_SERVICE_DESK");
  return e;
}
type Desk = Awaited<ReturnType<typeof desk>>;
const usOf = (d: Desk, locale: string) => ({ name: d.entity.nameEn, nameLocal: d.entity.nameLocal ?? undefined, taxId: d.entity.taxId ?? undefined, locale });

/** The documents of one kind in a reading, with the fields the two readings of a photo do not agree on. */
async function listsOf(files: IntakeFile[], note: string | undefined, d: Desk, locale: string, kind: Reading["kind"]) {
  const { first, second, twice } = await readPapers(files, note, usOf(d, locale));
  return first.documents.filter((x) => x.kind === kind && x.confidence >= 0.6).map((doc) => {
    const other = second?.documents.find((x) => x.kind === kind && x.files.join() === doc.files.join());
    return { doc, doubt: new Set([...doc.lowConfidence, ...(twice && other ? disagreements(doc, other) : [])]) };
  });
}

/** The part a row of a customer's list means: their code as we learnt it, a part on file, else a new part number. */
async function partFor(customerId: string, l: { customerCode?: string; brand?: string; partNo?: string; description: string; unit: string }): Promise<{ sku: string; made: boolean } | null> {
  if (l.customerCode) {
    const known = await prisma.customerPart.findUnique({ where: { customerId_code: { customerId, code: l.customerCode } } });
    const p = known ? await prisma.part.findUnique({ where: { id: known.partId }, select: { sku: true } }) : null;
    if (p) return { sku: p.sku, made: false };
  }
  const maker = clean(l.partNo);
  let part = maker ? await findPart(maker).catch(() => null) : null;
  let made = false;
  if (!part) {
    // 料号 = 品牌代码 + 厂家型号 (createPart). A row with no maker's number (a bolt, a hose) gets its specification as the number.
    const vendor = (maker ?? l.description).replace(/\s+/g, " ").trim().slice(0, 60);
    if (!vendor) return null;
    const brand = l.brand ? await prisma.brand.findFirst({ where: { OR: [{ name: { equals: l.brand, mode: "insensitive" } }, { code: { equals: l.brand, mode: "insensitive" } }, { nameZh: l.brand }] }, select: { code: true } }) : null;
    try { part = await createPart({ brandCode: brand?.code, vendorPartNo: vendor, name: [l.description, !brand && l.brand ? l.brand : "", maker && maker !== l.description ? maker : ""].filter(Boolean).join(" ").slice(0, 160), unit: l.unit }); made = true; }
    catch { part = await findPart(vendor).catch(() => null); } // made by someone else in the same moment
    if (!part) return null;
  }
  if (l.customerCode) await prisma.customerPart.upsert({ where: { customerId_code: { customerId, code: l.customerCode } }, create: { customerId, code: l.customerCode, partId: part.id }, update: {} }).catch(() => null);
  return { sku: part.sku, made };
}

/**
 * 物料询价: read the list, give every row a part number, open the trade order (its shortages go on a PRTH by the
 * order's own rule). Returns what was done, or null when the papers are not an item list.
 */
export async function autoItemList(requestId: string, files: IntakeFile[], locale = "th"): Promise<{ orderNo: string; inquiryNo: string | null; lines: AutoLine[] } | null> {
  if (!process.env.ANTHROPIC_API_KEY) return null;
  const r = await prisma.portalRequest.findUniqueOrThrow({ where: { id: requestId }, include: { customer: { select: { id: true, salesId: true } }, contact: { select: { portalLogin: true, name: true } } } });
  if (r.kind !== "FILES" || r.status !== "NEW" || r.orderNo) return null;
  const d = await desk();
  const lists = await listsOf(files, r.note ?? undefined, d, locale, "ITEM_LIST");
  const lines: AutoLine[] = [];
  for (const { doc, doubt } of lists) doc.lines.forEach((l, i) => {
    const description = clean(l.description) ?? clean(l.partNo);
    if (!description) return;
    const unsure = [...doubt].some((p) => p === `lines.${i}.partNo` || p === `lines.${i}.qty` || p === `lines.${i}`) || !(Number(l.qty) > 0);
    lines.push({ lineNo: lines.length + 1, customerCode: clean(l.customerCode), brand: clean(l.brand), partNo: clean(l.partNo), description, qty: Number(l.qty) > 0 ? Number(l.qty) : 1, unit: clean(l.unit) ?? "pcs", doubt: unsure || undefined });
  });
  if (!lines.length) return null;
  return carryItemList(requestId, lines);
}

/**
 * The rows of an item list, read from papers or typed by a KAM acting for the customer (朱总 2026-12-26), carried on:
 * every row gets a part number, the trade order is opened (its shortages go on a PRTH), the request says so. `by` is
 * who opens the order — the service desk for papers the system read, the KAM for rows it typed itself.
 */
export async function carryItemList(requestId: string, rows: AutoLine[], by?: { id: string; code: string }): Promise<{ orderNo: string; inquiryNo: string | null; lines: AutoLine[] } | null> {
  const r = await prisma.portalRequest.findUniqueOrThrow({ where: { id: requestId }, include: { customer: { select: { id: true, salesId: true } }, contact: { select: { portalLogin: true, name: true } } } });
  if (r.kind !== "FILES" || r.status !== "NEW" || r.orderNo) return null;
  const d = by ?? (await desk());
  const lines = rows.map((l, i) => ({ ...l, lineNo: i + 1 }));
  if (!lines.length) return null;
  const made: string[] = [];
  for (const l of lines) { const p = await partFor(r.customerId, l); if (p) { l.sku = p.sku; if (p.made) { l.madeSku = true; made.push(p.sku); } } }
  const text = (l: AutoLine) => [l.description, l.brand, l.partNo && l.partNo !== l.description ? l.partNo : "", l.customerCode ? `[${l.customerCode}]` : ""].filter(Boolean).join(" ");
  const order = await createServiceOrder({ createdByEmployeeCode: d.code, customerId: r.customerId, mode: "DOMESTIC_TRADE", assetCodes: [], customerRef: r.refNo ?? undefined, requestLines: lines.map((l) => ({ sku: l.sku, description: text(l), qty: l.qty, unit: l.unit })) });
  // the order belongs to the customer's own Sales person when it has one (the desk only opened it)
  if (r.customer.salesId) await prisma.serviceOrder.update({ where: { no: order.no }, data: { salesId: r.customer.salesId } });
  const inq = await prisma.purchaseInquiry.findFirst({ where: { serviceOrder: { no: order.no }, kind: "PARTS" }, orderBy: { createdAt: "desc" }, select: { no: true } });
  await prisma.portalRequest.update({ where: { id: r.id }, data: { status: "IN_HAND", orderNo: order.no, inquiryNo: inq?.no ?? null, lines: lines as unknown as Prisma.InputJsonValue } });
  await audit(d.id, "PORTAL_ITEM_LIST_AUTO", order.no, { by: by ? "kam" : "system", request: r.id, from: requestFrom(r), lines: lines.length, madeParts: made, inquiry: inq?.no ?? null, inDoubt: lines.filter((l) => l.doubt).map((l) => l.lineNo) });
  // everything in stock: nothing to ask a supplier — the quote can be drafted at once
  if (!inq) await draftTradeQuote(order.no).catch((e) => console.warn(`[portal] quote not drafted for ${order.no}: ${(e as Error).message.slice(0, 160)}`));
  return { orderNo: order.no, inquiryNo: inq?.no ?? null, lines };
}

/**
 * 报价已准备好: the customer's quote of a trade order, drafted — cost = the supplier price purchasing chose (same
 * currency only), price = what this customer last paid for the part when that still clears the floor, else the floor
 * price (cost ÷ (1 − floor) × 1.1, the quote page's own suggestion), 0 where there is no cost yet. A draft: the order
 * stays where it is and nothing goes to the customer until Sales sends the quote. Only when the order has no quote
 * lines yet — a quote a person wrote is never replaced.
 */
export async function draftTradeQuote(orderNo: string): Promise<number> {
  const o = await prisma.serviceOrder.findUniqueOrThrow({ where: { no: orderNo }, include: { lines: { select: { id: true } }, inquiries: { where: { kind: "PARTS", status: { in: ["COMPARED", "ORDERED"] } }, include: { quotes: { where: { selected: true } } } } } });
  if (o.mode !== "DOMESTIC_TRADE" || o.status !== "RECEIVED" || o.lines.length || !Array.isArray(o.requestLines)) return 0;
  const d = await desk(), floor = await marginFloor(o.mode);
  const cost = new Map<string, number>();
  for (const q of o.inquiries) { const sel = q.quotes[0]; if (!sel) continue; const fx = sel.currency === o.currency ? 1 : ((await (await import("@/server/fx")).convertAmount(1_000_000, sel.currency, o.currency)) ?? 0) / 1_000_000; if (!(fx > 0)) continue; /* no rate on file: no cost, never a wrong one */ for (const il of q.lines as unknown as { lineNo: number; partSku?: string }[]) { const p = (sel.lines as unknown as { lineNo: number; unitPrice: number }[]).find((x) => x.lineNo === il.lineNo)?.unitPrice; if (il.partSku && p != null && p > 0) cost.set(il.partSku, Math.round(p * fx * 100) / 100); } }
  const lines = [];
  for (const r of o.requestLines as unknown as { sku?: string; description: string; qty: number; unit: string }[]) {
    const c = r.sku ? cost.get(r.sku) : undefined;
    const last = r.sku ? await prisma.quoteLine.findFirst({ where: { part: { sku: r.sku }, unitPrice: { gt: 0 }, serviceOrder: { customerId: o.customerId, currency: o.currency, id: { not: o.id }, status: { in: ["IN_PROGRESS", "ACCEPTANCE_PENDING", "ACCEPTED", "INVOICED", "CLOSED"] } } }, orderBy: { serviceOrder: { reportedAt: "desc" } }, select: { unitPrice: true } }) : null;
    const min = c != null && floor < 1 ? c / (1 - floor) : 0, was = last ? Number(last.unitPrice) : 0;
    const price = was > 0 && was >= min ? was : min > 0 ? Math.ceil(min * 1.1) : was;
    lines.push({ partSku: r.sku, description: r.description, qty: Number(r.qty), unit: r.unit || "pcs", unitPrice: Math.round(price * 100) / 100, ...(c != null ? { unitCost: c } : {}) });
  }
  if (!lines.length) return 0;
  await setQuoteLines({ serviceOrderNo: o.no, actorCode: d.code, lines, hold: true });
  await audit(d.id, "TRADE_QUOTE_DRAFTED", o.no, { by: "system", lines: lines.length, priced: lines.filter((l) => l.unitPrice > 0).length });
  return lines.length;
}

/**
 * 待修设备清单: read the list and match every machine to the customer's files. The request becomes a repair request
 * (kind REPAIR, status NEW) with one line a machine; a machine we cannot match is filed when it is collected. Returns
 * the machines, or null when the papers are not such a list.
 */
export async function autoRepairList(requestId: string, files: IntakeFile[], customerIds: string[], locale = "th"): Promise<ReqMachine[] | null> {
  if (!process.env.ANTHROPIC_API_KEY) return null;
  const r = await prisma.portalRequest.findUniqueOrThrow({ where: { id: requestId }, include: { contact: { select: { portalLogin: true, name: true } } } });
  if (r.kind !== "FILES" || r.status !== "NEW") return null;
  const d = await desk();
  const lists = await listsOf(files, r.note ?? undefined, d, locale, "REPAIR_LIST");
  const machines: ReqMachine[] = [];
  for (const { doc, doubt } of lists) for (const [i, m] of (doc.machines ?? []).entries()) {
    const serial = clean(m.serialNumber), no = clean(m.customerAssetNo), model = clean(m.model);
    const mine = { customerId: { in: customerIds }, status: { not: "RETIRED" as const } };
    // the serial number is the machine; then the customer's own number we noted before; then the model in that place, when only one fits
    let hit = serial ? await prisma.asset.findFirst({ where: { ...mine, serialNumber: { equals: serial, mode: "insensitive" } }, select: { id: true, code: true, serialNumber: true, customerAssetNo: true } }) : null;
    if (!hit && no) hit = await prisma.asset.findFirst({ where: { ...mine, customerAssetNo: { equals: no, mode: "insensitive" } }, select: { id: true, code: true, serialNumber: true, customerAssetNo: true } });
    if (!hit && model) {
      const key = model.split(/\s+/)[0];
      const same = await prisma.asset.findMany({ where: { ...mine, model: { code: { equals: key, mode: "insensitive" } }, ...(clean(m.location) ? { location: { contains: clean(m.location)!.replace(/\s+/g, ""), mode: "insensitive" as const } } : {}) }, select: { id: true, code: true, serialNumber: true, customerAssetNo: true }, take: 2 });
      if (same.length === 1 && clean(m.location)) hit = same[0];
    }
    if (hit && no && !hit.customerAssetNo) await prisma.asset.update({ where: { id: hit.id }, data: { customerAssetNo: no } }); // next time their number finds it
    const unsure = [...doubt].some((p) => p.startsWith(`machines.${i}`));
    machines.push({ line: machines.length + 1, type: m.equipmentType, brand: clean(m.brand), model, serial: hit?.serialNumber ?? serial, doubt: unsure || undefined, state: hit ? "ours" : "noSerial", assetCode: hit?.code, customerNo: no, location: clean(m.location), fault: clean(m.fault) });
  }
  if (!machines.length) return null;
  await prisma.portalRequest.update({ where: { id: r.id }, data: { kind: "REPAIR", machines: machines as unknown as Prisma.InputJsonValue } });
  await audit(d.id, "PORTAL_REPAIR_LIST_AUTO", r.id, { by: "system", from: requestFrom(r), machines: machines.length, matched: machines.filter((m) => m.assetCode).map((m) => m.assetCode) });
  return machines;
}
