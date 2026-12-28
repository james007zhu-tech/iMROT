/**
 * Execution documents under a QTTH: INTH inspection · quote lines · RPTH/PMTH jobs · acceptance.
 * Each one appends an event to every asset it concerns and registers its number in Document.
 */
import { draftConclusion, langOf } from "@/lib/inth-conclusion";
import { fifoOf, systemCost } from "./fifo";
import { assertNotSettled } from "./job-cost";
import { draftOvertimeFromWork } from "@/server/overtime";
import { fxFields, rateForNew } from "@/server/fx";
import { audit } from "@/server/audit";
import { can, hasRole } from "@/lib/caps";
import { mayOpenOrder, mayAccept } from "@/server/scope";
import { isTradeMode, isConsultingMode } from "@/lib/modes";
import { localIso } from "@/lib/dates";
import { EXPORT_VAT_RATE, isChargeKind } from "@/lib/export";
import { z } from "zod";
import { findPart, issueNeeds, recordStockDoc, resolveParts, stockOnHand } from "@/server/scm";
import { openOrderFor, verifySerial } from "@/server/asset-first";
import { prisma } from "@/lib/db";
import { finishGap, workGap, videoGap } from "@/lib/work-gate";
import { mediaKindOf, uniqueMedia } from "@/lib/media";
import { openJob } from "@/lib/drafts";
import { allocateNumber } from "@/lib/numbering-db";
import { totals } from "@/lib/money";
import { assetStatusForWork, canTransitionAsset } from "@/lib/lifecycle";
import { belowMinLines, costTotal, marginApprovalFor, marginPct, missingCostLines } from "@/lib/margin";
import { marginFloor } from "@/server/modes";
import { assertNotLocked, progressOrder } from "@/server/slm";
import { Prisma, type AssetStatus } from "@prisma/client";

const TestRow = z.object({ key: z.string().optional(), test: z.string(), criterion: z.string().optional(), result: z.string().optional(), recordId: z.string().optional(), pass: z.boolean().optional() });
/** What the repair will need, as the engineer sees it at inspection (internal, not on the report). */
export const NeedRow = z.object({ kind: z.enum(["PART", "LABOUR"]), /** the cost as it was written when it was not in the order's currency (agent-api `needsInOrderCurrency`): unitCost is already converted */ currency: z.string().length(3).optional(), origUnitCost: z.number().nonnegative().optional(), fxRate: z.number().positive().optional(), partSku: z.string().optional(), vendorPartNo: z.string().optional(), description: z.string().min(1), descriptionLocal: z.string().optional(), qty: z.number().positive(), unit: z.string().default("pcs"), /** 预估成本 (流程简化 第 3 步): what one unit is expected to cost us — the inspector's estimate; empty on a catalogue part = the system's own cost */ unitCost: z.number().min(0).optional() });
export type InspectionNeed = z.infer<typeof NeedRow> & { onHand?: number; short?: number };

// ───────────── INTH ─────────────

export const InspectionInput = z.object({
  /** empty = opened from the ATH: the system finds the machine's open QTTH, or keeps the INTH with the machine until one is opened */
  serviceOrderNo: z.string().optional(),
  assetCode: z.string(),
  engineerCode: z.string(),
  inspectedAt: z.coerce.date().optional(),
  symptoms: z.string().optional(),
  conditions: z.string().optional(),
  findings: z.string().optional(),
  probableCause: z.string().optional(),
  recommendation: z.string().optional(),
  repairPlan: z.string().optional(),
  tests: z.array(TestRow).optional(),
  instruments: z.string().optional(),
  openIssues: z.string().optional(),
  conclusion: z.string().optional(),
  attachments: z.array(z.object({ name: z.string(), url: z.string() })).optional(),
  location: z.enum(["SITE", "WORKSHOP"]).optional(),
  attachmentRefs: z.string().optional(),
  needs: z.array(NeedRow).optional(),
  draft: z.boolean().default(false),
});

/** Stock check for the needs: parts in the catalogue get onHand and short; labour and free-text parts are left as typed. */
export async function checkNeedsStock(needs: z.infer<typeof NeedRow>[]): Promise<InspectionNeed[]> {
  const out: InspectionNeed[] = [];
  for (const n of needs) {
    if (n.kind !== "PART" || !n.partSku) { out.push(n); continue; }
    const part = await findPart(n.partSku);
    if (!part) { out.push({ ...n, onHand: 0, short: n.qty }); continue; }
    const rows = await prisma.stockMovement.groupBy({ by: ["direction"], where: { partId: part.id }, _sum: { qty: true } });
    const sum = (dir: "IN" | "OUT") => Number(rows.find((r) => r.direction === dir)?._sum.qty ?? 0);
    const onHand = sum("IN") - sum("OUT");
    out.push({ ...n, vendorPartNo: n.vendorPartNo ?? part.vendorPartNo, onHand, short: Math.max(0, n.qty - onHand) });
  }
  return out;
}

/**
 * 预估成本 of the needs (流程简化 第 3 步): every row at what the inspector wrote; a catalogue part left empty at the system's
 * own cost (next batch out, else the last purchase). Rows with neither are named — the report is not issued without them.
 */
export async function costNeeds<T extends { kind: string; partSku?: string; qty: number; unitCost?: number }>(needs: T[]): Promise<{ rows: T[]; total: number; missing: number[] }> {
  const parts = await resolveParts(needs.map((n) => n.partSku).filter((x): x is string => !!x));
  const fifo = await fifoOf([...parts.found.values()].map((x) => x.id));
  const missing: number[] = [];
  const rows = needs.map((n, i) => {
    if (n.unitCost != null) return n;
    const part = n.partSku ? parts.found.get(n.partSku.trim()) : undefined, sys = part ? systemCost(fifo.get(part.id))?.cost : undefined;
    if (!sys) { missing.push(i + 1); return n; }
    return { ...n, unitCost: sys };
  });
  return { rows, total: Math.round(rows.reduce((s, n) => s + n.qty * (n.unitCost ?? 0), 0) * 100) / 100, missing };
}

/**
 * 同一个 ERTH 只能有一个 INTH (朱总 2026-11-30: 同一台设备同一时间段出现了两张 INTH). The issued inspection report a machine
 * already has for its present stay: on this order (or, with no order, on the machine alone), written since the machine
 * was last received. A second one is not written; what is found later is added to the one that stands — the form opens
 * it (server/amend.ts). A machine that comes in again gets a new ERTH, and with it a new INTH. Times are the system's
 * own (when the papers were registered), not the ones typed on the forms.
 */
export async function standingInspection(assetId: string, orderId: string | null): Promise<string | null> {
  const received = await prisma.assetEvent.findFirst({ where: { assetId, type: "RECEIVED_WORKSHOP" }, orderBy: { createdAt: "desc" }, select: { createdAt: true } });
  if (!orderId && !received) return null; // a machine looked at on site, with no order and no ERTH: nothing to count against
  const found = await prisma.inspection.findMany({ where: { assetId, draft: false, serviceOrderId: orderId }, select: { no: true } });
  if (!found.length) return null;
  const papers = await prisma.document.findMany({ where: { no: { in: found.map((x) => x.no) }, voidedAt: null, ...(received ? { issuedAt: { gte: received.createdAt } } : {}) }, orderBy: { issuedAt: "desc" }, select: { no: true } });
  return papers[0]?.no ?? null;
}

