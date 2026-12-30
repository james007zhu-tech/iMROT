import { BelowMinAlert, RowMinNote } from "@/components/LiveMin";
import { fifoOf, systemCost } from "@/server/fifo";
import { belowMinLines } from "@/lib/margin";
import { assertOrderAccess } from "@/server/scope";
import { fxMark } from "@/lib/fx-label";
import { can, hasRole } from "@/lib/caps";
import { localIso } from "@/lib/dates";
import { PartDropdown } from "@/components/PartDropdown";
import { getTranslations } from "next-intl/server";
import Link from "next/link";
import { prisma } from "@/lib/db";
import { latestRate, refreshIfStale } from "@/server/fx";
import { catchUpOrder } from "@/server/slm";
import { partnerCostByAsset, setQuoteLines, suggestPrice } from "@/server/slm-docs";
import { currentEmployee } from "@/server/auth";
import { guarded } from "@/lib/action-result";
import { QuoteSum } from "@/components/QuoteSum";
import { RevealRows } from "@/components/RevealRows";
import { onOwnFlows } from "@/server/flow";
import { Alert, Card, Field, btnGhost, inputCls } from "@/components/ui";
import { marginFloor, modeRules } from "@/server/modes";
import { RepairModeBox } from "@/components/RepairModeBox";
import { isRepairPair, modeChangeState } from "@/server/repair-mode";
import { StepPage, loadOrder, num, str } from "../_shell";
import { advanceOf, CHARGE_KINDS, chargeLabel, INCOTERM_CHARGES, INCOTERMS, incotermLine, type ChargeKind, type TradeTerms } from "@/lib/export";
import { IncotermNeeds } from "@/components/IncotermNeeds";

export const dynamic = "force-dynamic";
const ROWS = 12;

