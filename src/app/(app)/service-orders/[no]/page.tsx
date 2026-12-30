import { beforeAcceptance, earlyInvoice } from "@/lib/early-invoice";
import { inquiryPapers, orderCustomerRefs } from "@/server/er-refs";
import { SealMenu } from "@/components/SealMenu";
import { missingCostLines } from "@/lib/margin";
import { docTypeAllowed } from "@/server/scope";
import { Icon } from "@/components/Icon";
import { FxDoc } from "@/components/FxDoc";
import { docRateNote } from "@/server/fx";
import { assertOrderAccess } from "@/server/scope";
import { fxMark } from "@/lib/fx-label";
import { can, hasRole, isApprover, isFinDocNo, pathAllows } from "@/lib/caps";
import { skuGaps } from "@/server/purchasing";
import { localIso } from "@/lib/dates";
import Link from "next/link";
import { getLocale, getTranslations } from "next-intl/server";
import { prisma } from "@/lib/db";
import { advanceServiceOrder } from "@/server/slm";
import { currentEmployee } from "@/server/auth";
import { guarded } from "@/lib/action-result";
import { maskName } from "@/lib/mask";
import { Flash } from "@/components/Flash";
import { OrderProgress } from "@/components/OrderProgress";
import { OrderStatusBadge } from "@/components/StatusBadge";
import { Alert, AssetTriple, Card, FaultText, Field, Grid, PageHeader, Table, Tag, Value, btnBlue, btnGhost, btnPrimary, inputCls } from "@/components/ui";
import { ORDER_TRANSITIONS, type OrderStatus } from "@/lib/lifecycle";
import { nextSteps, reportsFor, stepHref, type StepKey } from "@/lib/order-steps";
import { businessClosureOn } from "@/lib/closure";
import { pdfAvailable } from "@/server/office";
import { marginFloor, modeRules } from "@/server/modes";
import { RepairModeBox } from "@/components/RepairModeBox";
import { isRepairPair, modeChangeState } from "@/server/repair-mode";
import { isTradeMode, isItemMode, isConsultingMode, quoteJustCancels, billsBeforeTax, simpleFlowAllowed, agreeAllowed, modeNeedsAsset } from "@/lib/modes";
import { exportCloseBlockers, incotermLine, missingExportDocs, requiredExportDocs, type TradeTerms } from "@/lib/export";
import { advanceOpen } from "@/server/export";
import { invoiceDue, nextMilestone, type ProjectInfo } from "@/lib/project";
import { declineCloseBlockers, feeTotal, undoDeclineBlocker, type DeclineFee } from "@/lib/decline";
import { closeDeclinedAction, exportDocAction, undoDeclineAction } from "./actions";
import { approveMargin } from "@/server/slm";
import { releaseTerms, termsGuardFor } from "@/server/guardrails";
import { holdWords } from "@/server/hold-words";
import { loadOrder } from "./_shell";
import { OrderChain } from "@/components/OrderChain";
import { FlowStrip } from "@/components/FlowStrip";
import { OrderVoid } from "@/components/OrderVoid";
import { More } from "@/components/More";
import { orderFlow } from "@/server/flow";
import { orderChainSlots } from "@/server/order-chain";
import { ReplacedEquipment } from "@/components/ReplacedEquipment";
import { setOrderSales } from "@/server/payroll";

export const dynamic = "force-dynamic";

/**
 * 服务单详情 — wireframe 5. The page shows the order and what has been done; each step is its own form page,
 * reached from the "next step" panel. Only assigning is done inline (one select).
 */