export async function createInspection(input: z.input<typeof InspectionInput>) {
  const d = InspectionInput.parse(input);
  const [asset, eng] = await Promise.all([
    prisma.asset.findUniqueOrThrow({ where: { code: d.assetCode } }),
    prisma.employee.findUniqueOrThrow({ where: { code: d.engineerCode } }),
  ]);
  // 设备优先: the INTH is opened from the ATH; it belongs to the order named, else to the machine's open QTTH, else to the machine alone
  const order = d.serviceOrderNo ? await prisma.serviceOrder.findUniqueOrThrow({ where: { no: d.serviceOrderNo } }) : await openOrderFor(prisma, asset.id);
  if (order && !(await prisma.serviceOrderAsset.findUnique({ where: { serviceOrderId_assetId: { serviceOrderId: order.id, assetId: asset.id } } }))) throw new Error(`ASSET_NOT_ON_ORDER:${asset.code}`);
  // Inspection comes before the work (trial finding 2026-11-14: an INTH was accepted after the PMTH it should have preceded).
  // Once this machine has an RPTH or PMTH on the order, a new INTH is refused; what is found afterwards belongs to a new order.
  if (order) {
    const done = await prisma.repairJob.findFirst({ where: { serviceOrderId: order.id, assetId: asset.id }, orderBy: { no: "desc" }, select: { no: true } });
    const continuing = await prisma.inspection.count({ where: { serviceOrderId: order.id, assetId: asset.id, draft: true } });
    if (done && !continuing) throw new Error(`INSPECTION_AFTER_WORK:${done.no}`);
  }
  { const standing = await standingInspection(asset.id, order?.id ?? null); if (standing) throw new Error(`INTH_EXISTS:${standing}`); } // one INTH per ERTH: the one that stands is corrected instead
  // A saved draft of this order and asset is continued (same INTH number); its blanks replace what was there.
  const open = await prisma.inspection.findFirst({ where: { serviceOrderId: order?.id ?? null, assetId: asset.id, draft: true }, orderBy: { no: "desc" } });
  let needs = d.needs ? (d.draft ? d.needs : await checkNeedsStock(d.needs)) : undefined;
  // 流程简化 第 3 步: our own repair is quoted from this report — it says what we will do and what that costs us
  let estimatedCost: number | undefined;
  if (!d.draft && order?.mode === "REPAIR") {
    if (!d.repairPlan?.trim()) throw new Error("INTH_PLAN_REQUIRED");
    const costed = await costNeeds(needs ?? []);
    if (!costed.rows.length) throw new Error("INTH_COST_REQUIRED");
    if (costed.missing.length) throw new Error(`INTH_COST_ROWS:${costed.missing.join("、")}`);
    needs = costed.rows; estimatedCost = costed.total;
  }
  const made = await prisma.$transaction(async (tx) => {
    const v = <T,>(x: T | undefined) => (open ? (x ?? null) : x);
    const data = {
      engineerId: eng.id, inspectedAt: d.inspectedAt ?? open?.inspectedAt ?? undefined,
      symptoms: v(d.symptoms), conditions: v(d.conditions), findings: v(d.findings), probableCause: v(d.probableCause),
      recommendation: v(d.recommendation), repairPlan: v(d.repairPlan?.trim() || undefined), ...(estimatedCost != null ? { estimatedCost } : {}), tests: (open ? d.tests ?? [] : d.tests) as Prisma.InputJsonValue | undefined, instruments: d.instruments,
      // 结论由系统先写好 (朱总 2026-12-28): an issued report that arrives without one gets it from what the report already says
      openIssues: v(d.openIssues), conclusion: v(d.conclusion?.trim() || (d.draft ? undefined : draftConclusion({ findings: d.findings, cause: d.probableCause, plan: d.repairPlan?.trim() || d.recommendation, parts: (needs ?? []).filter((n) => n.kind !== "LABOUR" && n.description && Number(n.qty) > 0).map((n) => `${n.description} ×${n.qty}`) }, langOf(`${d.findings ?? ""}${d.probableCause ?? ""}`)) || undefined)),
      attachments: (d.attachments?.length ? [...((open?.attachments as unknown[] | null) ?? []), ...d.attachments] : open?.attachments ?? undefined) as Prisma.InputJsonValue | undefined,
      location: v(d.location), attachmentRefs: d.attachmentRefs, draft: d.draft,
      needs: (open ? needs ?? [] : needs) as Prisma.InputJsonValue | undefined,
    };
    const no = open?.no ?? (await allocateNumber(tx, { prefix: "IN", createdByEmployeeCode: eng.code, entityId: order?.entityId ?? asset.entityId }));
    const insp = open
      ? await tx.inspection.update({ where: { id: open.id }, data })
      : await tx.inspection.create({ data: { ...data, no, serviceOrderId: order?.id ?? null, assetId: asset.id } });
    if (d.draft) return insp; // nothing registered yet: no report, no timeline entry, the order does not move
    await tx.document.create({ data: { no, type: "IN", entityId: order?.entityId ?? asset.entityId, countryCode: no.slice(2, 4), customerId: order?.customerId ?? asset.customerId, serviceOrderId: order?.id ?? null, createdById: eng.id, templateCode: "08" } });
    if (order) await progressOrder(tx, order, "DIAGNOSING", eng.id, no);
    await tx.assetEvent.create({
      data: {
        assetId: asset.id, type: "INSPECTED", actorId: eng.id, serviceOrderId: order?.id ?? null, sourceDocNo: no,
        summary: `${d.probableCause ?? d.findings ?? ""}`,
        payload: { findings: d.findings, probableCause: d.probableCause, recommendation: d.recommendation, tests: d.tests, needs } as Prisma.InputJsonValue,
      },
    });
    return insp;
  });
  // 流程简化 第 3 步 (开发说明 §3.4): the report is issued → the order's quote is drafted from its estimate and waits for Sales — whoever issued it, from whichever door
  const drafted = estimatedCost != null && order ? await (await import("@/server/auto-quote")).quoteFromInspections(order.no, made.no).catch((e) => { console.warn(`[quote] not drafted from ${made.no}: ${(e as Error).message.slice(0, 160)}`); return null; }) : null;
  return Object.assign(made, { drafted });
}

// ───────────── Quote lines on the QTTH ─────────────

export const QuoteLinesInput = z.object({
  serviceOrderNo: z.string(),
  actorCode: z.string(),
  vatRate: z.number().min(0).max(1).optional(),
  lines: z.array(z.object({
    assetCode: z.string().optional(),
    partSku: z.string().optional(),
    description: z.string(),
    descriptionLocal: z.string().optional(),
    qty: z.number().positive(),
    unit: z.string().default("pcs"),
    unitPrice: z.number().min(0),
    customerDocNo: z.string().max(80).nullable().optional(), /// 客户单据编号: the customer's own number for this line. null = none; left out = keep what the line had
    leadDays: z.number().int().min(0).max(999).nullable().optional(), /// 工期（天）: on the quotation, per line. null = none; left out = keep what the line had (a caller that does not know the field must not wipe it)
    unitCost: z.number().min(0).optional(), /// cost for the margin; defaults to the part's last purchase cost (partner work: the selected partner quote)
    charge: z.string().optional(), /// 国际贸易: this line is a cost of the Incoterm (freight, insurance …), not goods — src/lib/export.ts
  })).min(1),
  warrantyDays: z.number().int().min(0).optional(), /// what we promise the customer; partner work carries the same days on the POTH
  /** a draft the system prepared (朱总 2026-12-02: "报价已准备好，由销售确认是否发出"): the lines are saved, the order does not move and nothing goes to the customer — Sales saving the quote is what sends it */
  hold: z.boolean().optional(),
});

/**
 * Partner work: the selected partner quote is the repair's cost, per machine (PRTH lines carry the asset code).
 * Returns asset code → cost in the quote's currency; empty for in-house orders.
 */
export async function partnerCostByAsset(db: Prisma.TransactionClient | typeof prisma, orderId: string): Promise<Map<string, number>> {
  const inqs = await db.purchaseInquiry.findMany({ where: { serviceOrderId: orderId, kind: "SUBCONTRACT", status: { in: ["COMPARED", "ORDERED"] } }, include: { quotes: { where: { selected: true } } } });
  const out = new Map<string, number>();
  for (const inq of inqs) {
    const q = inq.quotes[0];
    if (!q) continue;
    const il = inq.lines as { lineNo: number; assetCode?: string }[];
    for (const l of q.lines as { lineNo: number; qty: number; unitPrice: number }[]) {
      const code = il.find((x) => x.lineNo === l.lineNo)?.assetCode;
      if (code) out.set(code, (out.get(code) ?? 0) + Math.round(l.qty * l.unitPrice * 100) / 100);
    }
  }
  return out;
}

/** Put each machine's partner cost on its first quote line that has no cost of its own (the other lines keep theirs). */
export function spreadPartnerCost<T extends { assetCode?: string | null; qty: number; unitCost?: number | null }>(lines: T[], costs: Map<string, number>): T[] {
  const used = new Set<string>();
  return lines.map((l) => {
    if (!l.assetCode || !costs.has(l.assetCode) || used.has(l.assetCode) || l.unitCost != null) return l;
    used.add(l.assetCode);
    return { ...l, unitCost: Math.round((costs.get(l.assetCode)! / l.qty) * 100) / 100 };
  });
}