/** 报价 (lines on the QTTH). Saving moves DIAGNOSING → QUOTE_PENDING; the customer then confirms with a PO. */
export default async function Quote({ params, searchParams }: { params: Promise<{ no: string }>; searchParams: Promise<{ ok?: string; error?: string }> }) {
  const [{ no }, { ok, error }] = await Promise.all([params, searchParams]);
  const order = await loadOrder(no);
  const [t, u, me] = await Promise.all([getTranslations("common"), getTranslations("ui"), currentEmployee()]);
  // 统一角色权限表: sales and the MD set the price; 内勤 and finance see it; the shop floor works on parts, quantities and wording only
  const seePrice = can.price(me), seeCost = can.margin(me);
  let edit = can.editPrice(me);
  const seeHist = can.cost(me) || seeCost; // cost and what we paid before: MD, FIN (and PUR where it has the page). Sales sees neither (派修单 v4 第 2 条)
  const badCost = error?.startsWith("QUOTE_COST_REQUIRED:") || error?.startsWith("QUOTE_EST_REQUIRED:") || error?.startsWith("QUOTE_COST_PENDING:") ? error.split(":")[1].split("、").map(Number) : [];
  const items = !edit && hasRole(me, "ENGINEER") && ["RECEIVED", "ASSIGNED", "DIAGNOSING"].includes(order.status);
  const [parts, rate] = await Promise.all([prisma.part.findMany({ orderBy: { sku: "asc" }, take: 500 }), latestRate(order.currency)]);
  // 谁来修 (朱总 2026-12-16): the mode is on the quote's page, with its floor; one the system filled in is confirmed before the quote goes out
  const [modeSt, floors] = isRepairPair(order.mode) ? await Promise.all([modeChangeState(order.no, me), modeRules()]) : [null, {} as Record<string, number>];
  // N-41 (MD 2026-11-18 17:02): the cost the system hands a quote is the next batch to go out, first in first out — not
  // the last purchase price. `lastCost` below is that system cost; `batchOf` says which batch it is (for finance and the MD).
  const fifo = await fifoOf(parts.map((p) => p.id));
  const batchOf = new Map<string, { no: string; date: Date } | null>();
  for (const p of parts) { const sc = systemCost(fifo.get(p.id)); if (sc) { (p as { lastCost: unknown }).lastCost = sc.cost; batchOf.set(p.id, sc.batch); } }
  refreshIfStale(rate?.ageDays); // a missing or day-old BoC rate is fetched again in the background
  // No quote yet → start from what the inspections said the repair needs (parts with their last cost, labour in hours).
  type Row = { assetCode?: string | null; partId?: string | null; partSku?: string; description: string; descriptionLocal?: string | null; qty: number | { toString(): string }; unit: string; unitPrice?: number | { toString(): string }; unitCost?: number | { toString(): string } | null; costRef?: number | { toString(): string } | null; costEst?: boolean; fromInth?: boolean; /** 工期（天）, shown to the customer on the quotation */ leadDays?: number | null; /** 客户单据编号: the customer's own number for this line */ customerDocNo?: string | null };
  let lines: Row[] = order.lines;
  if (!lines.length && Array.isArray(order.requestLines)) {
    // 贸易: the customer's inquiry lines, cost = the part's last purchase price (a PRTH comparison updates it later)
    for (const r of order.requestLines as { sku?: string; description: string; qty: number; unit: string }[]) {
      const part = r.sku ? parts.find((p) => p.sku === r.sku) : undefined;
      lines.push({ partSku: r.sku, description: r.description || part?.name || "", descriptionLocal: part?.nameLocal, qty: r.qty, unit: r.unit, unitCost: part?.lastCost ?? null });
    }
  }
  if (order.mode === "AUTOMATION_PROJECT" && !order.lines.length) {
    // 自动化项目: the BOM above, then the labour from the plan (hours × internal cost per hour)
    for (const l of ((order.project as { labour?: { description: string; hours: number; costPerHour?: number }[] } | null)?.labour ?? [])) lines.push({ description: l.description, descriptionLocal: "ค่าแรงงานวิศวกรรม", qty: l.hours, unit: "h", unitCost: l.costPerHour ?? null });
  }
  if (!lines.length) {
    const insps = await prisma.inspection.findMany({ where: { serviceOrderId: order.id, draft: false }, orderBy: { no: "asc" }, include: { asset: { select: { code: true } } } });
    for (const insp of insps) for (const n of ((insp.needs as { kind: string; partSku?: string; description: string; descriptionLocal?: string; qty: number; unit?: string }[] | null) ?? [])) {
      const part = n.partSku ? parts.find((p) => p.sku === n.partSku) : undefined;
      lines.push({ assetCode: insp.asset.code, partSku: n.partSku, description: n.description, descriptionLocal: n.descriptionLocal, qty: n.qty, unit: n.unit ?? (n.kind === "LABOUR" ? "h" : "pcs"), unitCost: part?.lastCost ?? null, fromInth: true });
    }
  }
  const partner = order.mode === "PARTNER_REPAIR";
  const floor = await marginFloor(order.mode);
  // 流程简化 第 3 步: a quote drafted from our INTH shows what it rests on — each report's plan and estimate
  const autoPlans = order.quoteSource === "INTH" ? (await prisma.inspection.findMany({ where: { serviceOrderId: order.id, draft: false, estimatedCost: { not: null } }, orderBy: { no: "asc" }, select: { no: true, repairPlan: true, estimatedCost: true, asset: { select: { code: true } } } })).map((x) => ({ no: x.no, asset: x.asset.code, plan: x.repairPlan, cost: x.estimatedCost != null ? Number(x.estimatedCost) : null })) : [];
  const vatRate = Number((await prisma.legalEntity.findUnique({ where: { id: order.entityId }, select: { vatRate: true } }))?.vatRate ?? 0.07);
  const partnerCosts = partner ? await partnerCostByAsset(prisma, order.id) : new Map<string, number>();
  // 客户单据编号: the number the customer gave for each machine when they sent it through the portal (their repair list) — offered on the machine's line
  const theirNo = new Map<string, string>();
  for (const rq of await prisma.portalRequest.findMany({ where: { customerId: order.customerId }, orderBy: { at: "asc" }, take: 80, select: { machines: true } }))
    for (const m of (rq.machines as { assetCode?: string; customerNo?: string }[] | null) ?? []) if (m?.assetCode && m.customerNo && order.assets.some((x) => x.asset.code === m.assetCode)) theirNo.set(m.assetCode, m.customerNo);
  // 工期: what the chosen supplier / partner promised us is shown beside the empty field as a guide — the person adds the way there and back and writes what we promise
  const leadHint = (await prisma.supplierQuote.findFirst({ where: { selected: true, leadTimeDays: { not: null }, inquiry: { serviceOrderId: order.id, status: { not: "CANCELLED" } } }, orderBy: { createdAt: "desc" }, select: { leadTimeDays: true } }))?.leadTimeDays ?? null;
  if (partner && !lines.length) {
    // 合作维修: one repair line per machine, its cost = the selected partner quote
    for (const l of order.assets) lines.push({ assetCode: l.asset.code, description: "Repair", descriptionLocal: "ค่าซ่อม", qty: 1, unit: "set", unitCost: partnerCosts.get(l.asset.code) ?? null });
  }
  const fromInth = lines.some((l) => l.fromInth);
  // 国际贸易 (朱总 2026-11-30): this page is the PFTH — the offer the customer gets. The goods are the lines below; what we
  // bear under the Incoterm (freight, insurance …) is quoted on lines of its own, kept apart here and saved as lines
  // that carry their kind. Until the customer agrees the terms can change with the offer; afterwards the page is read.
  const intl = order.mode === "INTERNATIONAL_TRADE";
  const terms = intl ? (order.tradeTerms as unknown as TradeTerms | null) : null;
  const chargeOf = new Map<string, Row & { charge?: string | null }>();
  if (intl) { for (const l of lines as (Row & { charge?: string | null })[]) if (l.charge) chargeOf.set(l.charge, l); lines = (lines as (Row & { charge?: string | null })[]).filter((l) => !l.charge); }
  const pfDoc = intl ? await prisma.document.findFirst({ where: { serviceOrderId: order.id, type: "PF", voidedAt: null }, select: { no: true } }) : null;
  const pfOwed = pfDoc ? (await prisma.invoice.count({ where: { no: pfDoc.no, cancelledAt: null } })) > 0 : false; // the customer agreed: the PFTH is owed and stays as it is
  const termsOpen = intl && ["RECEIVED", "ASSIGNED", "DIAGNOSING", "QUOTE_PENDING"].includes(order.status);
  if (pfOwed) edit = false;
  // a repair line written without a quantity is one job (the quantity column is folded on a repair quotation, 2026-12-30)
  const repairQuote = order.mode === "REPAIR" || order.mode === "PARTNER_REPAIR";
  // … and on an order with one machine a line with no machine named is that machine's (its column is folded too)
  const onlyAsset = repairQuote && order.assets.length === 1 ? order.assets[0].asset.code : undefined;
  async function save(f: FormData) {
    "use server";
    await guarded(async () => {
      const me = await currentEmployee(); await assertOrderAccess(me, no);
      const rows = Array.from({ length: ROWS }, (_, i) => ({ assetCode: str(f, `a${i}`) ?? onlyAsset, partSku: str(f, `s${i}`), description: str(f, `d${i}`) ?? "", descriptionLocal: str(f, `l${i}`), qty: num(f, `q${i}`) ?? (repairQuote && str(f, `d${i}`) ? 1 : 0), unit: str(f, `u${i}`) ?? "pcs", unitPrice: num(f, `p${i}`) ?? 0, unitCost: num(f, `c${i}`), leadDays: num(f, `t${i}`) != null ? Math.round(num(f, `t${i}`)!) : null, customerDocNo: str(f, `r${i}`) ?? null, drop: f.get(`x${i}`) === "1" }))
        .filter((r) => !r.drop).map(({ drop: _drop, ...r }) => r).filter((l) => l.description && l.qty > 0); // 删行 (朱总 2026-12-23 "开放报价单行删除"): a ticked line is left out of the set that is saved
      if (!rows.length) throw new Error("QUOTE_NEEDS_LINE");
      const cur0 = await prisma.serviceOrder.findUniqueOrThrow({ where: { no }, select: { mode: true, documents: { where: { type: "PF", voidedAt: null }, select: { no: true } } } });
      const pfi = cur0.mode === "INTERNATIONAL_TRADE" && can.editPrice(me) ? await import("@/server/export") : null;
      let sigBefore: string | undefined;
      if (pfi) {
        // the costs of the Incoterm: a line each where an amount is written; what is ticked is in the price of the goods
        const charges = CHARGE_KINDS.map((k, j) => ({ kind: k, description: str(f, `d${ROWS + j}`) ?? "", price: num(f, `p${ROWS + j}`) ?? 0, cost: num(f, `c${ROWS + j}`) })).filter((c) => c.price > 0);
        const noCost = charges.filter((c) => c.cost == null).map((c) => c.kind);
        if (noCost.length && (can.cost(me) || can.margin(me))) throw new Error(`CHARGE_COST:${noCost.join(",")}`); // Sales: the system keeps the cost it has, or asks for an estimate (setQuoteLines)
        const t2 = { incoterm: str(f, "tIncoterm"), place: str(f, "tPlace"), destPort: f.has("tDestPort") ? String(f.get("tDestPort") ?? "") : undefined, paymentTerms: str(f, "tPaymentTerms"), paymentDays: num(f, "tPaymentDays"), advancePct: num(f, "tAdvancePct"), chargesIncluded: f.has("tIncoterm") ? CHARGE_KINDS.filter((k) => f.get(`inc_${k}`)) : undefined };
        const next = await pfi.setProformaTerms({ no, actorCode: me.code, terms: t2, preview: true });
        for (const c of charges) rows.push({ assetCode: undefined, partSku: undefined, description: c.description || chargeLabel(c.kind, next), descriptionLocal: undefined, qty: 1, unit: "lot", unitPrice: c.price, leadDays: null, customerDocNo: null, unitCost: c.cost, charge: c.kind } as (typeof rows)[number]);
        const gaps = pfi.proformaGaps(next, rows as { charge?: string; qty: number; unitPrice: number }[]);
        if (gaps.length) throw new Error(`INCOTERM_CHARGES:${next.incoterm}:${gaps.join(",")}`);
        if (cur0.documents.length) sigBefore = await pfi.proformaSignature(no);
        await pfi.setProformaTerms({ no, actorCode: me.code, terms: t2 });
      }
      const r = await setQuoteLines({ serviceOrderNo: no, actorCode: me.code, lines: rows, warrantyDays: num(f, "warrantyDays") });
      if (r.costPending.length) throw new Error(`QUOTE_COST_PENDING:${r.costPending.join("、")}`); // the lines are saved; the quote waits for the cost
      if (!can.editPrice(me)) return { ok: "quoteItemsSaved", to: `/service-orders/${no}/quote` }; // saved for sales to price; the order does not move
      const cur = await prisma.serviceOrder.findUniqueOrThrow({ where: { no }, select: { status: true } });
      if (["RECEIVED", "ASSIGNED", "DIAGNOSING"].includes(cur.status)) await catchUpOrder(no, "QUOTE_PENDING", me.code);
      if (pfi) { // the offer is the proforma invoice: made out now, or the same number revised
        const pf = await pfi.saveProforma(no, me.code, sigBefore);
        if (r.marginApproval !== "NO_COST" && r.marginApproval !== "PENDING") return { ok: pf.rev ? `${pf.no} · Rev. ${pf.rev}` : pf.no, to: `/service-orders/${no}/quote` };
      }
      return { ok: r.marginApproval === "NO_COST" ? "quoteNoCost" : r.marginApproval === "PENDING" ? "quoteNeedsMd" : no, to: `/service-orders/${no}` }; // 低于最低售价或毛利底线: the order page opens with the notice (2026-11-18)
    }, `/service-orders/${no}/quote`);
  }
  async function setAdvance(f: FormData) {
    "use server";
    await guarded(async () => { const me = await currentEmployee(); await assertOrderAccess(me, no); await (await import("@/server/export")).setProformaTerms({ no, actorCode: me.code, terms: { advancePct: num(f, "tAdvancePct") ?? 0 } }); return { ok: "advanceSaved", to: `/service-orders/${no}/quote` }; }, `/service-orders/${no}/quote`);
  }
  async function hint(f: FormData) {
    "use server";
    await guarded(async () => { const me = await currentEmployee(); await assertOrderAccess(me, no); await suggestPrice({ no, actorCode: me.code, note: String(f.get("note") ?? "") }); return { ok: "priceHintSent", to: `/service-orders/${no}/quote` }; }, `/service-orders/${no}/quote`);
  }
  // Sales does not see what we paid; the system turns it into two prices to quote by (MD 2026-11-17 18:29):
  // 最低售价 = cost ÷ (1 − margin floor of this business), 建议售价 = 10 % above it.
  const saved = order.lines.length > 0;
  const byPrice = new Map<number, { min: number; suggest: number }>();
  lines.forEach((l, i) => { const part = parts.find((p) => (l.partId && p.id === l.partId) || (l.partSku && p.sku === l.partSku)); const c = Number(l.unitCost ?? 0) || Number(part?.lastCost ?? 0); if (c > 0 && floor < 1) { const min = c / (1 - floor); byPrice.set(i, { min, suggest: min * 1.1 }); } });
  const partnerMode = order.mode === "PARTNER_REPAIR";
  // v5 P0-2 (MD Q7): a cost the system brought says where it comes from — 最近采购价 · POTH… · date
  const partOf = (l: Row) => parts.find((p) => (l.partId && p.id === l.partId) || (l.partSku && p.sku === l.partSku));
  const srcOf = new Map<number, string>();
  if (seeCost) for (const [i, l] of lines.entries()) {
    const part = partOf(l); if (!part || !(Number(part.lastCost ?? 0) > 0) || l.costEst) continue;
    if (l.unitCost != null && Math.abs(Number(l.unitCost) - Number(part.lastCost)) > 0.005) continue; // a figure the MD / finance wrote
    const bt = batchOf.get(part.id);
    srcOf.set(i, bt ? u("costSrcBatch", { no: bt.no, date: localIso(bt.date)!.slice(0, 10) }) : u("costSrcLast"));
  }
  const below = seeCost ? belowMinLines(lines.map((l) => ({ qty: Number(l.qty), unitPrice: Number(l.unitPrice ?? 0), unitCost: l.unitCost != null ? Number(l.unitCost) : l.costRef != null ? Number(l.costRef) : null })), floor) : [];
  const estCol = edit && !seeCost && !partnerMode; // Sales: its own estimate, only where the system has no cost (朱总 2026-11-18)
  const cols = seeCost || estCol ? "md:grid-cols-4 xl:grid-cols-[120px_140px_2fr_2fr_168px_64px_60px_76px_100px_100px]" : seePrice ? "md:grid-cols-4 xl:grid-cols-[120px_140px_2fr_2fr_168px_64px_60px_76px_100px]" : "md:grid-cols-3 xl:grid-cols-[120px_140px_2fr_2fr_168px_64px_60px_76px]";
  // 表单清理 (2026-12-30, PRD「按客户定流程」): a repair quotation is written as 维修内容 · 工期 · 单价 — the machine (when the
  // order has one), the part number, the Thai wording, quantity and unit are folded behind 「显示全部列」 and come up by
  // themselves when a line already uses one of them. The customer's own document number stands for a customer with its
  // own flow (a KA writes it on every line); for everyone else it folds too. Trade and project quotations are untouched.
  const slim = order.mode === "REPAIR" || order.mode === "PARTNER_REPAIR";
  const ka = slim ? await onOwnFlows(order.customerId) : false;
  const showAsset = order.assets.length > 1, showDoc = ka || theirNo.size > 0 || lines.some((l) => !!l.customerDocNo);
  const allCols = slim && lines.some((l) => !!l.partSku || !!l.partId || !!l.descriptionLocal || Number(l.qty) !== 1 || (l.unit ?? "pcs") !== "pcs");
  const slimCols = [showAsset ? "120px" : null, "minmax(0,3fr)", showDoc ? "168px" : null, "96px", seePrice ? "120px" : null, seeCost || estCol ? "120px" : null].filter(Boolean).join(" ");
  const fold = (on: boolean) => (slim && on ? " q-fold" : "");
  return (
    <StepPage order={order} title={intl ? <>{u("pfTitle")} {pfDoc ? <span className="font-mono">{pfDoc.no}</span> : null}{terms?.pfRev ? <span className="ml-2 text-base font-semibold text-navy/70">Rev. {terms.pfRev}</span> : null}</> : edit && ["IN_PROGRESS", "ACCEPTANCE_PENDING", "ACCEPTED"].includes(order.status) ? u("step_requote") : !edit && !items ? <>{u("step_quote")} <span className="font-mono">{order.no}</span></> : u("step_quote")}
      extraActions={pfDoc && seePrice ? <a href={`/api/documents/${pfDoc.no}/render?format=pdf`} className={btnGhost}>{u("pfPdf")}</a> : undefined} notice={intl ? (pfOwed ? u("pfOwedNote", { no: pfDoc!.no }) : pfDoc ? u("pfOfferNote", { no: pfDoc.no }) : edit ? u("pfNewNote") : undefined) : undefined} ok={ok === "quoteItemsSaved" ? u("quoteItemsSaved") : ok === "priceHintSent" ? u("priceHintSent") : ok} error={error} kind={edit || items ? "quote" : undefined} uploadTitle={u("upQuoteTitle")} uploadHint={u("upQuoteHint")} lineFields={{ description: "d", qty: "q", unit: "u", unitPrice: "c" }} saveLabel={edit ? (intl ? u(pfDoc ? "pfSaveAgain" : "pfSave") : ["IN_PROGRESS", "ACCEPTANCE_PENDING", "ACCEPTED"].includes(order.status) ? t("save") : u("saveQuote")) : items ? u("saveQuoteItems") : ""}>
      {/* 开票前可改价格和成本 (朱总 2026-11-28) */}
      {modeSt && (modeSt.unset || modeSt.doubt) && modeSt.mayConfirm ? <RepairModeBox st={modeSt} floors={floors} variant="banner" back="quote" /> : modeSt ? <RepairModeBox st={modeSt} floors={floors} variant="line" back="quote" /> : null}
      {order.lockedAt ? <Alert>{u("requoteLocked")}</Alert> : edit && ["IN_PROGRESS", "ACCEPTANCE_PENDING"].includes(order.status) ? <Alert>{u("requoteAfterPo")}</Alert> : null}
      {/* whoever may not change the quote reads it: the same form, its fields greyed (朱总 2026-11-30: every role opens the form, not an overview) */}
      <form id="f" action={save}><fieldset disabled={!edit && !items} className="contents">
        <Card title={u("quoteLines")}>
          {/* 一台设备一个总价 (朱总 2026-12-12): several lines for one machine print as one priced row on the customer's papers */}
          {!intl ? <p className="mb-2 text-xs text-slate">{u("quoteByMachineHint")}</p> : null}
          {(() => { // 缺成本: one red banner of its own, in every view that carries a cost column (MD Q2; Jessie 2026-11-18)
            if (partnerMode || (!seeCost && !estCol)) return null;
            const miss = lines.map((l, i) => (Number(l.qty) > 0 && l.unitCost == null && l.costRef == null && !(Number(partOf(l)?.lastCost ?? 0) > 0) ? i + 1 : 0)).filter(Boolean);
            const all = [...new Set([...miss, ...badCost])].sort((a, b) => a - b);
            return all.length ? <div role="alert" className="rounded-lg border border-[#C0392B] bg-[#FDECEC] px-3 py-2 text-sm font-semibold text-[#C0392B]">{seeCost ? u("costMissingBanner", { list: all.join("、") }) : u("estMissingBanner", { list: all.join("、") })}</div> : null; })()}
          {fromInth && <Alert>{u("quoteFromInth")}</Alert>}
          <p className="mb-2 text-xs text-navy/70">{u("quoteSkuOptional")}</p>
          {!edit && !pfOwed && <Alert>{u(items ? "quoteItemsNote" : "quoteReadOnly")}</Alert>}
          {edit && order.priceHint && <Alert>{u("priceHintFrom")}：{order.priceHint}</Alert>}
          {seeCost && order.marginPct != null && Number(order.marginPct) < floor && <Alert>{u("marginBelowFloor", { pct: (Number(order.marginPct) * 100).toFixed(1), floor: Math.round(floor * 100) })}</Alert>}
          {seeCost && <BelowMinAlert rows={ROWS} floor={floor} label={u("belowMinNote", { list: "{list}" })} initial={below.map((x) => `#${x.n} ${x.price.toFixed(2)} < ${x.min.toFixed(2)}`).join("、")} />}
          {order.quoteSource && !order.quoteSentAt && <p className="mb-2 rounded-lg border border-[#E0A93B] bg-[#FFF6DC] px-3 py-2 text-sm text-[#8A5200]">{u(order.quoteSource === "PRTH" ? "autoQuotePartner" : "autoQuoteInth", { pct: Math.round(floor * 100) })}</p>}
          {autoPlans.length > 0 && <ul className="mb-2 space-y-1 text-xs text-navy/75">{autoPlans.map((x) => <li key={x.no}><Link href={`/doc/${x.no}`} className="font-mono text-blue underline">{x.no}</Link> · {x.asset}{seeCost && x.cost != null ? ` · ${u("estimatedCost")} ${x.cost.toFixed(2)}` : ""}{x.plan ? ` · ${x.plan}` : ""}</li>)}</ul>}
          {partner && seeHist && <p className="mb-2 text-xs text-navy/70">{u("partnerQuoteNote")}{[...partnerCosts].map(([a, c]) => ` · ${a}: ${c.toFixed(2)}`).join("")}</p>}
          <div className={slim ? "q-slim" : undefined} style={slim ? ({ "--q-slim": slimCols } as React.CSSProperties) : undefined}>
          {slim && <label data-all-cols className="mb-2 flex w-fit cursor-pointer items-center gap-2 text-xs text-navy/70"><input type="checkbox" className="q-all h-4 w-4" defaultChecked={allCols} />{u("quoteAllCols")}</label>}
          <div className={`hidden gap-2 text-xs text-navy/70 xl:grid q-row ${cols}`}><span className={fold(!showAsset).trim() || undefined}>{t("asset")}</span><span className={fold(true).trim() || undefined}>{u("partSku")}</span><span>{u("descEn")}</span><span className={fold(true).trim() || undefined}>{u("descTh")}</span><span className={fold(!showDoc).trim() || undefined}>{u("quoteCustomerDoc")}</span><span className={fold(true).trim() || undefined}>{t("qty")}</span><span className={fold(true).trim() || undefined}>{u("uom")}</span><span>{u("quoteLeadDays")}</span>{seePrice && <span>{t("price")}</span>}{seeCost && <span>{u("unitCost")}</span>}{estCol && <span>{u("estCost")}</span>}</div>
          {/* 朱总 2026-12-29: 一台设备只出一行，要加再点「加一行」；每行右边的 ✕ 删掉这一行（清空的行不保存） */}
          <RevealRows initial={Math.max(lines.length, 1)} addLabel={u("addLine")} removeLabel={(edit || items) && !order.lockedAt ? u("removeLine") : undefined}>
            {Array.from({ length: ROWS }, (_, i) => { const l = lines[i]; return (
              <div key={i} className={`grid grid-cols-2 gap-2 q-row ${cols}`}>
                <select name={`a${i}`} defaultValue={l?.assetCode ?? order.assets[0]?.asset.code} className={`${inputCls}${fold(!showAsset)}`}><option value="">—</option>{order.assets.map((x) => <option key={x.assetId} value={x.asset.code}>{x.asset.code}</option>)}</select>
                <input name={`s${i}`} list="parts" placeholder={u("partSku")} defaultValue={l?.partSku ?? parts.find((p) => p.id === l?.partId)?.sku ?? ""} className={`${inputCls}${fold(true)}`} />
                <input name={`d${i}`} defaultValue={l?.description ?? ""} placeholder={u("descEn")} className={inputCls} />
                <input name={`l${i}`} defaultValue={l?.descriptionLocal ?? ""} className={`${inputCls}${fold(true)}`} placeholder="ภาษาไทย" />
                {/* 客户单据编号 (鼎亨 2026-12-12): the customer's own number for this line — what they gave with the machine in the portal is filled in for them to see */}
                <input name={`r${i}`} maxLength={80} placeholder={u("quoteCustomerDoc")} title={u("quoteCustomerDocHint")} defaultValue={l?.customerDocNo ?? (l?.assetCode ? theirNo.get(l.assetCode) : undefined) ?? ""} className={`${inputCls} font-mono${fold(!showDoc)}`} />
                <input name={`q${i}`} type="number" step="0.001" placeholder={t("qty")} defaultValue={l ? Number(l.qty) : slim ? 1 : ""} className={`${inputCls}${fold(true)}`} />
                <input name={`u${i}`} defaultValue={l?.unit ?? "pcs"} className={`${inputCls}${fold(true)}`} />
                {/* 工期（天）(朱总 2026-12-12): what the customer reads on the quotation in place of the SKU */}
                <input name={`t${i}`} type="number" step="1" min="0" max="999" inputMode="numeric" placeholder={leadHint != null ? u("quoteLeadFrom", { n: leadHint }) : u("quoteLeadDays")} title={u("quoteLeadDaysHint")} defaultValue={l?.leadDays ?? ""} className={inputCls} />
                {seePrice && <input name={`p${i}`} type="number" step="0.01" placeholder={t("price")} readOnly={!edit} defaultValue={l?.unitPrice != null ? Number(l.unitPrice) : ""} className={`${inputCls} ${edit ? "" : "bg-[#F1F4F8] text-navy/70"}`} />}
                {seeCost && <input name={`c${i}`} type="number" step="0.01" readOnly={!edit} defaultValue={l?.unitCost != null ? Number(l.unitCost) : l?.costRef != null ? Number(l.costRef) : ""} placeholder={u("costPh")} className={`${inputCls} ${edit ? "" : "bg-[#F1F4F8] text-navy/70"} ${l && Number(l.qty) > 0 && l.unitCost == null && l.costRef == null && !partnerMode || badCost.includes(i + 1) ? "field-bad" : ""}`} />}
                {seeCost && l && Number(l.qty) > 0 && l.unitCost == null && l.costRef == null && !partnerMode && <span className="text-[11px] font-semibold text-[#C0392B] row-note">{u("costMissingRow", { n: i + 1 })}</span>}
                {estCol && (() => { const sys = !!l && !l.costEst && (l.unitCost != null || l.costRef != null || Number(partOf(l)?.lastCost ?? 0) > 0); return sys
                  ? <input type="text" readOnly disabled tabIndex={-1} aria-readonly="true" value={u("estSys")} placeholder={u("estCost")} className={`${inputCls} bg-[#F1F4F8] text-navy/70`} />
                  : <input name={`c${i}`} type="number" step="0.01" min="0" defaultValue={l?.costEst && l.unitCost != null ? Number(l.unitCost) : ""} placeholder={u("estPh")} className={`${inputCls} ${badCost.includes(i + 1) ? "field-bad" : ""}`} />; })()}
                {estCol && (badCost.includes(i + 1) || (!!l && Number(l.qty) > 0 && l.unitCost == null && l.costRef == null && !(Number(partOf(l)?.lastCost ?? 0) > 0))) && <span className="text-[11px] font-semibold text-[#C0392B] row-note">{u("estMissingRow", { n: i + 1 })}</span>}
                {estCol && l && Number(l.qty) > 0 && byPrice.get(i) && <RowMinNote i={i} min={byPrice.get(i)!.min} text={u("priceHint", { n: i + 1, suggest: byPrice.get(i)!.suggest.toFixed(2), min: byPrice.get(i)!.min.toFixed(2) })} belowText={u("priceBelowMin")} initialBelow={Number(l.unitPrice ?? 0) > 0 && Number(l.unitPrice) < byPrice.get(i)!.min - 0.005} />}
                {l?.costEst && (seeCost || estCol) && <span className="row-note"><span className="rounded bg-[#E5E9EF] px-1.5 py-0.5 text-[11px] text-navy/70">{u("estTag")}</span>{seeCost && <span className="ml-1 text-[11px] text-navy/70">{u("estByRow", { n: i + 1 })}</span>}</span>}
                {seeCost && srcOf.get(i) && <span className="text-[11px] text-navy/70 row-note">{u("costSrc", { n: i + 1, src: srcOf.get(i)! })}</span>}
              </div>); })}
          </RevealRows>
          </div>
          <PartDropdown formId="f" sku="s" name="d" local="l" unit="u" labels={{ none: u("partNotListed"), onHand: u("briefOnHand"), own: u("partOfModel") }} parts={parts.map((p) => ({ sku: p.sku, vendorPartNo: p.vendorPartNo, name: p.name, nameLocal: p.nameLocal, unit: p.unit }))} />
          {intl && terms && seePrice && (() => {
            const need = INCOTERM_CHARGES[terms.incoterm] ?? [];
            const included = terms.chargesIncluded ?? [];
            return (
              <div className="mt-4 rounded-xl border border-navy/20 bg-[#F7FAFE] p-3">
                <h3 className="font-semibold text-navy">{u("pfTermsTitle")} <span className="ml-1 font-normal text-navy/70">{incotermLine(terms)}</span></h3>
                <p className="mb-2 text-xs text-navy/70">{u("pfTermsHint")}</p>
                {termsOpen && edit ? (
                  <div className="grid grid-cols-2 gap-2 md:grid-cols-3 xl:grid-cols-6">
                    <Field label={u("incoterms")}><select name="tIncoterm" defaultValue={terms.incoterm} className={inputCls}>{INCOTERMS.map((c) => <option key={c} value={c}>{c} · {u(`incoterm_${c}`)}</option>)}</select></Field>
                    <Field label={u("incotermPlace")}><input name="tPlace" required defaultValue={terms.place} className={inputCls} /></Field>
                    <Field label={u("destPort")}><input name="tDestPort" defaultValue={terms.destPort ?? ""} className={inputCls} /></Field>
                    <Field label={u("paymentTerms")}><input name="tPaymentTerms" required defaultValue={terms.paymentTerms} className={inputCls} /></Field>
                    <Field label={u("paymentDaysAfterCi")}><input name="tPaymentDays" type="number" min="0" defaultValue={terms.paymentDays} className={inputCls} /></Field>
                    <Field label={u("advancePct")}><input name="tAdvancePct" type="number" min="0" max="100" step="1" defaultValue={terms.advancePct ?? 0} className={inputCls} /></Field>
                  </div>
                ) : <p className="text-sm">{terms.paymentTerms}{Number(terms.advancePct ?? 0) > 0 ? ` · ${u("advancePct")} ${Number(terms.advancePct)}${order.total != null ? ` = ${order.currency} ${advanceOf(Number(order.total), terms.advancePct).toLocaleString("en-US", { minimumFractionDigits: 2 })}` : ""}` : ""}</p>}
                <h4 className="mt-3 text-sm font-semibold text-navy">{u("pfChargesTitle")}</h4>
                <p className="mb-2 text-xs text-navy/70">{u("pfChargesHint")}</p>
                <div className={`hidden gap-2 text-xs text-navy/70 md:grid ${seeCost || estCol ? "md:grid-cols-[170px_2fr_110px_110px_150px]" : "md:grid-cols-[170px_2fr_110px_150px]"}`}><span>{u("pfCharge")}</span><span>{u("pfChargeWording")}</span><span>{u("pfChargeAmount", { ccy: order.currency })}</span>{(seeCost || estCol) && <span>{u(seeCost ? "unitCost" : "estCost")}</span>}<span>{u("pfChargeIncluded")}</span></div>
                <div className="space-y-2">
                  {CHARGE_KINDS.map((k, j) => { const l = chargeOf.get(k); const i = ROWS + j; return (
                    <div key={k} data-charge={k} className={`grid grid-cols-2 gap-2 max-md:rounded-xl max-md:border max-md:border-hair max-md:bg-white max-md:p-3 ${seeCost || estCol ? "md:grid-cols-[170px_2fr_110px_110px_150px]" : "md:grid-cols-[170px_2fr_110px_150px]"}`}>
                      <div className="col-span-2 self-center text-sm md:col-span-1"><span className="font-semibold">{u(`charge_${k}`)}</span> <span data-need hidden={!need.includes(k)} className="ml-1 whitespace-nowrap rounded bg-alert/15 px-1.5 py-0.5 text-[11px] font-semibold text-alert-ink">{u("pfChargeNeeded")}</span></div>
                      <input name={`d${i}`} defaultValue={l?.description ?? chargeLabel(k as ChargeKind, terms)} readOnly={!edit} className={`${inputCls} col-span-2 md:col-span-1`} />
                      <input name={`p${i}`} type="number" step="0.01" min="0" readOnly={!edit} placeholder={u("pfChargeAmount", { ccy: order.currency })} defaultValue={l?.unitPrice != null ? Number(l.unitPrice) : ""} className={inputCls} />
                      {(seeCost || estCol) && <input name={`c${i}`} type="number" step="0.01" min="0" readOnly={!edit} placeholder={u(seeCost ? "unitCost" : "estCost")} defaultValue={l?.unitCost != null && (seeCost || l.costEst) ? Number(l.unitCost) : ""} className={inputCls} />}
                      <input type="hidden" name={`q${i}`} value="1" />
                      <label className="col-span-2 flex items-center gap-2 self-center text-sm md:col-span-1"><input type="checkbox" name={`inc_${k}`} defaultChecked={included.includes(k as ChargeKind) && !l} disabled={!edit} className="h-4 w-4" />{u("pfChargeIncludedTick")}</label>
                    </div>); })}
                </div>
                {termsOpen && edit && <IncotermNeeds select="tIncoterm" needs={INCOTERM_CHARGES} />}
              </div>); })()}
          {seePrice && <QuoteSum plain={!seeCost} rows={intl ? ROWS + CHARGE_KINDS.length : ROWS} vatRate={vatRate} floor={seeCost ? floor : 0} currency={order.currency} labels={{ subtotal: u("quoteSubtotal"), vat: t("vat"), total: u("quoteTotal"), cost: seeCost ? u("quoteCost") : "", margin: seeCost ? u("quoteMargin") : "", below: seeCost ? u("quoteBelowFloor", { floor: Math.round(floor * 100) }) : "", noCost: seeCost ? u("quoteNoCost") : "" }} />}
          <p className="text-xs text-navy/70">{u("estNote")}</p>
          {seeCost && <p className="text-xs text-navy/70">{u("quoteVatNote")} {u("marginRuleNote", { floor: Math.round(floor * 100) })}</p>}
          <div className="mt-2 max-w-xs"><Field label={u("customerWarrantyDays")}><input name="warrantyDays" type="number" min="0" defaultValue={order.warrantyDays ?? ""} placeholder={partner ? u("warrantyBackToBack") : ""} className={inputCls} /></Field></div>
          {!seePrice ? null : !rate ? (
            <Alert>{u("fxMissing", { ccy: order.currency })} <Link href="/admin" className="underline">{u("fxGoAdmin")}</Link></Alert>
          ) : order.currency !== "CNY" && (
            <p className={`text-xs ${rate.ageDays > 3 ? "font-semibold text-alert-ink" : "text-navy/70"}`}>
              {u("fxLine", { ccy: order.currency, rate: rate.rateToCny.toFixed(6), mark: fxMark(u, rate.source, rate.rateDate) })}
              {order.totalCny != null && ` · ${u("fxTotal", { amount: Number(order.totalCny).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 }) })}`}
              {rate.ageDays > 3 && ` · ${u("fxStale", { days: rate.ageDays })}`}
            </p>
          )}
        </Card>
      </fieldset></form>
      {intl && pfOwed && hasRole(me, "MD") && !order.lockedAt && <Card title={u("advancePct")}>
        <form action={setAdvance} className="flex flex-wrap items-end gap-2"><input name="tAdvancePct" type="number" min="0" max="100" step="1" defaultValue={terms?.advancePct ?? 0} className={`${inputCls} w-28`} /><button className={btnGhost}>{t("save")}</button></form>
        <p className="mt-1 text-xs text-navy/70">{u("advanceMdNote")}</p>
      </Card>}
      {!seePrice && <Card title={u("priceHintTitle")}>
        <form action={hint} className="flex flex-wrap gap-2"><input name="note" required defaultValue={order.priceHint ?? ""} placeholder={u("priceHintPh")} className={`${inputCls} min-w-0 flex-1`} /><button className={btnGhost}>{u("priceHintSend")}</button></form>
        <p className="mt-1 text-xs text-navy/70">{u("priceHintNote")}</p>
      </Card>}
    </StepPage>
  );
}