export default async function OrderDetail({ params, searchParams }: { params: Promise<{ no: string }>; searchParams: Promise<{ ok?: string; error?: string }> }) {
  const { no } = await params;
  const { ok, error } = await searchParams;
  const order = await loadOrder(no);
  const me = await currentEmployee(); await assertOrderAccess(me, no);
  // 转采购必须有料号: the part lines that still have none, while the order is still before delivery
  const gaps = ["RECEIVED", "ASSIGNED", "DIAGNOSING", "QUOTE_PENDING", "IN_PROGRESS"].includes(order.status) ? await skuGaps(no).catch(() => []) : [];
  const [t, u, ts, te, locale, tInq, tPo] = await Promise.all([getTranslations("common"), getTranslations("ui"), getTranslations("orderStatus"), getTranslations("eventType"), getLocale(), getTranslations("inquiryStatus"), getTranslations("poStatus")]);
  const engineers = await prisma.employee.findMany({ where: { active: true, OR: [{ role: { in: ["ENGINEER", "MD"] } }, { extraRoles: { has: "ENGINEER" } }] }, orderBy: { name: "asc" } });
  const stamp = (d: Date) => new Intl.DateTimeFormat(locale, { ...(d.getFullYear() !== new Date().getFullYear() ? { year: "numeric" } : {}), month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hour12: false }).format(d);

  const jobs = order.repairJobs;
  // 客户拒绝报价 (2026-11-09): what is still open before the order may close
  const dec = order.decline;
  async function setNos(form: FormData) {
    "use server";
    await guarded(async () => { const actor = await currentEmployee(); const { setCustomerNumbers } = await import("@/server/corrections"); const v = (k: string) => String(form.get(k) ?? ""); await setCustomerNumbers({ no, actorCode: actor.code, prNo: v("prNo"), rfqNo: v("rfqNo"), srmNo: v("srmNo"), poNo: v("poNo") }); return "custNosSet"; }, `/service-orders/${no}`);
  }
  const ownFlow = await orderFlow(order.no).catch(() => null);
  const decFees = (dec?.fees as DeclineFee[] | null) ?? [];
  const decShape = dec ? {
    status: order.status, feeDue: feeTotal(decFees) > 0, invoiced: order.taxInvoices.some((x) => !x.voidedAt),
    returnNeeded: order.documents.some((d) => d.type === "ER" && !d.voidedAt), returnSigned: order.deliveries.some((d) => d.status === "SIGNED"),
    returnIssued: order.deliveries.some((d) => d.status === "ISSUED" || d.status === "SIGNED"),
  } : null;
  const declineOpen = decShape ? declineCloseBlockers(decShape) : undefined;
  const msShape = order.milestones.map((m) => ({ seq: m.seq, phase: m.phase, payPct: m.payPct == null ? null : Number(m.payPct), doneAt: m.doneAt, taxInvoiceNo: m.taxInvoiceNo }));
  // 贸易: where the purchase for this order stands — the first thing still open decides the next step
  const openInq = order.inquiries.find((x) => x.status === "OPEN"), toOrder = order.inquiries.find((x) => x.status === "COMPARED");
  const openPo = order.purchaseOrders.find((x) => !["RECEIVED", "CANCELLED"].includes(x.status));
  const buying = !isTradeMode(order.mode) ? undefined : openInq ? ("QUOTE" as const) : toOrder ? ("ORDER" as const) : openPo ? ("RECEIVE" as const) : undefined;
  const buyHref = openInq ? `/purchasing/inquiries/${openInq.no}` : toOrder ? `/purchasing/inquiries/${toOrder.no}` : openPo ? `/purchasing/orders/${openPo.no}` : "";
  // 国际贸易 (朱总 2026-11-30): the advance comes before the purchase; the customs papers before the balance
  const intlOrder = order.mode === "INTERNATIONAL_TRADE";
  const adv = intlOrder ? await advanceOpen(order.id) : null;
  const customsMissing = intlOrder && ["ACCEPTED", "INVOICED"].includes(order.status) ? missingExportDocs((order.tradeTerms as TradeTerms | null)?.incoterm, order.attachments as { kind?: string }[] | null).length : 0;
  const shape = {
    status: order.status, kind: order.kind, hasInspection: order.inspections.length > 0, hasQuote: order.lines.length > 0, hasJob: jobs.length > 0, jobFinished: jobs.some((j) => j.finishedAt),
    workshop: jobs.some((j) => j.location === "WORKSHOP") || order.documents.some((d) => d.type === "ER"),
    deliveriesSigned: order.deliveries.filter((d) => d.status === "SIGNED").length, deliveriesOpen: order.deliveries.filter((d) => d.status !== "SIGNED").length,
    invoicesUnpaid: order.invoices.filter((i) => !i.paidAt && !i.cancelledAt).length, hasAcceptance: !!order.acceptance,
    partner: order.mode === "PARTNER_REPAIR",
    project: order.mode === "AUTOMATION_PROJECT" ? { planned: !!(order.project as ProjectInfo | null)?.solution || ((order.requestLines as unknown[] | null) ?? []).length > 0, invoiceDue: invoiceDue(msShape).length } : undefined,
    consulting: isConsultingMode(order.mode), trade: isTradeMode(order.mode), intl: order.mode === "INTERNATIONAL_TRADE", stockOuts: order.stockMovements.filter((m) => m.direction === "OUT").length,
    declineOpen, buying, advanceOpen: !!adv && adv.open > 0.004, customsMissing, pfMissing: intlOrder && !order.documents.some((d) => d.type === "PF" && !d.voidedAt),
    simple: order.simpleFlow, // 简易维修 (朱总 2026-11-29)
    taxDue: billsBeforeTax(order.mode) && !order.decline && order.invoices.some((i) => !i.cancelledAt && !i.taxInvoiceId), // billed on the IVTH, tax invoice still to come
  };
  // With invoicing and payments switched off (BUSINESS_CLOSURE), the order never points at those steps (trial 2026-11-05).
  const money = (k: StepKey) => k === "invoice" || k === "payment";
  // 统一角色权限表: what this person sees of the money on the order, and which steps are theirs
  const seePrice = can.price(me), seeCost = can.margin(me), seeInv = can.invoiceStatus(me), mayClose = can.bill(me);
  const mine = (k: StepKey) => !(money(k) && !seeInv) && !(k === "confirm" && !can.confirmPo(me));
  const steps = nextSteps(shape);
  const waitsMargin = order.marginApproval === "PENDING";
  // 测试 2026-11-18 P1: a priced line without cost — no margin, red, nothing goes to the MD or the customer
  const noCost = order.marginApproval === "NO_COST", gapLines = noCost ? missingCostLines(order.lines.map((l) => ({ qty: Number(l.qty), unitPrice: Number(l.unitPrice), unitCost: l.unitCost != null ? Number(l.unitCost) : null }))) : [];
  const primary0 = businessClosureOn() || !steps.primary || !money(steps.primary) ? steps.primary : undefined;
  const primary = primary0 && mine(primary0) ? primary0 : undefined;
  async function nudge() {
    "use server";
    await guarded(async () => {
      const me = await currentEmployee(); await assertOrderAccess(me, no);
      await prisma.serviceOrder.update({ where: { no }, data: { invoiceNudgedAt: new Date() } });
      await prisma.auditLog.create({ data: { actorId: me.id, action: "INVOICE_NUDGE", target: no } });
      return "nudged";
    }, `/service-orders/${no}`);
  }
  const handedToFinance = !!primary0 && money(primary0) && !seeInv; // 验收完成 → 已通知财务开票
  // 带票交付 / 验收前开票 (朱总 2026-12-15): invoiced, acceptance still to come — said on the order, and 开票 offered while nothing is issued
  const billedBeforeAcceptance = beforeAcceptance(order.status) && (order.taxInvoices.some((x) => !x.voidedAt) || order.invoices.some((x) => !x.cancelledAt));
  const earlyNow = !!earlyInvoice(order) && !billedBeforeAcceptance;
  const also = (businessClosureOn() ? steps.also : steps.also.filter((k) => !money(k))).filter(mine);
  // 开票前可改价格和成本 (朱总 2026-11-28): the quote stays reachable after the customer's PO and after acceptance, until an
  // invoice stands on the order — before acceptance for whoever prices (Sales, the MD), after it for the MD alone
  const revise = ["IN_PROGRESS", "ACCEPTANCE_PENDING", "ACCEPTED"].includes(order.status) && !dec && order.mode !== "AUTOMATION_PROJECT" && can.editPrice(me) && (!order.lockedAt || hasRole(me, "MD"))
    && !order.taxInvoices.some((x) => !x.voidedAt) && !order.invoices.some((x) => !x.cancelledAt);
  if (revise && !also.includes("quote") && primary !== "quote") also.push("quote");
  if (earlyNow && seeInv && !also.includes("invoice") && primary !== "invoice") also.push("invoice");
  // the partner page (progress, follow-ups, the check of the partner's evidence) stays one tap away — among the other things, not as a second "next"
  if (order.mode === "PARTNER_REPAIR" && !dec && !also.includes("partner")) also.unshift("partner");
  // 成本决算 (朱总 2026-11-28): before the invoice the real cost is settled — the step says so and opens on that card
  const settleFirst = false as boolean; // 成本认可不挡开票 (朱总 2026-12-18) — was: finance recognises the cost before the invoice; // finance's step; Sales see 开票 and the page says the cost waits
  const stepLabel = (s: StepKey) => (intlOrder && s === "quote" ? u("step_pfi") : intlOrder && s === "confirm" ? u("step_confirmPfi") : intlOrder && s === "payment" ? u(shape.advanceOpen ? "step_advance" : "step_balance") : s === "buy" ? u(`step_buy_${buying ?? "QUOTE"}`) : s === "invoice" && settleFirst ? u("step_settle") : s === "invoice" && shape.taxDue ? u("step_taxAfterBill") : s === "invoice" && order.status === "ACCEPTED" && billsBeforeTax(order.mode) && !order.decline ? u("step_billFirst") : s === "accept" && order.simpleFlow ? u("step_handover") : s === "confirm" && agreeAllowed(order.mode) ? u("step_confirmOrAgree") : s === "quote" && ["IN_PROGRESS", "ACCEPTANCE_PENDING", "ACCEPTED"].includes(order.status) ? u("step_requote") : u(`step_${s}`));
  const hrefOf = (s: StepKey) => (s === "buy" ? buyHref : s === "invoice" && settleFirst ? `${stepHref(order.no, s)}#cost` : stepHref(order.no, s));
  // a quote for machines is declined (its own step), not cancelled; a declined order closes from its own card
  const transitions = dec ? [] : ORDER_TRANSITIONS[order.status as OrderStatus].filter((s) => (s !== "CLOSED" || mayClose) && s === "CLOSED" || (s === "CANCELLED" && !(order.status === "QUOTE_PENDING" && !quoteJustCancels(order.mode))));
  // "项目完成" (flow step 10): the person confirms the close once the money is in; the system no longer closes by itself.
  const outstanding = order.invoices.filter((i) => !i.cancelledAt).reduce((s, i) => s + Math.max(0, Number(i.amountDue) - Number(i.paidAmount ?? 0) - Number(i.whtAmount ?? 0)), 0);
  const settledAwaitingClose = order.status === "INVOICED" && order.invoices.some((i) => !i.cancelledAt) && outstanding < 0.005;

  // 销售负责人: whose target this order counts toward
  const [owner, salesPeople, opener] = await Promise.all([
    order.salesId ? prisma.employee.findUnique({ where: { id: order.salesId }, select: { code: true, name: true } }) : null,
    prisma.employee.findMany({ where: { active: true, OR: [{ role: { in: ["SALES", "MD"] } }, { extraRoles: { has: "SALES" } }] }, orderBy: { code: "asc" }, select: { id: true, code: true, name: true } }),
    prisma.employee.findUnique({ where: { id: order.createdById }, select: { name: true } }),
  ]);
  // machines may join the order until it is invoiced; the list offers this customer's machines that were taken in and stand on no order yet
  const mayFixReport = hasRole(me, "MD", "SALES", "ENGINEER") && !["CLOSED", "CANCELLED"].includes(order.status);
  const mayAddMachines = hasRole(me, "MD", "SALES", "ENGINEER") && modeNeedsAsset(order.mode) && !["CLOSED", "CANCELLED", "DECLINED", "INVOICED"].includes(order.status) && !order.lockedAt && (await prisma.invoice.count({ where: { serviceOrderId: order.id, cancelledAt: null } })) === 0 && (await prisma.taxInvoice.count({ where: { serviceOrderId: order.id, voidedAt: null } })) === 0;
  const looseMachines = mayAddMachines ? await prisma.asset.findMany({ where: { customerId: order.customerId, events: { some: { type: "RECEIVED_WORKSHOP", serviceOrderId: null, sourceDocNo: { not: null } } }, orderLinks: { none: { serviceOrder: { status: { notIn: ["CLOSED", "CANCELLED", "DECLINED"] } } } } }, orderBy: { createdAt: "desc" }, take: 30, select: { code: true, type: true, serialNumber: true, model: { select: { code: true } } } }) : [];
  // 朱总 2026-12-23: what was entered wrong can be put right here — the reported problem, and a machine that does not belong on the order
  async function fixReport(form: FormData) {
    "use server";
    await guarded(async () => { const actor = await currentEmployee(); const { updateOrderReport } = await import("@/server/corrections"); await updateOrderReport({ no, actorCode: actor.code, reportedSymptom: String(form.get("reportedSymptom") ?? ""), reportedAlarm: String(form.get("reportedAlarm") ?? ""), productionImpact: String(form.get("productionImpact") ?? "") }); return "reportCorrected"; }, `/service-orders/${no}`);
  }
  async function setErp(form: FormData) {
    "use server";
    await guarded(async () => { const actor = await currentEmployee(); const { setErpProjectNo } = await import("@/server/corrections"); await setErpProjectNo({ no, actorCode: actor.code, erpProjectNo: String(form.get("erpProjectNo") ?? "") }); return "erpProjectSet"; }, `/service-orders/${no}`);
  }
  async function removeMachine(form: FormData) {
    "use server";
    await guarded(async () => { const actor = await currentEmployee(); const { removeMachineFromOrder } = await import("@/server/corrections"); await removeMachineFromOrder({ no, actorCode: actor.code, assetCode: String(form.get("assetCode") ?? ""), reason: String(form.get("reason") ?? ""), offReceipt: form.get("offReceipt") === "1" }); return "machineRemoved"; }, `/service-orders/${no}`);
  }
  async function addMachines(form: FormData) {
    "use server";
    await guarded(async () => { const actor = await currentEmployee(); const { addMachinesToOrder } = await import("@/server/slm"); await addMachinesToOrder({ no, actorCode: actor.code, assetCodes: String(form.get("codes") ?? "").split(/[\s,，、;；]+/) }); }, `/service-orders/${no}`);
  }
  async function setSales(form: FormData) {
    "use server";
    await guarded(async () => { const actor = await currentEmployee(); await setOrderSales({ no, actorCode: actor.code, salesCode: String(form.get("sales") || "") || null }); }, `/service-orders/${no}`);
  }
  async function assign(form: FormData) {
    "use server";
    await guarded(async () => {
      const me = await currentEmployee(); await assertOrderAccess(me, no);
      await advanceServiceOrder(no, "ASSIGNED", me.code, String(form.get("note") || "") || undefined, String(form.get("assignee") || "") || undefined);
    }, `/service-orders/${no}`);
  }
  async function contractDirect() {
    "use server";
    await guarded(async () => { const me = await currentEmployee(); await assertOrderAccess(me, no); await advanceServiceOrder(no, "IN_PROGRESS", me.code, "CONTRACT"); }, `/service-orders/${no}`);
  }
  async function move(form: FormData) {
    "use server";
    await guarded(async () => { const me = await currentEmployee(); await assertOrderAccess(me, no); await advanceServiceOrder(no, form.get("to") as OrderStatus, me.code); }, `/service-orders/${no}`);
  }
  async function decideMargin(form: FormData) {
    "use server";
    await guarded(async () => { const me = await currentEmployee(); await assertOrderAccess(me, no); await approveMargin({ no, actorCode: me.code, decision: form.get("decision") as "APPROVED" | "REJECTED", note: String(form.get("note") || "") || undefined }); }, `/service-orders/${no}`);
  }
  async function letTermsGo(form: FormData) {
    "use server";
    await guarded(async () => { const me = await currentEmployee(); await assertOrderAccess(me, no); await releaseTerms({ no, actorCode: me.code, note: String(form.get("note") || "") || undefined }); }, `/service-orders/${no}`);
  }
  // 批复要看得见 (朱总 2026-12-12): what was decided on this order's price and terms, by whom and when — stays on the page
  const decided = await prisma.serviceOrder.findUnique({ where: { id: order.id }, select: { marginApprovedAt: true, marginApprovedBy: { select: { name: true, nameLocal: true } }, termsReleasedAt: true, termsReleasedBy: true, termsNote: true } });
  const termsBy = decided?.termsReleasedBy ? await prisma.employee.findUnique({ where: { code: decided.termsReleasedBy }, select: { name: true, nameLocal: true } }) : null;
  // 付款方式 (2026-12-12): terms longer than the customer's, or a customer far behind on paying, wait for the MD to let them go
  const termsOff = order.lines.length && !order.termsReleasedAt && !["CLOSED", "CANCELLED"].includes(order.status) ? await holdWords(await termsGuardFor(order.id)) : [];
  const canSetSales = (hasRole(me, "MD", "SALES") || isApprover(me));
  const floor = await marginFloor(order.mode);
  const marginLow = order.marginPct != null && Number(order.marginPct) < floor;
  // 转合作维修 (2026-11-09): a REPAIR order is closed and reopened as 合作维修 — the mode itself never changes.
  // 谁来修 (朱总 2026-12-16): 维修 ↔ 合作维修 changes on this order until it is invoiced — replaces 转合作维修 (a new order)
  const [modeSt, floors] = isRepairPair(order.mode) ? await Promise.all([modeChangeState(order.no, me), modeRules()]) : [null, {} as Record<string, number>];
  const canBuy = !order.lockedAt && ["DIAGNOSING", "QUOTE_PENDING", "IN_PROGRESS"].includes(order.status);

  // One line per document: who, when, what it says, which reports it renders to.
  const summaryOf = (docNo: string, type: string): React.ReactNode => {
    if (type === "IN") { const i = order.inspections.find((x) => x.no === docNo); return [i?.findings, i?.probableCause].filter(Boolean).join(" → "); }
    if (type === "QT" && dec) return <Tag>{u("quoteDeclinedKept")}</Tag>;
    if (type === "QT" && !seePrice) return order.quoteConfirmedAt ? u(order.simpleFlow ? "poAgreed" : "poConfirmed") : order.lines.length ? "" : u("draft");
    if ((type === "TI" || type === "IV" || type === "RC" || type === "CN") && !seeInv) return "";
    if (type === "QT") return order.total != null ? `${order.currency} ${Number(order.total).toFixed(2)} ${u("inclVat")}${order.quoteConfirmedAt ? ` · ${u(order.simpleFlow ? "poAgreed" : "poConfirmed")}` : ""}` : u("draft");
    if (type === "RP") { const j = jobs.find((x) => x.no === docNo); return j?.rootCause ?? j?.workPerformed ?? ""; }
    if (type === "PM") { const j = jobs.find((x) => x.no === docNo); return j?.hazards ? <FaultText>{j.hazards}</FaultText> : j?.handled ?? ""; }
    if (type === "ER") { const e = order.events.find((x) => x.sourceDocNo === docNo); return (e?.payload as { accessories?: string } | null)?.accessories ?? e?.summary ?? ""; }
    if (type === "DN") { const d = order.deliveries.find((x) => x.no === docNo); return d ? (d.status === "SIGNED" ? `${u("signedBy")} ${maskName(d.signedBy)}` : u("awaitingSignature")) : ""; }
    if (type === "TI") { const x = order.taxInvoices.find((y) => y.no === docNo); return x ? `${x.currency} ${Number(x.total).toFixed(2)}` : ""; }
    if (type === "IV") { const x = order.invoices.find((y) => y.no === docNo); return x ? `${x.currency} ${Number(x.amountDue).toFixed(2)}${x.paidAt ? ` · ${t("paid")}` : ""}` : ""; }
    if (type === "PR") { const x = order.inquiries.find((y) => y.no === docNo); return x ? <Link href={`/purchasing/inquiries/${x.no}`} className="text-blue hover:underline">{tInq(x.status)} · {(x.lines as unknown[]).length} {u("lines")}</Link> : ""; }
    if (type === "PO") { const x = order.purchaseOrders.find((y) => y.no === docNo); return x ? (seeCost ? <Link href={`/purchasing/orders/${x.no}`} className="text-blue hover:underline">{tPo(x.status)} · {x.currency} {Number(x.total).toFixed(2)}</Link> : tPo(x.status)) : ""; }
    if (type === "OB" || type === "IB") { const m = order.stockMovements.find((x) => x.no === docNo); if (m && m.kind !== "PART") return <Link href={`/service-orders/${order.no}/partner`} className="text-blue hover:underline">{u(m.kind === "SUBCONTRACT_OUT" ? "custodyOut" : "custodyBack")}</Link>; }
    if (type === "RC") { const e = order.events.find((x) => x.sourceDocNo === docNo); return e?.summary ?? ""; }
    return "";
  };
  const reportLink = (docNo: string, r: { template?: string; key: string }) => <a key={r.key} className="text-blue hover:underline" href={`/api/documents/${docNo}/render?format=pdf${r.template ? `&template=${r.template}` : ""}`}>{u(r.key)}</a>;
  const docs = order.documents.filter((d) => !d.voidedAt);
  const seeFin = can.invoiceStatus(me), FIN_EVENTS = ["INVOICED", "PAID"]; // N-32
  const allReports = docs.filter((d) => docTypeAllowed(me, d.type)).flatMap((d) => reportsFor(d, shape.hasAcceptance, shape.hasQuote, order.mode).map((r) => ({ no: d.no, ...r })));

  // Timeline: the order's events, one line per document/step even when several assets carry the same event.
  const seen = new Set<string>();
  const timeline = order.events.filter((e) => { const k = `${e.type}|${e.sourceDocNo}|${localIso(e.occurredAt)!.slice(0, 16)}`; if (seen.has(k)) return false; seen.add(k); return true; });
  // 流程简化 第 1 步 (朱总 2026-12-19): the customer's numbers and inquiry papers of the receiving notes behind this order
  const refs = await orderCustomerRefs(order.id);
  const erPapers = inquiryPapers(await prisma.assetEvent.findMany({ where: { serviceOrderId: order.id, type: "RECEIVED_WORKSHOP" }, select: { sourceDocNo: true, attachments: true } }));
  const own = (order.attachments as { name: string; url: string; kind: string }[] | null) ?? [];
  const atts = [...own, ...erPapers.filter((p) => !own.some((a) => a.url === p.url))];
  const terms = order.tradeTerms as TradeTerms | null; // 国际贸易 only
  const exportLeft = terms ? exportCloseBlockers({ incoterm: terms.incoterm, shipped: order.deliveries.some((d) => d.status === "SIGNED" && d.shipping), unpaid: order.invoices.filter((i) => !i.paidAt && !i.cancelledAt).length, attachments: atts }) : [];

  // 下一步只说一次 (朱总 2026-12-28: "上面的订单流程显示下一步是 OBTH，右边又是合作维修。这不一致 … 只要上面有这个提示和链接就可以，
  // 不要再搞一个右边的按钮"): when the chain names the next step and leads to it, the page offers no second "next" — the
  // header button and the card on the right are for what the chain has no box for (an action with a form of its own).
  const chainLeads = !!(await orderChainSlots(order.no))?.slots.some((x) => x.next && x.href);
  // 单据链: one component for every page that stands on an order (components/OrderChain.tsx, 朱总 2026-11-29)
  return (
    <div className="space-y-4 xl:space-y-2 min-[1700px]:max-w-[1560px]">
      <PageHeader back={{ href: "/service-orders", label: u("backToOrders") }} title={<span className="font-mono">{order.no}</span>}
        badge={<><Tag>{u(`mode_${order.mode}`)}</Tag><OrderStatusBadge status={order.status} />{billedBeforeAcceptance && <Tag hot>{u("billedNotAccepted")}</Tag>}{declineOpen?.includes("RETURN_DNTH") && <Tag hot>{u("returnPending")}</Tag>}{order.transferredFrom && <Link href={`/service-orders/${order.transferredFrom.no}`} className="text-xs text-blue hover:underline">{u("transferredFrom", { no: order.transferredFrom.no })}</Link>}</>}
        actions={<>
          {modeSt && <RepairModeBox st={modeSt} floors={floors} variant="menu" />}
          {allReports.length > 0 && <details className="relative"><summary className={`${btnGhost} cursor-pointer list-none`}>{u((await pdfAvailable()) ? "exportPdf" : "exportWord")} ▾</summary><div className="absolute right-0 z-10 mt-1 flex w-64 flex-col gap-1 rounded-lg border bg-white p-2 text-sm shadow">{allReports.map((r) => <a key={`${r.no}${r.key}`} className="rounded px-2 py-1 hover:bg-tint" href={`/api/documents/${r.no}/render?format=pdf${r.template ? `&template=${r.template}` : ""}`}>{u(r.key)} <span className="font-mono text-xs text-navy/60">{r.no}</span></a>)}</div></details>}
          {/* 签章版 PDF (朱总 2026-12-12): the order's papers with signatures, stamp and verification code */}
          {allReports.length > 0 && (await pdfAvailable()) && <SealMenu reports={allReports} button={btnGhost} />}
          {/* a quote under the margin floor goes nowhere until the MD has decided: say so here, not after the next form is filled */}
          {noCost ? <Link href={`/service-orders/${no}/quote`} className="rounded-lg border border-[#C0392B] bg-[#FDECEC] px-3 py-2 text-sm font-semibold text-[#C0392B]" role="status">{u("quoteNoCostShort", { list: gapLines.join("、") })} →</Link> : waitsMargin ? (hasRole(me, "MD") ? <a href="#margin" className={btnBlue}>{u("nextStep")}: {u("marginDecision")}</a> : <span className="rounded-lg border border-[#C0392B] bg-[#FDECEC] px-3 py-2 text-sm font-semibold text-[#C0392B]" role="status">{u(seeCost ? "marginWaitingMd" : "priceWaitingMd")}</span>)
            : handedToFinance ? <form action={nudge} className="flex items-center gap-2"><span className="rounded-lg border border-navy/25 bg-white px-3 py-2 text-sm text-navy">✓ {u("handedToFinance")}{order.acceptance?.acceptedAt ? ` · ${localIso(order.acceptance.acceptedAt)?.slice(5, 16).replace("T", " ")}` : ""}{order.invoiceNudgedAt ? ` · ${u("nudgedAt", { time: localIso(order.invoiceNudgedAt)?.slice(5, 16).replace("T", " ") ?? "" })}` : ""}</span><button className={btnGhost}>{u("nudgeFinance")}</button></form>
            : primary && primary !== "assign" && primary !== "contractDirect" && !chainLeads && <Link href={hrefOf(primary)} className={btnBlue}>{u("nextStep")}: {stepLabel(primary)}</Link>}
        </>} />
      {/* 按客户定流程 (2026-12-30): a customer with its own flow sees its own road here; everyone else the status bar */}
      {ownFlow && ownFlow.from !== "standard" && !dec ? <FlowStrip flow={ownFlow} /> : <OrderProgress status={order.status as OrderStatus} declined={!!dec} mode={order.mode} />}
      <OrderChain no={order.no} />
      {(order.voidedAt || order.voidAsk != null) && <OrderVoid order={order} />}
      <Flash ok={ok === "quoteNeedsMd" || ok === "quoteNoCost" ? undefined : ok} error={error} />
      {modeSt && <RepairModeBox st={modeSt} floors={floors} variant="banner" />}
      {ok === "quoteNeedsMd" && <div role="alertdialog" aria-modal="true" className="fixed inset-0 z-40 flex items-center justify-center bg-navy/40 p-4">
        <div className="w-full max-w-md rounded-xl bg-white p-5 text-sm shadow-xl">
          <h2 className="text-base font-bold text-[#C0392B]">{u("needsMdTitle")}</h2>
          <p className="mt-2">{u("needsMdSay")}</p>
          <div className="mt-4 text-right"><Link href={`/service-orders/${no}`} className={btnBlue}>{u("gotIt")}</Link></div>
        </div></div>}
      {seePrice && order.fxRateToCny != null && <FxDoc kind="order" no={order.no} back={`/service-orders/${order.no}`} canEdit={can.finance(me) && order.status !== "INVOICED" && order.status !== "CLOSED"} pending={order.fxPending as never} isMd={hasRole(me, "MD")} currency={order.currency} current={Number(order.fxRateToCny)} note={await docRateNote(order.no, order)} />}
      {gaps.length > 0 && <Alert>{u("buyNeedsSku")}：{gaps.map((g) => `${g.lineNo ? `#${g.lineNo} ` : ""}${g.description}`).join("；")}。 <Link href={`/service-orders/${no}/quote`} className="font-semibold underline">{u("buyNeedsSkuGo")} →</Link></Alert>}
      {shape.advanceOpen && adv && <Alert>{u("advanceWaits", { amount: `${adv.currency} ${adv.open.toLocaleString("en-US", { minimumFractionDigits: 2 })}`, no: adv.pfNo ?? "PFTH" })} <Link href={`/service-orders/${no}/payment`} className="font-semibold underline">{u("step_advance")} →</Link></Alert>}
      {order.status === "ACCEPTANCE_PENDING" && order.mode !== "DOMESTIC_TRADE" && order.mode !== "INTERNATIONAL_TRADE" && !(order.acceptSheet as { files?: unknown[] } | null)?.files?.length && <Alert>{u(order.simpleFlow ? "waitsHandover" : "waitsAcceptSheet")} <Link href={`/service-orders/${no}/accept`} className="font-semibold underline">{u(order.simpleFlow ? "step_handover" : "acceptSheetUpload")}</Link></Alert>}
      {isTradeMode(order.mode) && !["CANCELLED"].includes(order.status) && (order.replacesEquipment != null || !order.lockedAt) && <ReplacedEquipment order={order} />}
      {order.poStaleAt && !dec && <Alert>{u("poStale")} {can.confirmPo(me) && <Link href={`/service-orders/${no}/confirm`} className="font-semibold underline">{u("poStaleGo")}</Link>}</Alert>}
      {dec && <Alert>{u("declinedBanner", { date: localIso(dec.toldAt)!.slice(0, 10), reason: u(`declineReason_${dec.reason}`) })}{dec.note ? ` ${dec.note}` : ""} · {!seePrice ? "" : feeTotal(decFees) === 0 ? u("feeWaivedLine", { reason: dec.waivedReason ? `：${dec.waivedReason}` : "" }) : u("feeLine", { amount: `${order.currency} ${feeTotal(decFees).toFixed(2)}` })}</Alert>}

      <div className="grid grid-cols-1 gap-4 lg:grid-cols-3">
        <div className="min-w-0 space-y-4 lg:col-span-2">
          {order.mode === "AUTOMATION_PROJECT" ? <Card title={(order.project as ProjectInfo | null)?.name ?? u("projectCard")}>
            <Grid>
              <Field label={t("customer")}><Value>{order.customer.name}{order.plant ? ` · ${order.plant.code} ${order.plant.name}` : ""}</Value></Field>
              <Field label={u("customerInquiryRef")}><Value className="font-mono">{order.customerRef ?? "—"}</Value></Field>
              <Field label={u("projectDue")}><Value>{(order.project as ProjectInfo | null)?.dueDate ?? "—"}</Value></Field>
            </Grid>
            <Field label={u("projectScope")}><Value className="whitespace-pre-line">{(order.project as ProjectInfo | null)?.scope ?? "—"}</Value></Field>
            <div className="flex flex-wrap gap-1.5 text-xs">{order.milestones.map((m) => <span key={m.id} className={`rounded-full border px-2 py-0.5 ${m.doneAt ? "border-navy bg-navy text-white" : nextMilestone(msShape)?.seq === m.seq ? "border-blue text-blue" : "border-navy/25 text-navy/60"}`}>{m.seq}. {u(`phase_${m.phase}`)}{m.payPct ? ` ${Math.round(Number(m.payPct) * 100)}%` : ""}</span>)}</div>
            {atts.length > 0 && <div className="mt-2 flex flex-wrap gap-2 text-xs">{atts.map((a) => <a key={a.url} href={a.url} target="_blank" className="rounded-full border border-navy/35 bg-white px-2.5 py-0.5 font-semibold"><Icon name="doc" /> {a.name}</a>)}</div>}
          </Card> : isItemMode(order.mode) ? <Card title={u("customerAndInquiry")}>
            <Grid>
              <Field label={t("customer")}><Value>{order.customer.name}</Value></Field>
              <Field label={u("customerInquiryRef")}><Value className="font-mono">{order.customerRef ?? "—"}</Value></Field>
              {terms && <><Field label={u("incoterms")}><Value>{incotermLine(terms)}</Value></Field>
                <Field label={u("destination")}><Value>{[terms.destPort, terms.destCountry].filter(Boolean).join(", ")} · {u(`shipMode_${terms.shipMode}`)}</Value></Field>
                <Field label={u("paymentTerms")}><Value>{terms.paymentTerms}{terms.paymentDays ? ` · ${u("paymentDaysShort", { n: terms.paymentDays })}` : ""}</Value></Field>
                <Field label={t("currency")}><Value className="font-mono">{order.currency}</Value></Field></>}
            </Grid>
            <p className="mb-1 mt-2 text-xs text-navy/70">{u("inquiryLinesNote", { n: ((order.requestLines as unknown[] | null) ?? []).length })}{order.lines.length > 0 ? ` ${u("inquiryLinesVsQuote", { q: order.lines.length })}` : ""}</p>
            <Table head={["#", u("partSku"), t("description"), t("qty"), u("unitShort"), u("neededBy")]}>
              {((order.requestLines as { sku?: string; description: string; qty: number; unit: string; neededBy?: string }[] | null) ?? []).map((l, i) => <tr key={i}><td>{i + 1}</td><td className="font-mono">{l.sku ?? "—"}</td><td>{l.description}</td><td className="text-right">{l.qty}</td><td>{l.unit}</td><td>{l.neededBy ?? ""}</td></tr>)}
            </Table>
            {atts.length > 0 && <div className="flex flex-wrap gap-2 text-xs">{atts.map((a) => <a key={a.url} href={a.url} target="_blank" className="rounded-full border border-navy/35 bg-white px-2.5 py-0.5 font-semibold"><Icon name="doc" /> {a.name}</a>)}</div>}
          </Card> : <Card title={u("assetAndReport")}>
            <Grid>
              <Field label={t("asset")}><div className="space-y-2 rounded-md border bg-white px-2.5 py-2 text-sm">{order.assets.map((l) => <div key={l.assetId} className="flex flex-wrap items-start justify-between gap-2"><AssetTriple asset={l.asset} />
                  {mayAddMachines && order.assets.length > 1 ? <details data-remove-machine={l.asset.code} className="text-xs"><summary className="cursor-pointer select-none text-navy/60 hover:text-navy">{u("removeMachine")}</summary>
                    <form action={removeMachine} data-nodraft className="mt-1 flex flex-wrap items-center gap-2 rounded-md border border-hair bg-[#F7FAFE] p-2"><input type="hidden" name="assetCode" value={l.asset.code} /><input name="reason" required minLength={2} placeholder={u("removeMachineWhy")} className="min-h-9 min-w-0 flex-1 rounded-md border px-2 text-sm" /><label className="inline-flex items-center gap-1.5 whitespace-nowrap"><input type="checkbox" name="offReceipt" value="1" />{u("removeMachineOffErth")}</label><button className={btnGhost}>{u("removeMachineGo")}</button><span className="basis-full text-navy/60">{u("removeMachineHint")}</span></form></details> : null}</div>)}
                {/* 朱总 2026-12-22: 发票提交以前，可以在这张 QTTH 下新增设备 — machines that arrived later no longer open an order of their own */}
                {mayAddMachines ? <form action={addMachines} data-nodraft data-add-machines className="flex flex-wrap items-center gap-2 border-t border-hair pt-2"><input name="codes" required list="loose-machines" placeholder={u("addMachinesPh")} className="min-h-10 min-w-0 flex-1 rounded-md border px-2.5 font-mono text-sm" /><datalist id="loose-machines">{looseMachines.map((a) => <option key={a.code} value={a.code}>{`${a.model?.code ?? a.type} · S/N ${a.serialNumber ?? "—"}`}</option>)}</datalist><button className={btnGhost}>＋ {u("addMachines")}</button><span className="basis-full text-xs text-navy/60">{u("addMachinesHint")}</span></form> : null}
              </div></Field>
              <Field label={u("customerPlantLocation")}><Value>{order.customer.name}{order.plant ? ` · ${order.plant.code}` : ""}{order.assets[0]?.asset.location ? ` · ${order.assets[0].asset.location}` : ""}</Value></Field>
              <Field label={t("customerRef")}><Value className="font-mono">{order.customerRef ?? "—"}</Value></Field>
              {/* 总部 ERP 项目号 (2026-12-23): ours — on this page and in the API, never on a customer's paper */}
              {hasRole(me, "MD", "SALES", "ENGINEER", "PURCHASING", "FINANCE") ? <Field label={u("erpProjectNo")}>{hasRole(me, "MD", "SALES", "ENGINEER", "PURCHASING") && !["CLOSED", "CANCELLED"].includes(order.status) ? <form action={setErp} data-nodraft data-erp-project className="flex gap-2"><input name="erpProjectNo" defaultValue={order.erpProjectNo ?? ""} maxLength={60} placeholder="DCTG…" className="min-h-10 min-w-0 flex-1 rounded-md border px-2.5 font-mono text-sm" /><button className={btnGhost}>{u("fixReportSave")}</button></form> : <Value className="font-mono">{order.erpProjectNo ?? "—"}</Value>}</Field> : null}
              {/* 客户的四段单号 (2026-12-30): the order's own numbers stand first; without them, what the receipts carry */}
              {(order.customerPrNo || refs.requestNos.length > 0) && <Field label={u("erRequestNo")}><Value className="font-mono">{order.customerPrNo ?? refs.requestNos.join("、")}</Value></Field>}
              {(order.customerRfqNo || refs.inquiryNos.length > 0) && <Field label={u("erInquiryNo")}><Value className="font-mono">{order.customerRfqNo ?? refs.inquiryNos.join("、")}</Value></Field>}
              {order.customerSrmNo && <Field label={u("custSrmNo")}><Value className="font-mono">{order.customerSrmNo}</Value></Field>}
              {hasRole(me, "MD", "SALES") && !["CLOSED", "CANCELLED"].includes(order.status) && <div className="sm:col-span-2"><More label={u("custNosEdit")}>
                <form action={setNos} data-nodraft data-customer-numbers>
                  <div className="grid grid-cols-2 gap-2 md:grid-cols-4">
                    <Field label={u("erRequestNo")}><input name="prNo" defaultValue={order.customerPrNo ?? ""} maxLength={80} className="min-h-10 w-full rounded-md border px-2.5 font-mono text-sm" /></Field>
                    <Field label={u("erInquiryNo")}><input name="rfqNo" defaultValue={order.customerRfqNo ?? ""} maxLength={80} className="min-h-10 w-full rounded-md border px-2.5 font-mono text-sm" /></Field>
                    <Field label={u("custSrmNo")}><input name="srmNo" defaultValue={order.customerSrmNo ?? ""} maxLength={80} className="min-h-10 w-full rounded-md border px-2.5 font-mono text-sm" /></Field>
                    <Field label={t("customerRef")}><input name="poNo" defaultValue={order.customerRef ?? ""} maxLength={80} className="min-h-10 w-full rounded-md border px-2.5 font-mono text-sm" /></Field>
                  </div>
                  <button className="mt-2 min-h-10 rounded-lg border px-3 text-sm font-semibold">{t("save")}</button>
                </form>
              </More></div>}
              {Object.keys(refs.partNo).length > 0 && <Field label={u("erPartNoPlain")}><Value>{order.assets.filter((l) => refs.partNo[l.asset.code]).map((l) => <span key={l.assetId} className="block"><span className="font-mono text-navy/70">{l.asset.code}</span> <b className="font-mono">{refs.partNo[l.asset.code]}</b></span>)}</Value></Field>}
            </Grid>
            <Field label={t("symptom")}><Value><FaultText>{order.reportedSymptom ?? "—"}{order.reportedAlarm ? ` · ${order.reportedAlarm}` : ""}</FaultText>{order.productionImpact ? <span className="ml-2 text-navy/80">· {["STOPPED", "DEGRADED", "NONE"].includes(order.productionImpact) ? u(`impact${order.productionImpact[0]}${order.productionImpact.slice(1).toLowerCase()}`) : order.productionImpact}</span> : null}</Value></Field>
            {mayFixReport ? <details data-fix-report className="text-xs"><summary className="cursor-pointer select-none text-navy/60 hover:text-navy">{u("fixReport")}</summary>
              <form action={fixReport} data-nodraft className="mt-1 grid gap-2 rounded-md border border-hair bg-[#F7FAFE] p-2 sm:grid-cols-[1fr_12rem_10rem_auto]"><textarea name="reportedSymptom" required rows={2} defaultValue={order.reportedSymptom ?? ""} placeholder={t("symptom")} className="min-w-0 rounded-md border px-2 py-1.5 text-sm" /><input name="reportedAlarm" defaultValue={order.reportedAlarm ?? ""} placeholder={u("fixReportAlarm")} className="min-h-9 rounded-md border px-2 font-mono text-sm" /><select name="productionImpact" defaultValue={order.productionImpact ?? ""} className="min-h-9 rounded-md border px-2 text-sm"><option value="">—</option><option value="STOPPED">{u("impactStopped")}</option><option value="DEGRADED">{u("impactDegraded")}</option><option value="NONE">{u("impactNone")}</option></select><button className={btnGhost}>{u("fixReportSave")}</button></form></details> : null}
            {atts.length > 0 && <div className="flex flex-wrap gap-2 text-xs">{atts.map((a) => <a key={a.url} href={a.url} target="_blank" className="rounded-full border border-navy/35 bg-white px-2.5 py-0.5 font-semibold"><Icon name="doc" /> {["INQUIRY", "PO", "MESSAGE", "PAYMENT", "CUSTOMER_DN"].includes(a.kind) ? `${u(`kind_${a.kind}`)} · ` : ""}{a.name}</a>)}</div>}
          </Card>}

          {terms && <div id="export-docs"><Card title={u("exportDocs")}>
            <p className="mb-2 text-xs text-navy/70">{u("exportDocsHint")}</p>
            <div className="space-y-2">
              {requiredExportDocs(terms.incoterm).map((k) => {
                const files = atts.filter((a) => a.kind === k);
                return (
                  <div key={k} className="flex flex-wrap items-center gap-2 rounded-md border bg-white px-2.5 py-2 text-sm">
                    <span className="w-44 font-semibold">{u(`kind_${k}`)}</span>
                    <span className="flex flex-1 flex-wrap gap-2 text-xs">{files.length ? files.map((a) => <a key={a.url} href={a.url} target="_blank" className="rounded-full border border-navy/35 px-2.5 py-0.5 font-semibold"><Icon name="doc" /> {a.name}</a>) : <Tag hot>{u("exportDocMissing")}</Tag>}</span>
                    {order.status !== "CLOSED" && order.status !== "CANCELLED" && <form action={exportDocAction.bind(null, no, k)} className="flex items-center gap-1"><input name="files" type="file" multiple required accept="image/*,application/pdf" className="w-52 text-xs" /><button className={btnGhost}>{u("upload")}</button></form>}
                  </div>
                );
              })}
            </div>
            {exportLeft.length > 0 && order.status !== "CLOSED" && <p className="mt-2 text-xs text-alert-ink">{u("exportCloseNeeds")} {exportLeft.map((k) => u(`exportLeft_${k}`)).join(" / ")}</p>}
          </Card></div>}
          <Card title={u("documentsDone")}>
            <Table head={[u("document"), t("type"), u("time"), u("executor"), u("summary"), u("reports")]}>
              {docs.map((d) => (
                !docTypeAllowed(me, d.type) ? <tr key={d.id} className="text-navy/60"><td colSpan={6}>{u("finHandled")}</td></tr> :
                <tr key={d.id}>
                  <td className="font-mono"><Link href={`/doc/${d.no}`} className="text-blue hover:underline">{d.no}</Link></td>
                  <td>{u(`docType_${d.type}`)}</td>
                  <td className="whitespace-nowrap">{stamp(d.issuedAt)}</td>
                  <td>{d.createdBy.name}</td>
                  <td>{summaryOf(d.no, d.type)}</td>
                  <td className="space-x-2">{reportsFor(d, shape.hasAcceptance, shape.hasQuote, order.mode).map((r) => reportLink(d.no, r))}</td>
                </tr>
              ))}
            </Table>
          </Card>

          {order.lines.length > 0 && <Card title={u("quote")}>
            <Table head={["#", t("asset"), u("descEnTh"), t("qty"), ...(seePrice ? [t("price"), t("amount")] : [])]}>
              {order.lines.map((l) => <tr key={l.id}><td>{l.lineNo}</td><td className="font-mono">{l.assetCode ?? ""}</td><td>{l.description}{l.descriptionLocal ? <span className="block text-xs text-navy/70">{l.descriptionLocal}</span> : null}</td><td>{Number(l.qty)} {l.unit}</td>{seePrice && <><td className="text-right">{Number(l.unitPrice).toFixed(2)}</td><td className="text-right">{Number(l.amount).toFixed(2)}</td></>}</tr>)}
            </Table>
            {seePrice && <p className="text-right text-[13px]">{t("subtotal")} {Number(order.subtotal).toFixed(2)} · {t("vat")} {Number(order.vatAmount).toFixed(2)} · <b>{t("total")} {order.currency} {Number(order.total).toFixed(2)}</b>{order.totalCny != null ? ` · CNY ${Number(order.totalCny).toFixed(2)} @${Number(order.fxRateToCny).toFixed(4)}（${fxMark(u, order.fxSource, order.fxRateDate, order.fxBy)}）` : ""}</p>}
            {seeCost && order.marginPct != null && <p className={`text-right text-[13px] ${marginLow ? "font-semibold text-alert-ink" : "text-navy/70"}`}>{u("marginLine", { cost: Number(order.costTotal ?? 0).toFixed(2), pct: (Number(order.marginPct) * 100).toFixed(1) })} · {u("marginFloor", { pct: Math.round(floor * 100) })} · {u(`margin_${order.marginApproval}`)}{order.lockedAt ? ` · ${u("lockedAt", { date: localIso(order.lockedAt)!.slice(0, 10) })}` : ""}</p>}
            {noCost && <p role="alert" className="mt-2 rounded-lg border border-[#C0392B] bg-[#FDECEC] p-2 text-right text-sm font-semibold text-[#C0392B]">{seeCost ? u("marginNoCost", { list: gapLines.join("、") }) : u("quoteNoCostSales", { list: gapLines.join("、") })} <Link href={`/service-orders/${no}/quote`} className="underline">{u("quoteNoCostGo")}</Link></p>}
            {order.marginApproval === "PENDING" && hasRole(me, "MD") && (
              <form id="margin" action={decideMargin} className="mt-2 flex scroll-mt-24 flex-wrap items-center gap-2 rounded-lg border border-alert bg-alert/10 p-2">
                <span className="text-sm font-semibold text-alert-ink">{u("marginDecision")}</span>
                <input name="note" placeholder={u("marginNotePh")} className={`${inputCls} max-w-xs`} />
                <button name="decision" value="APPROVED" className={btnBlue}>{u("marginApprove")}</button>
                <button name="decision" value="REJECTED" className={btnGhost}>{u("marginReject")}</button>
              </form>)}
            {/* 选错了模式，MD 批毛利时就地改 (朱总 2026-12-16) */}
            {modeSt && hasRole(me, "MD") && order.marginApproval === "PENDING" && <div className="mt-2"><RepairModeBox st={modeSt} floors={floors} variant="line" /></div>}
            {!seeCost && order.marginApproval === "PENDING" && <p className="mt-2 rounded-lg border border-[#C0392B] bg-[#FDECEC] p-2 text-sm font-semibold text-[#C0392B]">{u("priceWaitingMd")}</p>}
            {seeCost && order.marginApproval === "PENDING" && !hasRole(me, "MD") && <p className="mt-2 rounded-lg border border-alert bg-alert/10 p-2 text-sm text-alert-ink">{u("marginWaitingMd")}</p>}
            {termsOff.length > 0 && (hasRole(me, "MD")
              ? <form id="terms" action={letTermsGo} className="mt-2 flex scroll-mt-24 flex-wrap items-center gap-2 rounded-lg border border-alert bg-alert/10 p-2">
                  <span className="text-sm font-semibold text-alert-ink">{u("termsDecision", { why: termsOff.join("；") })}</span>
                  <input name="note" placeholder={u("marginNotePh")} className={`${inputCls} max-w-xs`} />
                  <button className={btnBlue}>{u("termsRelease")}</button>
                </form>
              : seePrice && <p id="terms" className="mt-2 rounded-lg border border-alert bg-alert/10 p-2 text-sm text-alert-ink">{u("termsWaitingMd", { why: termsOff.join("；") })}</p>)}
            {(order.marginApproval === "APPROVED" || order.marginApproval === "REJECTED" || decided?.termsReleasedAt) && (
              <div data-decided className="mt-2 flex flex-wrap gap-x-4 gap-y-1 text-[12.5px]">
                {order.marginApproval !== "NOT_NEEDED" && order.marginApproval !== "PENDING" && order.marginApproval !== "NO_COST" && <span className={order.marginApproval === "APPROVED" ? "text-[#1E7A44]" : "text-alert-ink"}>{order.marginApproval === "APPROVED" ? "✓" : "✕"} {u(order.marginApproval === "APPROVED" ? "stampMarginOk" : "stampMarginNo", { by: decided?.marginApprovedBy ? decided.marginApprovedBy.nameLocal || decided.marginApprovedBy.name : "", at: decided?.marginApprovedAt ? (localIso(decided.marginApprovedAt) ?? "").slice(0, 16).replace("T", " ") : "" })}</span>}
                {decided?.termsReleasedAt && <span className="text-[#1E7A44]">✓ {u("stampTerms", { by: termsBy ? termsBy.nameLocal || termsBy.name : decided.termsReleasedBy ?? "", at: (localIso(decided.termsReleasedAt) ?? "").slice(0, 16).replace("T", " ") })}{decided.termsNote ? ` · ${decided.termsNote}` : ""}</span>}
              </div>)}
          </Card>}
        </div>

        <div className="space-y-4">
          <Card title={u("salesOwner")}>
            {canSetSales ? <form action={setSales} className="flex gap-2">
              <select name="sales" defaultValue={owner?.code ?? ""} aria-label={u("salesOwner")} className={`${inputCls} min-w-0 flex-1`}><option value="">{u("salesOwnerNone", { name: (opener?.name ?? "") })}</option>{salesPeople.map((e) => <option key={e.id} value={e.code}>{e.code} {e.name}</option>)}</select>
              <button className={btnGhost}>{t("save")}</button>
            </form> : <p className="text-sm">{owner ? `${owner.code} ${owner.name}` : u("salesOwnerNone", { name: (opener?.name ?? "") })}</p>}
            <p className="mt-1 text-xs text-navy/60">{u("salesOwnerHint")}</p>
          </Card>
          {primary && !waitsMargin && !noCost && (!chainLeads || primary === "assign" || primary === "contractDirect") && <Card title={chainLeads ? stepLabel(primary) : `${u("nextStep")}: ${stepLabel(primary)}`} accent={!chainLeads}>
            {primary === "assign" ? (
              <form action={assign} id="assign" className="space-y-2">
                <select name="assignee" className={inputCls}>{engineers.map((e) => <option key={e.id} value={e.code}>{e.code} {e.name}</option>)}</select>
                <input name="note" placeholder={u("plannedVisitNote")} className={inputCls} />
                <button className={btnPrimary}>{stepLabel("assign")}</button>
              </form>
            ) : primary === "contractDirect" ? (
              <form action={contractDirect}><button className={btnBlue}>{stepLabel("contractDirect")} →</button></form>
            ) : <Link href={hrefOf(primary)} className={btnBlue}>{stepLabel(primary)} →</Link>}
          </Card>}
          {order.mode === "PARTNER_REPAIR" && order.partnerReason && <Card title={u("partnerRepair")}><p className="text-sm">{order.partnerReason}</p></Card>}
          {dec && decShape && <Card title={order.status === "CLOSED" ? u("declineDone") : u("declineBeforeClose")} accent={order.status !== "CLOSED"}>
            <ol className="space-y-2 text-sm">
              {decShape.returnNeeded && <li className="flex items-start gap-2"><span className={decShape.returnSigned ? "text-navy" : "text-alert-ink"}>{decShape.returnSigned ? "✓" : "○"}</span><span><b>{u("declineItemReturn")}</b><span className="block text-xs text-navy/70">{decShape.returnSigned ? u("declineItemReturnDone") : decShape.returnIssued ? u("awaitingSignature") : u("declineItemReturnHint")}</span></span></li>}
              {decShape.feeDue ? <li className="flex items-start gap-2"><span className={decShape.invoiced ? "text-navy" : "text-alert-ink"}>{decShape.invoiced ? "✓" : "○"}</span><span><b>{u("declineItemFee")}</b><span className="block text-xs text-navy/70">{decShape.invoiced ? (shape.invoicesUnpaid > 0 ? u("declineItemFeeUnpaid") : u("declineItemFeePaid")) : u("declineItemFeeHint")}</span></span></li>
                : <li className="flex items-start gap-2"><span className="text-navy">✓</span><span><b>{u("feeWaive")}</b><span className="block text-xs text-navy/70">{dec.waivedReason}</span></span></li>}
            </ol>
            {order.status !== "CLOSED" && <div className="mt-3 flex flex-wrap gap-2">
              {mayClose && <form action={closeDeclinedAction.bind(null, order.no)}><button disabled={(declineOpen ?? []).length > 0} className={`${btnPrimary} disabled:cursor-not-allowed disabled:opacity-40`}>{u("actionCloseOrder")}</button></form>}
              {!undoDeclineBlocker(decShape) && <form action={undoDeclineAction.bind(null, order.no)}><button className={btnGhost}>{u("undoDecline")}</button></form>}
            </div>}
            {seeInv && order.status === "INVOICED" && outstanding >= 0.005 && <p className="mt-2 text-xs text-alert-ink">{u("closeWithOutstanding", { amount: `${order.currency} ${outstanding.toFixed(2)}` })}</p>}
            <p className="mt-2 text-xs text-navy/60">{u("declineBy", { name: dec.actor.name })}{dec.contact ? ` · ${maskName(dec.contact.name)}` : ""}</p>
          </Card>}
          {order.transferredTo && <Alert>{u("transferredTo", { no: order.transferredTo.no })} <Link href={`/service-orders/${order.transferredTo.no}`} className="font-mono text-blue underline">{order.transferredTo.no}</Link></Alert>}
          {(also.length > 0 || canBuy) && <Card title={u("alsoPossible")}>
            <div className="flex flex-col gap-2">{also.map((s) => <Link key={s} href={hrefOf(s)} className={btnGhost}>{stepLabel(s)}</Link>)}{canBuy && pathAllows(me, "/purchasing/inquiries/new") && <Link href={`/purchasing/inquiries/new?order=${order.no}`} className={btnGhost}>{u("newInquiry")} (PRTH)</Link>}</div>
          </Card>}
          {transitions.length > 0 && <Card title={t("status")}>
            {mayClose && settledAwaitingClose && <Alert>{u("settledAwaitingClose")}</Alert>}
            {seeInv && order.status === "INVOICED" && outstanding >= 0.005 && <p className="text-xs text-alert-ink">{u("closeWithOutstanding", { amount: `${order.currency} ${outstanding.toFixed(2)}` })}</p>}
            <form action={move} className="flex flex-wrap gap-2">{transitions.map((s) => <button key={s} name="to" value={s} className={`min-h-10 rounded-lg border px-3 text-sm font-semibold ${s === "CANCELLED" ? "border-alert text-alert-ink" : settledAwaitingClose ? "border-navy bg-navy text-white" : "border-navy/45"}`}>{u(s === "CANCELLED" ? "actionCancelOrder" : order.status === "INVOICED" ? "actionProjectComplete" : "actionCloseOrder")}</button>)}</form>
          </Card>}
          <Card title={u("timeline")}>
            <div className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-1.5 text-xs text-navy/85">
              {timeline.map((e) => <div key={e.id} className="contents"><span className="whitespace-nowrap tabular-nums">{stamp(e.occurredAt)}</span><span>{!seeFin && (isFinDocNo(e.sourceDocNo) || FIN_EVENTS.includes(e.type)) ? u("finHandled") : <>{te(e.type)}{e.sourceDocNo && e.sourceDocNo !== order.no ? ` ${e.sourceDocNo}` : ""}</>}{e.actor?.name ? ` · ${e.actor.name}` : e.actorName ? ` · ${maskName(e.actorName)}` : ""}</span></div>)}
            </div>
          </Card>
          {/* 作废这张单 (2026-12-30): the exception, folded at the very end; a waiting ask or a voided order is said at the top instead */}
          {!order.voidedAt && order.voidAsk == null && <OrderVoid order={order} />}
        </div>
      </div>
    </div>
  );
}