/** Replaces the whole line set (a quote is re-issued, never patched) and recomputes totals in order currency + CNY. */
export async function setQuoteLines(input: z.input<typeof QuoteLinesInput>) {
  const d = QuoteLinesInput.parse(input);
  const order = await prisma.serviceOrder.findUniqueOrThrow({ where: { no: d.serviceOrderNo }, include: { entity: true, assets: true } });
  const actor = await prisma.employee.findUniqueOrThrow({ where: { code: d.actorCode } });
  // 开票前可改价格和成本 (朱总 2026-11-28: "在开发票之前，应该是允许修改报价单价格和成本的…请留下这个灵活性").
  // Until an invoice stands on the order the quote may still be revised. Before acceptance that was already so. After
  // acceptance the order stays locked for everything else — stock, purchasing, what was delivered — and the lock gives
  // way here only: the MD may change unit prices, costs and wording; the lines themselves and their quantities are
  // what the customer accepted and stay. A cost recognised before the change is recognised again.
  const billed = (await prisma.taxInvoice.count({ where: { serviceOrderId: order.id, voidedAt: null } })) + (await prisma.invoice.count({ where: { serviceOrderId: order.id, cancelledAt: null } })) > 0;
  const open = ["RECEIVED", "ASSIGNED", "DIAGNOSING", "QUOTE_PENDING", "IN_PROGRESS", "ACCEPTANCE_PENDING", "ACCEPTED"].includes(order.status);
  if (!open && !billed) assertNotLocked(order); // a declined or closed order is locked as before
  if (billed || !open) throw new Error(`QUOTE_AFTER_INVOICE:${order.no}`);
  const afterAcceptance = !!order.lockedAt;
  if (afterAcceptance && !hasRole(actor, "MD")) throw new Error(`QUOTE_LOCKED_MD:${order.no}`);
  if (!(await mayOpenOrder(actor, order.id))) throw new Error("NO_PERMISSION");
  // 只有销售和 MD 定价 (需求清单 v3 P0-04). The shop floor and 内勤 save what the job needs — parts, quantities, hours,
  // wording; the prices already on the quote stay as they are, new lines carry none, and the quote goes nowhere:
  // it waits for sales. Once the customer has the quote, only sales changes it.
  const itemsOnly = !can.editPrice(actor);
  if (itemsOnly) {
    if (!hasRole(actor, "ENGINEER")) throw new Error("NO_PERMISSION");
    if (!["RECEIVED", "ASSIGNED", "DIAGNOSING"].includes(order.status)) throw new Error("QUOTE_PRICED_SALES_ONLY");
    const before = await prisma.quoteLine.findMany({ where: { serviceOrderId: order.id }, include: { part: { select: { sku: true } } } });
    const left = [...before];
    d.lines = d.lines.map((l) => {
      const at = left.findIndex((b) => (l.partSku && b.part?.sku === l.partSku.trim()) || b.description === l.description);
      const b = at >= 0 ? left.splice(at, 1)[0] : undefined;
      return { ...l, unitPrice: b ? Number(b.unitPrice) : 0, unitCost: b?.unitCost != null ? Number(b.unitCost) : undefined };
    });
  }
  // 谁来修 (朱总 2026-12-16): a repair whose mode the system filled in does not go to the customer before a person says who repairs it
  if (!itemsOnly && !d.hold && (order.mode === "REPAIR" || order.mode === "PARTNER_REPAIR") && !order.modeSetAt && ["RECEIVED", "ASSIGNED", "DIAGNOSING"].includes(order.status)) throw new Error(`MODE_NOT_SET:${order.no}`);
  // 国际贸易: an export is zero-rated (src/lib/export.ts — until the accountant says otherwise)
  const vatRate = d.vatRate ?? (order.mode === "INTERNATIONAL_TRADE" ? EXPORT_VAT_RATE : Number(order.entity.vatRate));
  const t = totals(d.lines.map((l) => ({ qty: l.qty, unitPrice: l.unitPrice })), vatRate);
  const fxr = await rateForNew(order.currency), fx = fxr?.rateToCny; // 中国银行价 (or 财务手工价) of today, kept on the quote with its day
  const parts = await resolveParts(d.lines.map((l) => l.partSku).filter((s): s is string => !!s));
  const partnerCosts = order.mode === "PARTNER_REPAIR" ? await partnerCostByAsset(prisma, order.id) : new Map<string, number>();
  // 报价单成本必填 (MD 2026-11-17 18:29): a quote without cost has no margin. Whoever may see what we paid gets the last
  // purchase price where they wrote nothing; Sales writes its own estimate on every line — a line without one is refused.
  // 派修单 v4 第 2 条 (supersedes "Sales estimates"): Sales neither sees nor writes a cost. For Sales the cost of a line is
  // what the MD / finance wrote on that line before, else the part's last purchase cost — taken here, never shown. A
  // line that has neither is 待补成本: the lines are saved, the quote does not go out until the MD or finance fills it.
  // 朱总 2026-11-18 (supersedes 待补成本): Sales may estimate. Where the system has a cost — one the MD / finance wrote on
  // the line, or the part's last purchase cost — that stands and Sales does not see it. Where it has none (labour,
  // freight, a part never bought), Sales writes its own estimate; the line is marked 预估. The invoice does not rest on
  // any of this: the real cost is read from the system and recognised by finance or the MD (src/server/job-cost.ts).
  const seesCost = can.cost(actor) || can.margin(actor);
  // N-41: the cost the system hands over is the next batch to go out (first in, first out); with no batch in stock, the last purchase price
  const fifo = await fifoOf([...parts.found.values()].map((x) => x.id));
  const lastCostOf = (l: { partSku?: string | null }) => { const part = l.partSku ? parts.found.get(l.partSku.trim()) : undefined; return part ? systemCost(fifo.get(part.id))?.cost || undefined : undefined; };
  let est: boolean[] = d.lines.map(() => false);
  if (!itemsOnly && !seesCost) {
    const before = await prisma.quoteLine.findMany({ where: { serviceOrderId: order.id }, include: { part: { select: { sku: true } } } }), left = [...before];
    const next = d.lines.map((l) => {
      const at = left.findIndex((b) => (l.partSku && b.part?.sku === l.partSku.trim()) || (!l.partSku && b.description === l.description));
      const b = at >= 0 ? left.splice(at, 1)[0] : undefined;
      const sys = b && !b.costEst && b.unitCost != null ? Number(b.unitCost) : lastCostOf(l);
      if (sys != null) return { line: { ...l, unitCost: sys }, est: false };
      return { line: { ...l, unitCost: l.unitCost ?? (b?.costEst && b.unitCost != null ? Number(b.unitCost) : undefined) }, est: true };
    });
    d.lines = next.map((n) => n.line); est = next.map((n) => n.est && n.line.unitCost != null);
  }
  const noCost = !itemsOnly && order.mode !== "PARTNER_REPAIR" ? d.lines.map((l, i) => (l.qty > 0 && l.unitCost == null && !lastCostOf(l) ? i + 1 : 0)).filter(Boolean) : [];
  if (noCost.length) throw new Error(`${seesCost ? "QUOTE_COST_REQUIRED" : "QUOTE_EST_REQUIRED"}:${noCost.join("、")}`);
  const costPending: number[] = [];
  const costed = spreadPartnerCost(d.lines.map((l) => ({ assetCode: l.assetCode, qty: l.qty, unitPrice: l.unitPrice, unitCost: l.unitCost ?? lastCostOf(l) })), partnerCosts);
  // 两道独立的检查 (v5 P0-2): the whole quote against the margin floor, and every line against its 最低售价
  const floorNow = await marginFloor(order.mode);
  const gap = missingCostLines(costed);
  const cost = costTotal(costed), pct = marginPct(costed), approval = gap.length ? "NO_COST" : belowMinLines(costed.filter((_, i) => !isChargeKind(d.lines[i].charge)), floorNow).length ? "PENDING" : marginApprovalFor(pct, floorNow); // freight and the other costs of an Incoterm are often passed on at cost: they count in the margin of the whole quote, not line by line

  // 需求清单 v3 P0-07: what is quoted changed after the customer's PO was confirmed → the PO on file no longer says
  // what will be delivered. Mark it; delivery waits until the PO is confirmed again (confirmCustomerPo clears the mark).
  const sig = (ls: { sku?: string | null; description: string; qty: unknown }[]) => ls.map((l) => `${l.sku?.trim() || l.description.trim()}|${Number(l.qty)}`).sort().join("\n");
  if (afterAcceptance) {
    const was = await prisma.quoteLine.findMany({ where: { serviceOrderId: order.id }, orderBy: { lineNo: "asc" }, include: { part: { select: { sku: true } } } });
    const same = was.length === d.lines.length && was.every((b, i) => Math.abs(Number(b.qty) - d.lines[i].qty) < 1e-9 && (b.part?.sku ?? "") === (d.lines[i].partSku ? parts.found.get(d.lines[i].partSku!.trim())?.sku ?? d.lines[i].partSku!.trim() : ""));
    if (!same) throw new Error(`QUOTE_LOCKED_ITEMS:${order.no}`);
  }
  const poStale = Array.isArray(order.poLines) && order.poLines.length > 0 && order.status !== "QUOTE_PENDING"
    && sig((await prisma.quoteLine.findMany({ where: { serviceOrderId: order.id }, include: { part: { select: { sku: true } } } })).map((l) => ({ sku: l.part?.sku, description: l.description, qty: l.qty }))) !== sig(d.lines.map((l) => ({ sku: l.partSku ? parts.found.get(l.partSku.trim())?.sku ?? l.partSku : null, description: l.description, qty: l.qty })));

  return prisma.$transaction(async (tx) => {
    if (poStale) await tx.serviceOrder.update({ where: { id: order.id }, data: { poStaleAt: new Date() } });
    // 工期 survives a re-save by a caller that does not send it: taken from the line that stood at the same place with the same wording
    const stood = await tx.quoteLine.findMany({ where: { serviceOrderId: order.id }, select: { lineNo: true, description: true, leadDays: true, customerDocNo: true } });
    const was = (l: { description: string }, i: number) => stood.find((b) => b.lineNo === i + 1 && b.description === l.description);
    const leadOf = (l: { leadDays?: number | null; description: string }, i: number) => (l.leadDays !== undefined ? l.leadDays : was(l, i)?.leadDays ?? null);
    const docNoOf = (l: { customerDocNo?: string | null; description: string }, i: number) => (l.customerDocNo !== undefined ? l.customerDocNo?.trim() || null : was(l, i)?.customerDocNo ?? null);
    await tx.quoteLine.deleteMany({ where: { serviceOrderId: order.id } });
    await tx.quoteLine.createMany({
      data: d.lines.map((l, i) => {
        const part = l.partSku ? parts.found.get(l.partSku.trim()) : undefined;
        return {
          serviceOrderId: order.id, lineNo: i + 1, assetCode: l.assetCode, partId: part?.id, description: l.description,
          descriptionLocal: l.descriptionLocal, qty: l.qty, unit: l.unit, unitPrice: l.unitPrice, leadDays: leadOf(l, i), customerDocNo: docNoOf(l, i),
          amount: Math.round(l.qty * l.unitPrice * 100) / 100, costRef: (part ? systemCost(fifo.get(part.id))?.cost : undefined) ?? undefined, unitCost: costed[i].unitCost, costEst: est[i],
          charge: order.mode === "INTERNATIONAL_TRADE" && isChargeKind(l.charge) ? l.charge : null,
        };
      }),
    });
    const updated = await tx.serviceOrder.update({
      where: { id: order.id },
      data: {
        subtotal: t.subtotal, vatAmount: t.vatAmount, total: t.total, ...fxFields(fxr), totalCny: fx ? Math.round(t.total * Number(fx) * 100) / 100 : undefined,
        costTotal: cost, marginPct: pct, marginApproval: approval, marginApprovedById: null, marginApprovedAt: null, marginNote: null,
        ...(itemsOnly ? {} : { quoteSource: null }), // a draft the system made is marked again by the system (server/auto-quote.ts); a person's quote carries no mark
        ...(d.warrantyDays !== undefined ? { warrantyDays: d.warrantyDays } : {}),
        // a revised quote is another cost picture: what finance / the MD recognised before no longer stands
        ...(order.costConfirmedAt ? { costConfirmedAt: null, costConfirmedBy: null, costActual: null, costDetail: Prisma.DbNull } : {}),
      },
    });
    if (order.status !== "RECEIVED" && order.status !== "ASSIGNED" && order.status !== "DIAGNOSING" && order.status !== "QUOTE_PENDING" && !itemsOnly)
      await audit(actor.id, afterAcceptance ? "QUOTE_REVISED_AFTER_ACCEPTANCE" : "QUOTE_REVISED_AFTER_PO", order.no, { status: order.status, total: { from: Number(order.total ?? 0), to: t.total }, cost: { from: Number(order.costTotal ?? 0), to: cost }, marginPct: pct, costRecognitionCleared: !!order.costConfirmedAt }, tx);
    for (const link of itemsOnly || costPending.length ? [] : order.assets) {
      await tx.assetEvent.create({ data: { assetId: link.assetId, type: "QUOTED", actorId: actor.id, serviceOrderId: order.id, sourceDocNo: order.no, summary: `${order.currency} ${t.total.toFixed(2)} · ${d.lines.length} lines`, payload: { ...t, costTotal: cost, marginPct: pct, marginApproval: approval } as unknown as Prisma.InputJsonValue } });
    }
    if (itemsOnly) { await audit(actor.id, "QUOTE_ITEMS", order.no, { lines: d.lines.length }, tx); return Object.assign(updated, { costPending: [] as number[] }); }
    if (costPending.length) { await audit(actor.id, "QUOTE_COST_PENDING", order.no, { lines: costPending }, tx); return Object.assign(updated, { costPending }); } // saved; it goes out once the cost is in
    if (d.hold) { await audit(actor.id, "QUOTE_DRAFTED", order.no, { lines: d.lines.length, total: t.total }, tx); return Object.assign(updated, { costPending: [] as number[] }); }
    await tx.serviceOrder.update({ where: { id: order.id }, data: { priceHint: null, priceHintById: null, priceHintAt: null } });
    await progressOrder(tx, order, "QUOTE_PENDING", actor.id);
    return Object.assign(updated, { costPending: [] as number[] });
  });
}

// ───────────── RPTH / PMTH ─────────────

export const RepairJobInput = z.object({
  serviceOrderNo: z.string(),
  assetCode: z.string(),
  engineerCode: z.string(),
  kind: z.enum(["MAINTENANCE", "REPAIR", "OVERHAUL", "FIELD_SERVICE"]),
  location: z.enum(["SITE", "WORKSHOP"]).default("SITE"),
  startedAt: z.coerce.date().optional(),
  finishedAt: z.coerce.date().optional(),
  confirmedFault: z.string().optional(),
  rootCause: z.string().optional(),
  workPerformed: z.string().optional(),
  partsReplaced: z.array(z.object({ partSku: z.string(), name: z.string().optional(), qty: z.number().positive(), oldSerial: z.string().optional(), newSerial: z.string().optional(), obthNo: z.string().optional(), oldDisposition: z.enum(["SCRAP", "RETURN_TO_CUSTOMER", "KEEP_FOR_ANALYSIS"]).optional() })).optional(),
  partsSkipReason: z.string().optional(), /// why a quoted part was not fitted (需求清单 v4 V4-P0-10)
  configBackupRef: z.string().optional(),
  laborHours: z.number().optional(),
  tests: z.array(TestRow).optional(),
  openIssues: z.string().optional(),
  conclusion: z.string().optional(),
  testVideo: z.string().optional(), /// 最终测试视频 (朱总 2026-11-29): link to the video of the final test — an RPTH is not finished without it
  attachments: z.array(z.object({ name: z.string(), url: z.string(), kind: z.string().optional() })).optional(),
  // PMTH only
  level: z.enum(["QUARTERLY", "HALF_YEAR", "ANNUAL", "CONTRACT"]).optional(),
  runHours: z.number().int().optional(),
  checklist: z.array(z.object({ item: z.string(), criterion: z.string().optional(), measured: z.string().optional(), verdict: z.enum(["OK", "HANDLED", "HAZARD", "WATCH"]).optional(), photo: z.string().optional() })).optional(),
  hazards: z.string().optional(),
  handled: z.string().optional(),
  recommendation: z.string().optional(),
  conditionRating: z.enum(["GOOD", "GOOD_WITH_ISSUE", "POOR"]).optional(),
  nextDueAt: z.coerce.date().optional(),
  nextDueHours: z.number().int().optional(),
  consumables: z.string().optional(),
  escortContactId: z.string().optional(),
  travelCost: z.number().min(0).optional(),
});

/** Opening a job moves the asset IN_SERVICE → MAINTENANCE/REPAIR/OVERHAUL; finishing it moves to ACCEPTANCE. */
export async function createRepairJob(input: z.input<typeof RepairJobInput>) {
  const d = RepairJobInput.parse(input);
  const [order, asset, eng] = await Promise.all([
    prisma.serviceOrder.findUniqueOrThrow({ where: { no: d.serviceOrderNo } }),
    prisma.asset.findUniqueOrThrow({ where: { code: d.assetCode } }),
    prisma.employee.findUniqueOrThrow({ where: { code: d.engineerCode } }),
  ]);
  await assertNotSettled(order); // 开票即结算 (朱总 2026-11-18): hours are not changed on an invoiced order
  // the same wall as the page: no report before the order has reached the work, none after it is over
  const maintenance = d.kind === "MAINTENANCE";
  const rework = !!(await prisma.acceptance.findFirst({ where: { serviceOrderId: order.id, status: "REJECTED" }, select: { id: true } }));
  const gap = workGap(order, { maintenance, rework });
  if (gap) throw new Error(`WORK_TOO_EARLY_${gap.toUpperCase()}:${order.no}`);
  if (d.finishedAt && !maintenance) { const f = finishGap(d.tests); if (f) throw new Error(`REPAIR_${f}`); }
  // 维修用料进库存账 (需求清单 v4 V4-P0-10). Finishing a repair: every part written on the report has left the store —
  // the OBTH of this order is put on its line, or the part is issued now from stock; and a part that was quoted but
  // neither issued nor fitted needs a word why.
  if (d.finishedAt && !maintenance) {
    for (const p of d.partsReplaced ?? []) {
      if (!p.partSku?.trim() || p.obthNo) continue;
      const part = await findPart(p.partSku).catch(() => null);
      if (!part) continue; // not a part of the catalogue (written free hand): nothing to take from stock
      const issued = await prisma.stockMovement.findFirst({ where: { partId: part.id, direction: "OUT", serviceOrderId: order.id }, orderBy: { movedAt: "desc" } });
      if (issued) { p.obthNo = issued.no; continue; }
      const onHand = await stockOnHand(part.sku);
      if (onHand < p.qty) throw new Error(`PARTS_NO_STOCK:${part.sku} ×${p.qty}（库存 ${onHand}）`);
      p.obthNo = (await recordStockDoc({ actorCode: eng.code, direction: "OUT", serviceOrderNo: order.no, assetCode: asset.code, lines: [{ partSku: part.sku, qty: p.qty }] })).no;
    }
    const rest = (await issueNeeds(order.no))?.lines ?? [];
    if (rest.length && !d.partsSkipReason?.trim()) throw new Error(`PARTS_UNUSED:${rest.map((l) => `${l.sku} ×${l.qty}`).join("、")}`);
  }
  const prefix = d.kind === "MAINTENANCE" ? "PM" : "RP";
  const workStatus: AssetStatus = d.kind === "MAINTENANCE" ? "MAINTENANCE" : d.kind === "OVERHAUL" ? "OVERHAUL" : "REPAIR";
  const target: AssetStatus = d.finishedAt ? "ACCEPTANCE" : workStatus;

  // "Save draft" keeps working on the same unfinished RPTH / PMTH instead of opening a new number each time.
  const open = openJob(await prisma.repairJob.findMany({ where: { serviceOrderId: order.id, assetId: asset.id } }), { maintenance: d.kind === "MAINTENANCE", orderStatus: order.status, assetId: asset.id }) ?? null;
  // 流程简化 第 5 步: a report the system opened waits for 开始维修 (every part in hand) — nothing is written on it before
  // (the page asks for the button; from any other door — API, 芒果 — writing the report is the start, on the same condition)
  if (open?.pendingStart) {
    const m = await (await import("@/server/repair-start")).materialsOf(order.no);
    if (!m.ready) throw new Error(`REPAIR_WAITS_PARTS:${m.short.map((r) => `${r.sku ?? r.description} ×${r.qty}`).join("、")}`);
    await prisma.repairJob.update({ where: { id: open.id }, data: { pendingStart: false, startedAt: new Date() } });
    await audit(eng.id, "REPAIR_STARTED", open.no, { order: order.no, by: "report" });
  }
  if (d.escortContactId && !(await prisma.contact.findFirst({ where: { id: d.escortContactId, customerId: order.customerId } }))) throw new Error("ESCORT_NOT_CUSTOMER");
  // 最终测试视频 (朱总 2026-11-29: "可以是链接，但必须有"): no finished repair report without the video of the final test —
  // the link, or a video file among what is attached to this report
  if (d.finishedAt && !maintenance) { const g = videoGap(d.testVideo, [...((open?.attachments as { name?: string; url?: string }[] | null) ?? []), ...(d.attachments ?? [])]); if (g) throw new Error(`REPAIR_${g}`); }

  const saved = await prisma.$transaction(async (tx) => {
    // Re-saving a draft replaces it: a field left blank this time is cleared, not kept from the last save.
    const v = <T,>(x: T | undefined) => (open ? (x ?? null) : x);
    const list = (x: unknown[] | undefined) => (open ? (x ?? []) : x) as Prisma.InputJsonValue | undefined;
    const fields = {
      engineerId: eng.id, kind: d.kind, location: d.location,
      startedAt: d.startedAt ?? open?.startedAt ?? new Date(), finishedAt: v(d.finishedAt), confirmedFault: v(d.confirmedFault), rootCause: v(d.rootCause),
      workPerformed: v(d.workPerformed), partsReplaced: list(d.partsReplaced), configBackupRef: v(d.configBackupRef),
      laborHours: v(d.laborHours), tests: list(d.tests), openIssues: d.partsSkipReason?.trim() ? [d.openIssues, `备件未换：${d.partsSkipReason.trim()}`].filter(Boolean).join("；") : v(d.openIssues), conclusion: v(d.conclusion),
      attachments: (d.attachments?.length ? [...((open?.attachments as unknown[] | null) ?? []), ...d.attachments] : open?.attachments ?? undefined) as Prisma.InputJsonValue | undefined,
      level: v(d.level), runHours: v(d.runHours), checklist: list(d.checklist), hazards: v(d.hazards), handled: v(d.handled),
      recommendation: v(d.recommendation), conditionRating: v(d.conditionRating), nextDueAt: v(d.nextDueAt), nextDueHours: v(d.nextDueHours),
      consumables: v(d.consumables), escortContactId: v(d.escortContactId), travelCost: v(d.travelCost), testVideo: v(d.testVideo?.trim() || undefined),
    };
    const no = open?.no ?? (await allocateNumber(tx, { prefix, createdByEmployeeCode: eng.code, entityId: order.entityId }));
    const templateCode = d.kind === "MAINTENANCE" ? "11" : d.location === "SITE" ? "10" : "09";
    const job = open
      ? await tx.repairJob.update({ where: { id: open.id }, data: fields })
      : await tx.repairJob.create({ data: { no, serviceOrderId: order.id, assetId: asset.id, ...fields } });
    if (open) await tx.document.update({ where: { no }, data: { templateCode } });
    else await tx.document.create({ data: { no, type: prefix, entityId: order.entityId, countryCode: no.slice(2, 4), customerId: order.customerId, serviceOrderId: order.id, createdById: eng.id, templateCode } });

    // status: step into work, and if already finished, on to acceptance
    let status = asset.status;
    for (const next of status === workStatus ? [target] : [workStatus, target]) {
      if (next === status) continue;
      if (!canTransitionAsset(status, next)) throw new Error(`${asset.code}: ${status} → ${next} not allowed`);
      status = next;
    }
    if (status !== asset.status) await tx.asset.update({ where: { id: asset.id }, data: { status } });

    // One work event and one test event per RPTH / PMTH: a draft saved again updates them instead of adding more.
    const type = d.kind === "MAINTENANCE" ? "MAINTAINED" : d.kind === "OVERHAUL" ? "OVERHAULED" : "REPAIRED";
    const work = {
      assetId: asset.id, type, actorId: eng.id, serviceOrderId: order.id, sourceDocNo: no, occurredAt: d.finishedAt ?? d.startedAt ?? open?.startedAt ?? undefined,
      summary: `${d.rootCause ?? d.workPerformed ?? ""}`,
      payload: { confirmedFault: d.confirmedFault, rootCause: d.rootCause, partsReplaced: d.partsReplaced, laborHours: d.laborHours, statusFrom: asset.status, statusTo: status, hazards: d.hazards, handled: d.handled, nextDueAt: d.nextDueAt, nextDueHours: d.nextDueHours, runHours: d.runHours, finished: !!d.finishedAt } as Prisma.InputJsonValue,
      attachments: fields.attachments,
    } as const;
    // The job's own event is kept current while it is a draft, but where the asset came from stays as first recorded.
    const prevWork = open ? await tx.assetEvent.findFirst({ where: { sourceDocNo: no, type } }) : null;
    const firstFrom = (prevWork?.payload as { statusFrom?: string } | null)?.statusFrom;
    if (prevWork) await tx.assetEvent.update({ where: { id: prevWork.id }, data: { ...work, payload: { ...(work.payload as object), statusFrom: firstFrom ?? asset.status } as Prisma.InputJsonValue } });
    else await tx.assetEvent.create({ data: work });
    if (d.tests?.length) {
      const test = { assetId: asset.id, type: "TESTED" as const, actorId: eng.id, serviceOrderId: order.id, sourceDocNo: no, summary: `${d.tests.filter((t) => t.pass !== false).length}/${d.tests.length} pass`, payload: { tests: d.tests } as Prisma.InputJsonValue };
      const prevTest = open ? await tx.assetEvent.findFirst({ where: { sourceDocNo: no, type: "TESTED" } }) : null;
      if (prevTest) await tx.assetEvent.update({ where: { id: prevTest.id }, data: test });
      else await tx.assetEvent.create({ data: test });
    }
    return job;
  });
  // 现场超时自动生成加班草稿 (N-03): a finished report whose hours run outside the shift drafts the overtime for the
  // approver. It never stands in the way of the report itself.
  if (saved.finishedAt && saved.startedAt) await draftOvertimeFromWork({ employeeId: eng.id, start: saved.startedAt, end: saved.finishedAt, sourceNo: saved.no, serviceOrderNo: order.no }).catch((e) => console.error("[overtime] draft from", saved.no, (e as Error).message));
  // 工程师签字 (the finished report) → the DNTH and the IVTH are written by the system and go with the machine
  const auto = saved.finishedAt && !maintenance ? await (await import("@/server/repair-start")).afterRepairSigned(order.no, eng.code).catch((e) => ({ dn: null, iv: null, notes: [(e as Error).message.slice(0, 120)] })) : null;
  return Object.assign(saved, { auto });
}

// ───────────── Acceptance (templates 12 + 13) ─────────────

export const AcceptanceInput = z.object({
  serviceOrderNo: z.string(),
  actorCode: z.string(),
  deliverables: z.array(z.object({ deliverable: z.string(), criterion: z.string().optional(), result: z.string().optional() })).min(1),
  status: z.enum(["ACCEPTED", "CONDITIONAL", "REJECTED"]),
  punchList: z.string().optional(),
  acceptedAt: z.coerce.date().optional(),
  warrantyStart: z.coerce.date().optional(),
  warrantyTerms: z.string().optional(),
  customerContactId: z.string().optional(),
  customerSignatory: z.string().optional(),
  signatureUrl: z.string().optional(),
  dcitSignatory: z.string().optional(),
  sheet: z.array(z.object({ name: z.string().optional(), url: z.string() })).optional(), /// files from the form's upload zone: the customer's signed sheet (N-33)
});

/** ACCEPTED / CONDITIONAL → assets back IN_SERVICE, order → ACCEPTED. REJECTED → assets to REPAIR, order back to DIAGNOSING. */
/**
 * `portal`: the customer's own confirmation in the customer portal (朱总 2026-11-18 14:20: 门户确认算客户签字). Only the
 * portal page passes it — never a request body — after it has checked that the signed-in contact belongs to the order's
 * customer. For a repair / maintenance / partner-repair / project order it then stands as the acceptance evidence.
 */
export async function recordAcceptance(input: z.input<typeof AcceptanceInput>, portal?: { contactId: string; name: string }) {
  { // V4-P0-03: who is signing is settled before anything else is looked at
    const [who, o] = await Promise.all([prisma.employee.findUnique({ where: { code: String(input.actorCode) } }), prisma.serviceOrder.findUnique({ where: { no: String(input.serviceOrderNo) }, select: { id: true } })]);
    if (!who || !o || !(await mayAccept(who, o.id))) throw new Error("NO_PERMISSION");
  }
  const d = AcceptanceInput.parse(input);
  const order = await prisma.serviceOrder.findUniqueOrThrow({ where: { no: d.serviceOrderNo }, include: { assets: { include: { asset: true } } } });
  const actor = await prisma.employee.findUniqueOrThrow({ where: { code: d.actorCode } });
  if (!(await mayAccept(actor, order.id))) throw new Error("NO_PERMISSION"); // V4-P0-03: not anyone who knows the number
  if (order.status !== "ACCEPTANCE_PENDING" && order.status !== "IN_PROGRESS") throw new Error(`${order.no} is ${order.status}; acceptance needs ACCEPTANCE_PENDING`);
  const ok = d.status !== "REJECTED";
  let portalSheet: AcceptSheet | null = null;
  if (ok) {
    // 验收依据按业务类型 (v5 P1-11): a trade order is accepted by the customer's signature on its delivery note; a repair
    // order by the customer's signed acceptance sheet, uploaded — a signature on a phone does not stand in for it.
    // N-33 (2026-11-18): a file put into the acceptance form's own upload zone is the customer's signed sheet — it counts as
    // the evidence, under the name it was uploaded with. (The phone signature, `signatureUrl`, still does not.)
    const dropped = (d.sheet ?? []).filter((a) => a.url);
    if (!portal && !isTradeMode(order.mode) && !(order.acceptSheet as AcceptSheet | null)?.files?.length && dropped.length) {
      portalSheet = { sheetId: `AS${Date.now().toString(36)}`, files: dropped.map((a) => ({ name: a.name || a.url.split("/").pop() || "acceptance", url: a.url })), by: actor.code, at: new Date().toISOString(), orders: [order.no] };
      order.acceptSheet = portalSheet as unknown as Prisma.JsonValue;
    }
    if (portal && !isTradeMode(order.mode) && !(order.acceptSheet as AcceptSheet | null)?.files?.length) {
      const c = await prisma.contact.findFirst({ where: { id: portal.contactId, customerId: order.customerId }, select: { id: true, name: true } });
      if (!c) throw new Error("NO_PERMISSION");
      const sheet: AcceptSheet = { sheetId: `PORTAL${Date.now().toString(36)}`, files: [], by: `portal:${c.name}`, at: new Date().toISOString(), orders: [order.no], portal: { contactId: c.id, name: c.name } };
      portalSheet = sheet; // kept only if the acceptance itself goes through (below, in the same transaction)
      order.acceptSheet = sheet as unknown as Prisma.JsonValue;
    }
    const ev = await acceptEvidence(order);
    if (!ev) throw new Error(isTradeMode(order.mode) ? `TRADE_NEEDS_SIGNED_DN:${order.no}` : `ACCEPT_NEEDS_SHEET:${order.no}`);
    // 合作维修 (朱总 2026-12-18): what is missing (INTH, POTH, OBTH, IBTH, the retest, ERTH, DNTH) is said on the page in yellow and
    // can follow later — it does not stop the acceptance. Written down with the acceptance, so the gap is on record.
    const missing = await missingForAcceptance(order.no);
    if (missing.length && order.mode !== "PARTNER_REPAIR") throw new Error(`ACCEPTANCE_INCOMPLETE:${missing.join(",")}`);
    if (missing.length) await audit(actor.id, "ACCEPTED_WITH_GAPS", order.no, { missing });
  }

  return prisma.$transaction(async (tx) => {
    const acc = await tx.acceptance.upsert({
      where: { serviceOrderId: order.id },
      update: { deliverables: d.deliverables as Prisma.InputJsonValue, punchList: d.punchList, status: d.status, acceptedAt: d.acceptedAt ?? new Date(), warrantyStart: d.warrantyStart, warrantyTerms: d.warrantyTerms, customerContactId: d.customerContactId, customerSignatory: d.customerSignatory, signatureUrl: d.signatureUrl, dcitSignatory: d.dcitSignatory },
      create: { serviceOrderId: order.id, deliverables: d.deliverables as Prisma.InputJsonValue, punchList: d.punchList, status: d.status, acceptedAt: d.acceptedAt ?? new Date(), warrantyStart: d.warrantyStart, warrantyTerms: d.warrantyTerms, customerContactId: d.customerContactId, customerSignatory: d.customerSignatory, signatureUrl: d.signatureUrl, dcitSignatory: d.dcitSignatory },
    });
    // Acceptance is the financial freeze: price, cost, stock issues and purchasing are closed from here on.
    // 验收前已开票 (带票交付, 2026-12-15): an invoice already stands — accepted, the order is invoiced as well
    const billed = ok && (await tx.taxInvoice.count({ where: { serviceOrderId: order.id, voidedAt: null } })) + (await tx.invoice.count({ where: { serviceOrderId: order.id, cancelledAt: null } })) > 0;
    await tx.serviceOrder.update({ where: { id: order.id }, data: { status: ok ? (billed ? "INVOICED" : "ACCEPTED") : "DIAGNOSING", lockedAt: ok ? (d.acceptedAt ?? new Date()) : null, lockedById: ok ? actor.id : null, ...(portalSheet ? { acceptSheet: portalSheet as unknown as Prisma.InputJsonValue } : {}) } });
    if (portalSheet) await audit(actor.id, portalSheet.portal ? "ACCEPT_PORTAL" : "ACCEPT_SHEET", order.no, portalSheet.portal ? { contact: portalSheet.portal.name } : { sheetId: portalSheet.sheetId, file: portalSheet.files[0]?.name, covers: [order.no] }, tx);
    // 简易维修: the pick-up signature is also the machine's way out of the workshop — it goes on each machine's timeline as
    // DELIVERED, as a signed DNTH would have put it
    const handedBack = ok && order.simpleFlow && !!(await tx.document.count({ where: { serviceOrderId: order.id, type: "ER", voidedAt: null } })) && !(await tx.deliveryNote.count({ where: { serviceOrderId: order.id, status: "SIGNED" } }));
    for (const link of order.assets) {
      if (handedBack) await tx.assetEvent.create({ data: { assetId: link.assetId, type: "DELIVERED", actorId: actor.id, actorName: d.customerSignatory, serviceOrderId: order.id, sourceDocNo: order.no, occurredAt: d.acceptedAt, summary: "pick-up signed on the repair report", payload: { simpleFlow: true, sheet: (order.acceptSheet as AcceptSheet | null)?.files?.[0]?.name } as Prisma.InputJsonValue } });
      const from = link.asset.status;
      const to: AssetStatus = ok ? "IN_SERVICE" : "REPAIR";
      if (from !== to) {
        // 朱总 2026-12-23 "这个流程又无法触发到下一步了" (ATH…: REPAIR → IN_SERVICE not allowed): a machine whose repair report was
        // never marked finished is still REPAIR when the customer has signed. The acceptance is the acceptance — it carries the
        // machine through ACCEPTANCE itself (the lifecycle's one way back to IN_SERVICE) instead of sending the person back
        // to finish a report. Only a path the lifecycle has no way through at all is refused.
        const via = from !== "ACCEPTANCE" && !canTransitionAsset(from, to) && canTransitionAsset(from, "ACCEPTANCE") && canTransitionAsset("ACCEPTANCE", to);
        if (from !== "ACCEPTANCE" && !via && !canTransitionAsset(from, to)) throw new Error(`ASSET_STATUS_BLOCKS_ACCEPTANCE:${link.asset.code}:${from}`);
        await tx.asset.update({ where: { id: link.assetId }, data: { status: to } });
      }
      await tx.assetEvent.create({
        data: { assetId: link.assetId, type: "ACCEPTED", actorId: actor.id, actorName: d.customerSignatory, serviceOrderId: order.id, sourceDocNo: order.no, occurredAt: d.acceptedAt,
          summary: `${d.status}${d.punchList ? ` · ${d.punchList}` : ""}`, // the signatory lives in actorName and is masked when shown
          payload: { status: d.status, deliverables: d.deliverables, warrantyStart: d.warrantyStart, warrantyDays: order.warrantyDays, warrantyUntil: ok && order.warrantyDays != null ? localIso(new Date((d.warrantyStart ?? d.acceptedAt ?? new Date()).getTime() + order.warrantyDays * 86_400_000))!.slice(0, 10) : undefined, mode: order.mode, statusFrom: from, statusTo: to } as Prisma.InputJsonValue },
      });
    }
    return acc;
  });
}

/**
 * Recompute costTotal / marginPct / marginApproval from the stored quote lines (after a purchase comparison
 * wrote new costs). A quote that drops below the floor goes back to PENDING; one that recovers clears it.
 */
export async function recomputeMargin(tx: Prisma.TransactionClient, orderId: string, actorId: string, sourceDocNo?: string) {
  const o = await tx.serviceOrder.findUniqueOrThrow({ where: { id: orderId }, include: { lines: true, assets: true } });
  const costed = o.lines.map((l) => ({ qty: Number(l.qty), unitPrice: Number(l.unitPrice), unitCost: l.unitCost != null ? Number(l.unitCost) : undefined }));
  const floorNow = await marginFloor(o.mode, tx);
  const cost = costTotal(costed), pct = marginPct(costed), approval = missingCostLines(costed).length ? "NO_COST" : belowMinLines(costed, floorNow).length ? "PENDING" : marginApprovalFor(pct, floorNow);
  const keep = approval === "NOT_NEEDED" || approval === "NO_COST" ? approval : o.marginApproval === "APPROVED" && o.marginPct != null && pct != null && pct >= Number(o.marginPct) ? "APPROVED" : "PENDING";
  await tx.serviceOrder.update({ where: { id: orderId }, data: { costTotal: cost, marginPct: pct, marginApproval: keep, ...(keep === "PENDING" || keep === "NO_COST" ? { marginApprovedById: null, marginApprovedAt: null } : {}) } });
  for (const a of o.assets) await tx.assetEvent.create({ data: { assetId: a.assetId, type: "QUOTED", actorId, serviceOrderId: orderId, sourceDocNo: sourceDocNo ?? o.no, summary: `cost ${cost.toFixed(2)} · margin ${pct == null ? "-" : (pct * 100).toFixed(1) + "%"}`, payload: { costTotal: cost, marginPct: pct, marginApproval: keep } as Prisma.InputJsonValue } });
  return { cost, pct, approval: keep };
}

/**
 * Document-completeness check before acceptance (流程图 验收第 4 条): INTH and RPTH/PMTH are always required;
 * a workshop job also needs the machine's intake (ERTH) and a signed delivery note (DNTH) — the machine's in and out.
 * Returns the missing document kinds, empty when acceptance may proceed. Shared by the service and the page.
 */
export async function missingForAcceptance(no: string): Promise<string[]> {
  const o = await prisma.serviceOrder.findUniqueOrThrow({ where: { no }, include: { inspections: { select: { id: true } }, repairJobs: { select: { location: true } }, documents: { select: { type: true } }, deliveries: { select: { status: true } }, assets: { select: { assetId: true, asset: { select: { code: true } } } } } });
  const missing: string[] = [];
  // 自动化项目 (朱总 2026-11-11): what we deliver is filed as ATH before the customer accepts it
  if (o.mode === "AUTOMATION_PROJECT" && !o.assets.length) missing.push("ATH");
  if (o.mode === "PARTNER_REPAIR") {
    // 合作维修 (flow 2026-11-08): QTTH · INTH · POTH · 外送 OBTH · 返回 IBTH · our retest passed · ERTH in · DNTH out — no RPTH, the partner repaired it
    if (!o.inspections.length) missing.push("INTH");
    const pos = await prisma.purchaseOrder.findMany({ where: { serviceOrderId: o.id, kind: "SUBCONTRACT", status: { not: "CANCELLED" } }, select: { id: true } });
    if (!pos.length) missing.push("POTH");
    const custody = await prisma.stockMovement.findMany({ where: { serviceOrderId: o.id, kind: { in: ["SUBCONTRACT_OUT", "SUBCONTRACT_RETURN"] } }, select: { kind: true } });
    if (!custody.some((m) => m.kind === "SUBCONTRACT_OUT")) missing.push("OBTH");
    if (!custody.some((m) => m.kind === "SUBCONTRACT_RETURN")) missing.push("IBTH");
    const ms = pos.length ? await prisma.subcontractMilestone.findMany({ where: { purchaseOrderId: { in: pos.map((p) => p.id) } }, orderBy: { at: "asc" }, select: { assetId: true, stage: true } }) : [];
    for (const a of o.assets) {
      const last = ms.filter((m) => m.assetId === a.assetId && (m.stage === "RETEST_PASSED" || m.stage === "RETEST_FAILED" || m.stage === "SENT")).at(-1);
      if (last?.stage !== "RETEST_PASSED") missing.push(`RETEST:${a.asset.code}`);
    }
    if (!o.documents.some((d) => d.type === "ER")) missing.push("ERTH");
    if (!o.deliveries.some((d) => d.status === "SIGNED")) missing.push("DNTH");
    return missing;
  }
  // 服务咨询 (2026-11-27): no machine, no goods — nothing but the customer's signed confirmation, which acceptEvidence asks for
  if (isConsultingMode(o.mode)) return missing;
  // N-34 (2026-11-18): a trade order has no inspection and no repair report — what it needs is the delivery note the customer signed
  if (isTradeMode(o.mode)) { if (!o.deliveries.some((d) => d.status === "SIGNED")) missing.push("DNTH"); return missing; }
  // 维保 (trial finding 2026-11-14): a maintenance visit is accepted on its PMTH; an INTH is optional there, as the document chain says
  const maintenance = o.mode === "MAINTENANCE" || o.kind === "MAINTENANCE" || o.kind === "CONTRACT";
  if (!maintenance && o.kind !== "PARTS_SALE" && !o.inspections.length) missing.push("INTH");
  if (!o.repairJobs.length) missing.push(o.kind === "MAINTENANCE" || o.kind === "CONTRACT" ? "PMTH" : "RPTH");
  if (o.repairJobs.some((j) => j.location === "WORKSHOP")) {
    if (!o.documents.some((d) => d.type === "ER")) missing.push("ERTH");
    // 简易维修 (朱总 2026-11-29): the customer signs the repair report when the machine is picked up — that signature is the
    // hand-over and the acceptance in one, so no DNTH is asked for. The full route (customer PO) still needs it.
    if (!o.simpleFlow && !o.deliveries.some((d) => d.status === "SIGNED")) missing.push("DNTH");
  }
  return missing;
}

export { assetStatusForWork };

// ───────────── ERTH — equipment received at the workshop (template 07) ─────────────

export const ReceiveInput = z.object({
  /** empty = opened from the ATH (朱总 2026-11-11): each machine goes to its own open QTTH, or waits for one */
  serviceOrderNo: z.string().optional(),
  /** one ERTH may take in several machines of one customer; `assetCode` is the single-machine form */
  assetCode: z.string().optional(),
  /** `attachments` of an item: this machine's own photos and videos as it came in (朱总 2026-12-03 "一一对应") — they go out with it to a repair partner */
  items: z.array(z.object({ assetCode: z.string(), accessories: z.string().optional(), condition: z.string().optional(), fault: z.string().optional(), serialChecked: z.boolean().optional(), attachments: z.array(z.object({ name: z.string(), url: z.string(), kind: z.string().optional() })).optional() })).optional(),
  actorCode: z.string(),
  receivedAt: z.coerce.date().optional(),
  sender: z.string().optional(),
  accessories: z.string().optional(), /// one per line: "item × qty" — parsed so the delivery note can check they all go back
  condition: z.string().optional(),
  fault: z.string().optional(),
  serialChecked: z.boolean().optional(), /// the receiver compared the serial number on the machine with the ATH
  photoRefs: z.string().optional(),
  handlingRestrictions: z.string().optional(),
  attachments: z.array(z.object({ name: z.string(), url: z.string(), kind: z.string().optional(), by: z.string().optional(), at: z.string().optional() })).optional(),
});

/**
 * Machines arrive at the workshop: one ERTH number, one RECEIVED_WORKSHOP event per machine carrying its intake record.
 * Receiving is where the ATH ↔ serial number pairing is checked against the machine itself.
 */
export async function receiveEquipment(input: z.input<typeof ReceiveInput>) {
  const d = ReceiveInput.parse(input);
  const items = d.items?.length ? d.items : d.assetCode ? [{ assetCode: d.assetCode, accessories: d.accessories, condition: d.condition, fault: d.fault, serialChecked: d.serialChecked }] : [];
  if (!items.length) throw new Error("ASSET_REQUIRED");
  if (new Set(items.map((i) => i.assetCode)).size !== items.length) throw new Error("RECEIVE_ASSET_TWICE");
  const [named, assets, actor] = await Promise.all([
    d.serviceOrderNo ? prisma.serviceOrder.findUniqueOrThrow({ where: { no: d.serviceOrderNo }, include: { assets: { select: { assetId: true } } } }) : null,
    prisma.asset.findMany({ where: { code: { in: items.map((i) => i.assetCode) } } }),
    prisma.employee.findUniqueOrThrow({ where: { code: d.actorCode } }),
  ]);
  if (assets.length !== items.length) throw new Error("unknown asset code in request");
  const customers = new Set(assets.map((a) => a.customerId));
  if (customers.size > 1) throw new Error("RECEIVE_ONE_CUSTOMER");
  // which QTTH each machine's intake belongs to: the one named (when the machine is on it), else its own open order, else none yet
  const orderOf = new Map<string, { id: string; entityId: string; customerId: string } | null>();
  for (const a of assets) orderOf.set(a.id, named && named.assets.some((x) => x.assetId === a.id) ? named : await openOrderFor(prisma, a.id));
  if (named && ![...orderOf.values()].some((o) => o?.id === named.id)) throw new Error(`ASSET_NOT_ON_ORDER:${assets[0].code}`);
  const orders = new Set([...orderOf.values()].map((o) => o?.id ?? null));
  const one = orders.size === 1 ? [...orderOf.values()][0] : null; // the ERTH itself follows an order only when every machine on it does
  return prisma.$transaction(async (tx) => {
    const no = await allocateNumber(tx, { prefix: "ER", createdByEmployeeCode: actor.code, entityId: one?.entityId ?? assets[0].entityId });
    await tx.document.create({ data: { no, type: "ER", entityId: one?.entityId ?? assets[0].entityId, countryCode: no.slice(2, 4), customerId: assets[0].customerId, serviceOrderId: one?.id ?? null, createdById: actor.id, templateCode: "07", issuedAt: d.receivedAt } });
    let first: Awaited<ReturnType<typeof tx.assetEvent.create>> | null = null;
    for (const it of items) {
      const asset = assets.find((a) => a.code === it.assetCode)!;
      if (it.serialChecked) await verifySerial(tx, asset.id, actor);
      const ev = await tx.assetEvent.create({
        data: { assetId: asset.id, type: "RECEIVED_WORKSHOP", actorId: actor.id, serviceOrderId: orderOf.get(asset.id)?.id ?? null, sourceDocNo: no, occurredAt: d.receivedAt, summary: `${it.condition ?? ""}${it.fault ? ` · ${it.fault}` : ""}`, payload: { sender: d.sender, accessories: it.accessories, accessoryList: parseAccessories(it.accessories), condition: it.condition, fault: it.fault, photoRefs: d.photoRefs, handlingRestrictions: d.handlingRestrictions, serialChecked: !!it.serialChecked } as Prisma.InputJsonValue,
          // the machine's own photos first (marked `own`), then the papers of the whole ERTH (delivery slip, signed sheet)
          attachments: (it.attachments?.length || d.attachments?.length ? [...(it.attachments ?? []).map((a) => ({ ...a, own: true })), ...(d.attachments ?? [])] : undefined) as Prisma.InputJsonValue | undefined },
      });
      first ??= ev;
    }
    return first!;
  });
}

/**
 * 接收时的照片，一一对应 (朱总 2026-12-03 "所有合作维修设备，需要带着ERTH的时候的图片出去，一一对应"): for each machine, the
 * photos and videos of ITS OWN latest intake — only the files put into that machine's own box (marked `own` on its
 * RECEIVED_WORKSHOP event). What was uploaded for the whole ERTH (the customer's delivery slip, a signed sheet — even
 * as a picture) is never a machine's photo and never travels: an inquiry carries nothing of the customer (rule 询价).
 */
export async function intakeMediaOf(db: Prisma.TransactionClient | typeof prisma, assetIds: string[], serviceOrderId?: string | null): Promise<Map<string, { erNo: string; files: { name: string; url: string; kind?: string }[] }>> {
  const out = new Map<string, { erNo: string; files: { name: string; url: string; kind?: string }[] }>();
  if (!assetIds.length) return out;
  const evs = await db.assetEvent.findMany({ where: { assetId: { in: assetIds }, type: "RECEIVED_WORKSHOP", sourceDocNo: { not: null } }, orderBy: { occurredAt: "desc" }, select: { assetId: true, sourceDocNo: true, serviceOrderId: true, attachments: true } });
  for (const id of assetIds) {
    // a partner's delivery (IBTH) also writes a "received" event: only the ERTH ones are an intake
    const mine = evs.filter((e) => e.assetId === id && /^(TEST-)?ER[A-Z]{2}\d/.test(e.sourceDocNo!)), ev = (serviceOrderId ? mine.find((e) => e.serviceOrderId === serviceOrderId) : undefined) ?? mine[0];
    if (!ev) continue;
    const all = ((ev.attachments as { name: string; url: string; kind?: string; own?: boolean }[] | null) ?? []).filter((a) => a?.url && mediaKindOf(a.url) !== "file");
    out.set(id, { erNo: ev.sourceDocNo!, files: uniqueMedia(all.filter((a) => a.own)).map((a) => ({ name: a.name, url: a.url, kind: a.kind })) });
  }
  return out;
}

/** "Keyboard × 1\nCable x2, fuse" → [{item, qty}] (qty defaults to 1). */
export function parseAccessories(text?: string): { item: string; qty: number }[] {
  if (!text) return [];
  return text.split(/[\n,，;；]+/).map((x) => x.trim()).filter(Boolean).map((x) => {
    const m = /^(.*?)\s*[×xX*]\s*(\d+)\s*$/.exec(x);
    return m ? { item: m[1].trim(), qty: Number(m[2]) } : { item: x, qty: 1 };
  });
}


/** 建议改价: the shop floor does not see the price, but may say a word about it to whoever sets it. */
export async function suggestPrice(input: { no: string; actorCode: string; note: string }) {
  const actor = await prisma.employee.findUniqueOrThrow({ where: { code: input.actorCode } });
  const order = await prisma.serviceOrder.findUniqueOrThrow({ where: { no: input.no } });
  if (!(await mayOpenOrder(actor, order.id))) throw new Error("NO_PERMISSION");
  if (!input.note.trim()) throw new Error("PRICE_HINT_EMPTY");
  await prisma.serviceOrder.update({ where: { id: order.id }, data: { priceHint: input.note.trim().slice(0, 500), priceHintById: actor.id, priceHintAt: new Date() } });
  await audit(actor.id, "PRICE_HINT", order.no, { note: input.note.trim().slice(0, 500) });
}

/**
 * 验收依据 (派修单 v5 P1-11; MD 2026-11-18 11:55). What stands behind an acceptance, by kind of business:
 *   贸易 — a delivery note of the order signed by the customer (签收即验收, v3 P2-03);
 *   维修 / 维保 / 合作维修 / 项目 — the customer's signed acceptance sheet, uploaded to the order.
 * null = there is none: the order cannot be accepted, and one already accepted is not a candidate for invoicing.
 * 签收即验收 (朱总 2026-12-18): for a customer that does not ask for an acceptance of its own (Customer.separateAcceptance),
 * the signed delivery note counts for every kind of business, and where nothing was signed on paper (work on site) the
 * acceptance stands as recorded — kind "RECORDED"; the sheet can still be uploaded later.
 */
export type AcceptSheet = { sheetId: string; files: { name: string; url: string }[]; by: string; at: string; orders: string[]; portal?: { contactId: string; name: string } };
export async function acceptEvidence(order: { id: string; no: string; mode: string | null; acceptSheet?: unknown }): Promise<null | { kind: "DN"; no: string; href: string; by: string | null; at: Date | null } | { kind: "SHEET"; href: string; name: string; by: string; at: string; orders: string[] } | { kind: "PORTAL"; href: string; name: string; at: string } | { kind: "RECORDED"; href: string }> {
  if (isTradeMode(order.mode)) {
    const dn = await prisma.deliveryNote.findFirst({ where: { serviceOrderId: order.id, status: "SIGNED" }, orderBy: { signedAt: "desc" }, select: { no: true, signedBy: true, signedAt: true } });
    return dn ? { kind: "DN", no: dn.no, href: `/service-orders/${order.no}/deliver/${dn.no}`, by: dn.signedBy, at: dn.signedAt } : null;
  }
  const sh = (order.acceptSheet === undefined ? (await prisma.serviceOrder.findUnique({ where: { id: order.id }, select: { acceptSheet: true } }))?.acceptSheet : order.acceptSheet) as AcceptSheet | null;
  if (sh?.portal && !sh.files?.length) return { kind: "PORTAL", href: `/service-orders/${order.no}/accept`, name: sh.portal.name, at: sh.at }; // the customer confirmed in the portal
  if (sh?.files?.length) return { kind: "SHEET", href: sh.files[0].url, name: sh.files[0].name, by: sh.by, at: sh.at, orders: sh.orders ?? [] };
  const own = await prisma.serviceOrder.findUnique({ where: { id: order.id }, select: { customer: { select: { separateAcceptance: true } } } });
  if (own?.customer.separateAcceptance) return null;
  const dn = await prisma.deliveryNote.findFirst({ where: { serviceOrderId: order.id, status: "SIGNED" }, orderBy: { signedAt: "desc" }, select: { no: true, signedBy: true, signedAt: true } });
  return dn ? { kind: "DN", no: dn.no, href: `/service-orders/${order.no}/deliver/${dn.no}`, by: dn.signedBy, at: dn.signedAt } : { kind: "RECORDED", href: `/service-orders/${order.no}/accept` };
}
/**
 * Upload the customer's signed acceptance sheet to one order, or to the several orders it covers (中策成批签回). Each
 * order is checked on its own — the person must be allowed to accept it, it belongs to the same customer, it is not a
 * trade order, and it is finished or accepted and not yet invoiced. Orders the sheet does not name are not touched.
 */
export async function attachAcceptSheet(input: { orderNos: string[]; actorCode: string; files: { name: string; url: string }[] }) {
  if (!input.files.length) throw new Error("ACCEPT_SHEET_FILE");
  const actor = await prisma.employee.findUniqueOrThrow({ where: { code: input.actorCode } });
  const orders = await prisma.serviceOrder.findMany({ where: { no: { in: [...new Set(input.orderNos)] } }, select: { id: true, no: true, mode: true, status: true, customerId: true, acceptSheet: true } });
  if (!orders.length || orders.length !== new Set(input.orderNos).size) throw new Error("NO_ORDER");
  if (new Set(orders.map((o) => o.customerId)).size > 1) throw new Error("ACCEPT_SHEET_ONE_CUSTOMER");
  for (const o of orders) {
    if (!(await mayAccept(actor, o.id))) throw new Error("NO_PERMISSION");
    if (isTradeMode(o.mode)) throw new Error(`ACCEPT_SHEET_TRADE:${o.no}`);
    if (!["IN_PROGRESS", "ACCEPTANCE_PENDING", "ACCEPTED"].includes(o.status)) throw new Error(`ACCEPT_SHEET_STATUS:${o.no}`); // N-36: not before the work has begun
    if (o.no !== input.orderNos[0] && (o.acceptSheet as AcceptSheet | null)?.files?.length) throw new Error(`ACCEPT_SHEET_EXISTS:${o.no}`); // N-36: only the order the upload is made on may be replaced, never another one silently
  }
  const sheet: AcceptSheet = { sheetId: `AS${Date.now().toString(36)}`, files: input.files, by: actor.code, at: new Date().toISOString(), orders: orders.map((o) => o.no).sort() };
  await prisma.serviceOrder.updateMany({ where: { id: { in: orders.map((o) => o.id) } }, data: { acceptSheet: sheet as unknown as Prisma.InputJsonValue } });
  for (const o of orders) await audit(actor.id, "ACCEPT_SHEET", o.no, { sheetId: sheet.sheetId, file: input.files[0].name, covers: sheet.orders });
  return sheet;
}

/**
 * 开票候选的唯一判定 (2026-11-18: 铃铛、候选、排除区三处读同一个). For an accepted order: null = it may be invoiced;
 * otherwise why not — NO_INVOICE (marked 不开票), ZERO (nothing to bill), NO_EVIDENCE (no acceptance evidence of its kind).
 */
export function invoiceBar(o: { total: unknown; noInvoiceAt: Date | null }, evidence: unknown): null | "NO_INVOICE" | "ZERO" | "NO_EVIDENCE" {
  if (o.noInvoiceAt) return "NO_INVOICE";
  if (!(Number(o.total ?? 0) > 0)) return "ZERO";
  return evidence ? null : "NO_EVIDENCE";
}
