import { requestFrom } from "@/lib/portal";
import { acceptEvidence, invoiceBar } from "./slm-docs";
import { Prisma } from "@prisma/client";
import { marginFloor } from "./modes";
import { belowMinLines } from "@/lib/margin";
/**
 * 消息中心 — the reminders one person sees (rules: src/lib/notify.ts). Computed from the records on every page load,
 * so a message disappears when the work is done; nothing to mark as read.
 *  everyone:        their own orders (creator or engineer) — delivery date near/late, quote unanswered, not assigned,
 *                   project milestone late, maintenance due; customer contacts' birthdays
 *  MD/ADMIN/MANAGER: all orders; margin approvals; staff birthdays and expiring documents (MD)
 *  FINANCE (+MD):   customer invoices due, supplier invoices to pay
 */
import { can, scoped, hasRole, isApprover } from "@/lib/caps";
import { orderScope, ownOrderScope, teamIds, ownCustomers } from "@/server/scope";
import { openResetRequests } from "@/server/password-reset";
import { ensureCashPlan, mayPlan } from "@/server/cash-plan";
import { MD_LIMIT_THB, PAYROLL_ROLES } from "@/lib/pay-rules";
import { prisma } from "@/lib/db";
import { localToday } from "@/lib/overtime";
import { maskName } from "@/lib/mask";
import { daysToBirthday, daysUntil, orderDue, sortNotices, type Notice } from "@/lib/notify";
import { issueNeeds } from "@/server/scm";
import { payGuardFor, poGuardFor, termsGuardFor } from "@/server/guardrails";

const OPEN = ["RECEIVED", "ASSIGNED", "DIAGNOSING", "QUOTE_PENDING", "IN_PROGRESS", "ACCEPTANCE_PENDING"] as const;

export async function noticesFor(me: { id: string; code: string; role: string }, today = new Date(), opts?: { all?: boolean }): Promise<Notice[] & { total?: number }> {
  const lead = hasRole(me, "MD");
  const money = can.finance(me);
  // whose orders: everything for the MD and 内勤; sales their own (they SEE every order since 2026-12-15, but what is
  // theirs to do is on the orders that are theirs); the shop floor what is assigned to them (主管: their team); HR none
  const mine = lead ? {} : !can.allOrders(me) ? await ownOrderScope(me) : { OR: [{ createdById: me.id }, { assigneeId: me.id }, { salesId: me.id }] };
  const team = scoped(me) ? await teamIds(me) : null;
  const soon = (n: number) => new Date(today.getTime() + n * 86_400_000);
  const out: Notice[] = [];
  // amount: what is at stake (ranks the line in the ledger); hold: why 芒果 did not approve it itself (guard codes, src/lib/agent.ts)
  const push = (kind: string, days: number, ref: string, href: string, who?: string, x?: { amount?: number | null; hold?: string[] }) => out.push({ id: `${kind}:${ref}`, kind, level: days < 0 ? "late" : "soon", days, ref, who, href, ...(x?.amount ? { amount: Number(x.amount) } : {}), ...(x?.hold?.length ? { hold: x.hold } : {}) });

  const [orders, milestones, pm, contacts, invoices, payables, staff, creds] = await Promise.all([
    prisma.serviceOrder.findMany({ where: { status: { in: [...OPEN] }, ...mine }, select: { no: true, status: true, mode: true, project: true, requestLines: true, quoteSentAt: true, reportedAt: true, assigneeId: true, marginApproval: true, priceHint: true, total: true, _count: { select: { lines: true } }, customer: { select: { name: true } } }, take: 400 }),
    prisma.projectMilestone.findMany({ where: { doneAt: null, plannedOn: { lt: soon(3) }, serviceOrder: { status: { in: [...OPEN] }, ...mine } }, select: { phase: true, plannedOn: true, serviceOrder: { select: { no: true, customer: { select: { name: true } } } } }, take: 100 }),
    hasRole(me, "HR") || hasRole(me, "FINANCE") ? [] : prisma.repairJob.findMany({ where: { nextDueAt: { gte: soon(-60), lte: soon(14) }, ...(team ? { engineerId: { in: team } } : {}) }, orderBy: { nextDueAt: "desc" }, select: { no: true, assetId: true, nextDueAt: true, finishedAt: true, asset: { select: { code: true, customer: { select: { name: true } } } } }, take: 200 }),
    !can.customers(me) || hasRole(me, "FINANCE") ? [] : prisma.contact.findMany({ where: { birthday: { not: null }, customer: hasRole(me, "MD") ? {} : { salesId: me.id } /* a birthday is for the customer's own Sales person */ }, select: { id: true, name: true, birthday: true, customer: { select: { code: true, name: true } } } }),
    // 回款 is L2C (2026-12-15): finance sees every invoice coming due, Sales those of their own orders
    money || hasRole(me, "SALES") ? prisma.invoice.findMany({ where: { paidAt: null, cancelledAt: null, dueAt: { lte: soon(3) }, ...(money ? {} : { serviceOrder: mine }) }, select: { no: true, dueAt: true, amountDue: true, serviceOrder: { select: { no: true, customer: { select: { name: true } } } } }, take: 200 }) : [],
    money ? prisma.supplierInvoice.findMany({ where: { status: "OPEN" }, select: { id: true, invoiceNo: true, invoiceDate: true, dueDate: true, accrued: true, mdApprovedAt: true, currency: true, payable: true, subtotal: true, matchDiff: true, supplier: { select: { name: true } }, purchaseOrder: { select: { no: true } } }, take: 300 }) : [],
    can.staff(me) ? prisma.employee.findMany({ where: { active: true, birthDate: { not: null } }, select: { code: true, name: true, birthDate: true } }) : [],
    can.staff(me) ? prisma.employeeCredential.findMany({ where: { expiresAt: { not: null, lte: soon(180) }, employee: { active: true } }, select: { kind: true, expiresAt: true, remindDays: true, employee: { select: { code: true, name: true } } } }) : [],
  ]);

  for (const o of orders) {
    const who = o.customer.name;
    const due = orderDue(o);
    if (due && daysUntil(due, today) <= 7) push("delivery", daysUntil(due, today), o.no, `/service-orders/${o.no}`, who, { amount: Number(o.total ?? 0) });
    // a quote whose margin waits for the MD (or was refused) has not gone to the customer: nobody waits on the customer (朱总 2026-12-14)
    if (o.status === "QUOTE_PENDING" && o.quoteSentAt && o.marginApproval !== "PENDING" && o.marginApproval !== "REJECTED" && daysUntil(o.quoteSentAt, today) <= -3) push("quoteWaiting", daysUntil(o.quoteSentAt, today), o.no, `/service-orders/${o.no}`, who);
    if (o.status === "RECEIVED" && !o.assigneeId && o.mode !== "DOMESTIC_TRADE" && o.mode !== "INTERNATIONAL_TRADE" && daysUntil(o.reportedAt, today) <= -1) push("unassigned", daysUntil(o.reportedAt, today), o.no, `/service-orders/${o.no}`, who);
    // 定价是销售和 MD 的事: items saved by the shop floor wait for a price; a word about the price waits to be read
    if (can.editPrice(me) && ["RECEIVED", "ASSIGNED", "DIAGNOSING"].includes(o.status) && o._count.lines > 0 && Number(o.total ?? 0) === 0) push("needsPrice", 0, o.no, `/service-orders/${o.no}/quote`, who);
    if (can.editPrice(me) && o.priceHint) push("priceHint", 0, o.no, `/service-orders/${o.no}/quote`, who);
    if (lead && hasRole(me, "MD") && o.marginApproval === "PENDING") {
      // v5 P0-2: the MD is told which line is under its 最低售价 and by how much
      const ls = await prisma.quoteLine.findMany({ where: { serviceOrder: { no: o.no } }, orderBy: { lineNo: "asc" }, select: { qty: true, unitPrice: true, unitCost: true } });
      const low = belowMinLines(ls.map((l) => ({ qty: Number(l.qty), unitPrice: Number(l.unitPrice), unitCost: l.unitCost != null ? Number(l.unitCost) : null })), await marginFloor(o.mode));
      push("marginApproval", 0, o.no, `/service-orders/${o.no}#margin`, low.length ? `${who} · ${low.map((x) => `#${x.n} ${x.price.toFixed(2)} < ${x.min.toFixed(2)}`).join("、")}` : who, { amount: Number(o.total ?? 0) });
    }
  }
  for (const m of milestones) push(`milestone`, daysUntil(m.plannedOn!, today), `${m.serviceOrder.no} ${m.phase}`, `/service-orders/${m.serviceOrder.no}/project`, m.serviceOrder.customer.name);
  // maintenance: only the latest visit of a machine counts
  const seen = new Set<string>();
  for (const j of pm) { if (seen.has(j.assetId)) continue; seen.add(j.assetId); push("maintenanceDue", daysUntil(j.nextDueAt!, today), j.asset.code, `/assets/${j.asset.code}`, j.asset.customer?.name); }
  for (const c of contacts) { const d = daysToBirthday(c.birthday, today); if (d != null && d <= 7) push("contactBirthday", d, maskName(c.name), `/customers/${c.customer.code}`, c.customer.name); }
  for (const i of invoices) push("receivable", daysUntil(i.dueAt!, today), i.no, `/service-orders/${i.serviceOrder.no}/payment`, i.serviceOrder.customer.name, { amount: Number(i.amountDue ?? 0) });
  // 应付提醒分三类 (需求清单 v3 P1-23): 票未到 — chase the supplier for the invoice; 待 MD 复批 — the MD's, not finance's;
  // 该付款了 — only what may be paid and falls due within 3 days.
  for (const p of payables) {
    if (p.accrued) { const waited = -daysUntil(p.invoiceDate, today); if (hasRole(me, "FINANCE") && waited >= 7) push("payableNoInvoice", -waited, p.purchaseOrder.no, `/purchasing/orders/${p.purchaseOrder.no}`, p.supplier.name); continue; }
    if (hasRole(me, "FINANCE") && daysUntil(p.dueDate, today) <= 3) push("payable", daysUntil(p.dueDate, today), p.invoiceNo, `/finance/payables#inv-${p.id}`, p.supplier.name, { amount: Number(p.payable ?? 0) }); // straight to that invoice
  }
  for (const e of staff) { const d = daysToBirthday(e.birthDate, today); if (d != null && d <= 7) push("staffBirthday", d, e.name, `/people/${e.code}`); }
  for (const c of creds) { const d = daysUntil(c.expiresAt!, today); if (d <= c.remindDays) push("credential", d, `${c.employee.name} ${c.kind}`, `/people/${c.employee.code}`); }
  // 朱总 2026-11-11: last month's pay goes out by the 5th. From the 1st the MD is reminded until the month is paid.
  // 内勤 computes, 财务 reviews and pays, the MD approves: each is reminded only while the month waits for them.
  if (hasRole(me, ...PAYROLL_ROLES)) {
    const { previousMonth, date } = localToday();
    const { entityId } = await prisma.employee.findUniqueOrThrow({ where: { id: me.id }, select: { entityId: true } });
    const run = await prisma.payrollRun.findUnique({ where: { entityId_month: { entityId, month: previousMonth } }, select: { status: true, preparedBy: true, taxConfirmedAt: true, _count: { select: { lines: true } } } });
    // 派修单 v5 P1-7 (H-R62): a month before the system held anyone's pay is not overdue — nobody had a salary on file
    // in it — and an empty sheet (0 people) is nothing to chase. The first real month is reminded as before.
    const monthEnd = new Date(`${date.slice(0, 7)}-01T00:00:00+07:00`);
    const started = run && run._count.lines === 0 ? 0 : await prisma.salaryRecord.count({ where: { effectiveFrom: { lt: monthEnd }, createdAt: { lt: monthEnd }, employee: { entityId, active: true } } });
    const turn = !run || !run.preparedBy ? "HR" : run.status === "DRAFT" ? (run.taxConfirmedAt ? "MD" : "FINANCE") : run.status === "APPROVED" ? "FINANCE" : null;
    if (started && turn && hasRole(me, turn)) push(`payrollDue_${!run || !run.preparedBy ? "prep" : run.status === "APPROVED" ? "pay" : turn === "MD" ? "approve" : "review"}`, 5 - Number(date.slice(8, 10)), previousMonth, run ? `/people/payroll/${previousMonth}` : `/people/payroll?month=${previousMonth}`);
  }
  // 收款一步登记 (朱总 2026-12-18): no approval. Finance is told of what somebody reported (API, Sales) and still needs its slip
  if (hasRole(me, "MD", "FINANCE", "SALES"))
    for (const q of await prisma.receiptRequest.findMany({ where: { status: { in: ["REQUESTED", "APPROVED"] }, NOT: { fx: { path: ["pending"], equals: true } }, ...(hasRole(me, "MD", "FINANCE") ? {} : { requestedBy: me.code }) }, select: { id: true, requestedBy: true, status: true, cashAmount: true, invoice: { select: { no: true, serviceOrder: { select: { no: true, customer: { select: { name: true } } } } } } }, take: 50 }))
      if (hasRole(me, "FINANCE") || q.requestedBy === me.code) push("rcConfirm", 0, q.invoice.no, `/service-orders/${q.invoice.serviceOrder.no}/payment`, q.invoice.serviceOrder.customer.name, { amount: Number(q.cashAmount) });
  // 手动汇率超过 2 % (派修单 v5 P1-2): the MD is told, with the way to the order or the receipt
  if (hasRole(me, "MD")) {
    for (const o of await prisma.serviceOrder.findMany({ where: { NOT: { fxPending: { equals: Prisma.DbNull } } }, select: { no: true, customer: { select: { name: true } } }, take: 30 })) push("fxApprove", 0, o.no, `/service-orders/${o.no}`, o.customer.name);
    for (const q of await prisma.receiptRequest.findMany({ where: { status: "REQUESTED", fx: { path: ["pending"], equals: true } }, select: { invoice: { select: { no: true, serviceOrder: { select: { no: true, customer: { select: { name: true } } } } } } }, take: 30 })) push("fxApprove", 0, q.invoice.no, `/service-orders/${q.invoice.serviceOrder.no}/payment`, q.invoice.serviceOrder.customer.name);
  }
  // 报价行待补成本 (派修单 v4 第 2 条): the MD and finance are told which quote waits for a cost
  if (hasRole(me, "MD", "FINANCE"))
    for (const o of await prisma.serviceOrder.findMany({ where: { status: { in: [...OPEN] }, mode: { not: "PARTNER_REPAIR" }, lines: { some: { unitCost: null, qty: { gt: 0 }, unitPrice: { gt: 0 } } } }, select: { no: true }, take: 30 }))
      push("quoteCost", 0, o.no, `/service-orders/${o.no}/quote`);
  // 锁定后新批准的加班不能漏 (H-R67): HR is told when overtime was approved after a month's payroll had left them
  if (hasRole(me, "HR")) {
    const { entityId } = await prisma.employee.findUniqueOrThrow({ where: { id: me.id }, select: { entityId: true } });
    const { lateOvertime } = await import("@/server/payroll");
    for (const r of await prisma.payrollRun.findMany({ where: { entityId, status: "DRAFT", submittedAt: { not: null } }, select: { month: true } })) {
      const late = await lateOvertime(entityId, r.month);
      if (late.rows.length) push("otLate", 0, r.month, `/people/payroll/${r.month}`, String(late.rows.length));
    }
  }
  // 工资每一步都推给下一位 (需求清单 v3 P2-21): whatever the month, a payroll handed on waits in the next person's list
  if (hasRole(me, "FINANCE", "MD")) {
    const { entityId } = await prisma.employee.findUniqueOrThrow({ where: { id: me.id }, select: { entityId: true } });
    for (const r of await prisma.payrollRun.findMany({ where: { entityId, status: "DRAFT", submittedAt: { not: null } }, select: { month: true, taxConfirmedAt: true } })) {
      if (!r.taxConfirmedAt && hasRole(me, "FINANCE")) push("payrollReview", 0, r.month, `/people/payroll/${r.month}`);
      if (r.taxConfirmedAt && hasRole(me, "MD")) push("payrollApprove", 0, r.month, `/people/payroll/${r.month}`);
    }
  }
  // 付款复批: payments above the limit wait for the MD
  if (hasRole(me, "MD")) {
    // 作废待批: a tax invoice or a receipt someone asked to void
    for (const x of await prisma.taxInvoice.findMany({ where: { voidStatus: "REQUESTED" }, select: { no: true, voidRequestReason: true, serviceOrder: { select: { no: true } } }, take: 30 })) push("voidAsked", 0, x.no, `/service-orders/${x.serviceOrder.no}/invoice`, x.voidRequestReason ?? "");
    for (const x of await prisma.receipt.findMany({ where: { voidStatus: "REQUESTED", voidedAt: null }, select: { no: true, voidRequestReason: true, invoice: { select: { serviceOrder: { select: { no: true } } } } }, take: 30 })) push("voidAsked", 0, x.no, `/service-orders/${x.invoice.serviceOrder.no}/payment`, x.voidRequestReason ?? "");
    // (payments waiting for the MD are raised above, with the payables)
  }
  // 现金计划: the month's plan is written the first time anyone opens the system in that month; finance and the MD
  // are told for the first week
  if (mayPlan(me)) {
    const { date } = localToday(), month = date.slice(0, 7);
    const { entityId } = await prisma.employee.findUniqueOrThrow({ where: { id: me.id }, select: { entityId: true } });
    const made = await ensureCashPlan(entityId, month).catch(() => null);
    if (made && Number(date.slice(8, 10)) <= 7) push("cashPlanReady", 7 - Number(date.slice(8, 10)), month, `/finance/cash-plan?month=${month}`, Number((made.plan.totals as { out?: number }).out ?? 0).toLocaleString("en-US", { maximumFractionDigits: 0 }));
  }
  // 忘记密码: someone asked on the sign-in page; an MD issues the link from that person's ETH file
  // 付款两人 (MD 2026-11-17): what finance has asked waits for the MD; what the MD approved waits for finance's bank slip
  if (hasRole(me, "MD", "FINANCE")) for (const p of await prisma.supplierPayment.findMany({ where: { status: { in: ["REQUESTED", "APPROVED"] } }, select: { id: true, no: true, status: true, amount: true, requestedBy: true, supplierInvoice: { select: { currency: true, supplier: { select: { name: true } } } } }, take: 80 })) {
    const who = `${p.supplierInvoice.supplier.name} · ${p.supplierInvoice.currency} ${Number(p.amount).toFixed(2)}`;
    if (p.status === "REQUESTED" && hasRole(me, "MD")) push("payApprove", 0, p.no, `/finance/payables#${p.no}`, who, { amount: Number(p.amount), hold: await payGuardFor(p.id, today) }); // straight to this payment, lit up
    if (p.status === "APPROVED" && hasRole(me, "FINANCE")) push("payConfirm", 0, p.no, `/finance/payables/pay/${p.id}`, who, { amount: Number(p.amount) });
  }
  // PO 审批 (MD 2026-11-17): every draft POTH purchasing has handed over waits in the MD's list
  if (hasRole(me, "MD")) for (const po of await prisma.purchaseOrder.findMany({ where: { status: "DRAFT", approvalAskedAt: { not: null }, approvedAt: null }, select: { no: true, total: true, currency: true, supplier: { select: { name: true } } }, take: 60 }))
    push("poApprove", 0, po.no, `/purchasing/orders/${po.no}`, `${po.supplier.name} · ${po.currency} ${Number(po.total).toFixed(2)}`, { amount: Number(po.total), hold: await poGuardFor(po.no) });
  // 付款方式 (朱总 2026-12-12): a quote whose terms are longer than the customer's, or a customer more than 30 days late —
  // its signature and stamp wait for the MD to let the terms go (the margin is fine, or it would be a margin approval)
  if (hasRole(me, "MD")) for (const o of await prisma.serviceOrder.findMany({ where: { status: { in: ["RECEIVED", "ASSIGNED", "DIAGNOSING", "QUOTE_PENDING"] }, termsReleasedAt: null, marginApproval: { in: ["NOT_NEEDED", "APPROVED"] }, lines: { some: {} } }, select: { id: true, no: true, total: true, customer: { select: { name: true } } }, orderBy: { reportedAt: "desc" }, take: 60 })) {
    const off = await termsGuardFor(o.id, today);
    if (off.length) push("termsRelease", 0, o.no, `/service-orders/${o.no}#terms`, o.customer.name, { amount: Number(o.total ?? 0), hold: off });
  }
  // 询价申请 (朱总 2026-11-27): a PRTH nobody has put a supplier quote on yet stands in purchasing's list until one is entered
  if (hasRole(me, "PURCHASING")) for (const q of await prisma.purchaseInquiry.findMany({ where: { status: "OPEN", quotes: { none: {} } }, select: { no: true, neededBy: true, createdAt: true, requestedBy: { select: { name: true } }, serviceOrder: { select: { no: true } } }, orderBy: { createdAt: "asc" }, take: 60 }))
    push("prthOpen", q.neededBy && q.neededBy < today ? -Math.max(1, Math.floor((today.getTime() - q.neededBy.getTime()) / 86400000)) : 0, q.no, `/purchasing/inquiries/${q.no}`, [q.requestedBy.name, q.serviceOrder?.no].filter(Boolean).join(" · "));
  // 验收后通知开票 (需求清单 v4 V4-P0-05; L2C 2026-12-15): the moment an order is accepted it stands in the list of the
  // order's Sales person and of finance — number, customer, amount — and opens on its invoice.
  if (hasRole(me, "FINANCE", "MD", "SALES")) {
    const waiting = await prisma.serviceOrder.findMany({ where: { AND: [hasRole(me, "FINANCE", "MD") ? {} : await ownOrderScope(me), { status: "ACCEPTED", total: { gt: 0 }, noInvoiceAt: null, NOT: { kind: "CONTRACT" }, invoiceAsks: { none: { status: "ASKED" } } }] }, select: { id: true, mode: true, acceptSheet: true, noInvoiceAt: true, no: true, total: true, currency: true, invoiceNudgedAt: true, customer: { select: { name: true } }, acceptance: { select: { acceptedAt: true } } }, take: 100 });
    for (const o of waiting) {
      if (invoiceBar(o, await acceptEvidence(o))) continue; // the same rule as the candidates: no evidence, no reminder to invoice
      const hours = o.acceptance?.acceptedAt ? (Date.now() - o.acceptance.acceptedAt.getTime()) / 3600000 : 0;
      // L2C (2026-12-15): the order's own Sales person issues the invoice; finance as before (its cost, and the back-up)
      if (hasRole(me, "FINANCE") || !hasRole(me, "MD")) push(o.invoiceNudgedAt ? "toInvoiceUrgent" : hours > 48 ? "toInvoiceLate" : "toInvoice", -Math.floor(hours / 24), o.no, `/service-orders/${o.no}/invoice`, `${o.customer.name} · ${o.currency} ${Number(o.total).toFixed(2)}`, { amount: Number(o.total ?? 0) });
    }
  }
  // 发起开票 → 确认开票 (朱总 2026-12-16): finance (and, after a day, the MD) is told what waits for its click — never the one
  // who asked; the one who asked hears back when it is returned
  if (hasRole(me, "FINANCE", "MD")) for (const k of await prisma.invoiceAsk.findMany({ where: { status: "ASKED", askedBy: { not: me.code }, ...(hasRole(me, "FINANCE") ? {} : { askedAt: { lt: new Date(Date.now() - 24 * 3600_000) } }) }, select: { askedAt: true, askedBy: true, serviceOrder: { select: { no: true, customer: { select: { name: true } } } } }, take: 30 }))
    push("invoiceAsk", -Math.floor((Date.now() - k.askedAt.getTime()) / 86400000), k.serviceOrder.no, `/service-orders/${k.serviceOrder.no}/invoice`, k.serviceOrder.customer.name);
  for (const k of await prisma.invoiceAsk.findMany({ where: { askedBy: me.code, status: "RETURNED", decidedAt: { gt: new Date(Date.now() - 7 * 86400000) }, serviceOrder: { invoiceAsks: { none: { status: { in: ["ASKED", "ISSUED"] } } } } }, select: { note: true, serviceOrder: { select: { no: true } } }, take: 10 }))
    push("invoiceAskReturned", 0, k.serviceOrder.no, `/service-orders/${k.serviceOrder.no}/invoice`, k.note ?? "");
  // 带票交付 (2026-12-15): invoiced before acceptance and now accepted — finance recognises the cost the order really had
  if (hasRole(me, "FINANCE")) for (const o of await prisma.serviceOrder.findMany({ where: { costConfirmedAt: null, decline: null, status: { in: ["ACCEPTED", "INVOICED"] }, OR: [{ taxInvoices: { some: { voidedAt: null } } }, { invoices: { some: { cancelledAt: null } } }] }, select: { no: true, customer: { select: { name: true } } }, take: 30 }))
    push("costSettle", 0, o.no, `/service-orders/${o.no}/invoice#cost`, o.customer.name);
  // 待出库 (需求清单 v4 V4-P0-09): a trade order whose PO is confirmed waits for the store to issue the goods — the
  // delivery note can only be written after the OBTH.
  if (hasRole(me, "PURCHASING")) {
    const trade = await prisma.serviceOrder.findMany({ where: { mode: { in: ["DOMESTIC_TRADE", "INTERNATIONAL_TRADE"] }, status: "IN_PROGRESS" }, select: { no: true }, orderBy: { reportedAt: "desc" }, take: 40 });
    for (const o of trade) { const need = await issueNeeds(o.no); if (need?.lines.some((l) => l.onHand >= l.qty)) push("stockOutDue", 0, o.no, `/parts/movement?direction=OUT&order=${o.no}`); }
  }
  // 待我审批 (需求清单 v3 P2-24): overtime and expense claims of the people who report to me — the bell counts them the
  // moment they are filed. The MD also gets those of people who have nobody else above them.
  if (isApprover(me)) {
    const md = hasRole(me, "MD");
    const whose = md ? { OR: [{ managerId: me.id }, { managerId: null }] } : { managerId: me.id };
    for (const r of await prisma.overtimeRequest.findMany({ where: { status: "PENDING", employeeId: { not: me.id }, employee: whose }, select: { id: true, workDate: true, employee: { select: { name: true } } }, orderBy: { workDate: "asc" }, take: 50 }))
      push("otApprove", 0, `${r.employee.name} ${r.workDate.toISOString().slice(5, 10)}`, "/people/overtime", r.employee.name);
    for (const r of await prisma.leaveRequest.findMany({ where: { status: "PENDING", employeeId: { not: me.id }, employee: whose }, select: { fromDate: true, days: true, type: true, employee: { select: { name: true } } }, orderBy: { fromDate: "asc" }, take: 50 }))
      push("leaveApprove", 0, `${r.employee.name} ${r.fromDate.toISOString().slice(5, 10)}`, "/people/leave", `${Number(r.days)} d`);
    for (const c of await prisma.expenseClaim.findMany({ where: { status: "PENDING", employeeId: { not: me.id }, employee: whose }, select: { no: true, employee: { select: { name: true } } }, take: 50 }))
      push("expenseApprove", 0, c.no ?? "", "/finance/expenses", c.employee.name);
  }
  if (hasRole(me, "MD")) for (const r of await openResetRequests()) push("resetAsked", 0, r.employee.code, `/people/${r.employee.code}#account`, r.employee.name);
  // 调度 (2026-11-30): a step that has stood longer than such a step usually takes — to who holds it, then their lead, then the MD
  try {
    const { flowNotices } = await import("@/server/flow");
    const rows = await flowNotices(me, today);
    if (rows.length) {
      const ft = await (await import("next-intl/server")).getTranslations("flow").catch(() => null);
      for (const r of rows) push("flowStuck", -Math.max(1, Math.round(r.daysIn - r.usual)), r.no, r.href, `${r.customer} · ${ft ? ft(`step.${r.step}`) : r.step}`);
    }
  } catch (e) { console.warn(`[flow] notices: ${(e as Error).message.slice(0, 200)}`); }
  // 人才池 (2026-12-01): a person in the pool to get in touch with, an interview held with no result written — to who follows the file
  try {
    const { talentNotices } = await import("@/server/talent");
    for (const n of await talentNotices(me, today)) push(n.kind, n.days, n.name, `/people/talent/${n.id}`, n.position);
  } catch (e) { console.warn(`[talent] notices: ${(e as Error).message.slice(0, 200)}`); }
  // 供应商门户 (2026-12-02): a quote a partner entered itself, waiting for a colleague to look at it
  if (can.purchase(me)) try {
    const { partnerQuotesWaiting } = await import("@/server/partner-portal");
    for (const q of await partnerQuotesWaiting()) push("partnerQuote", -Math.max(0, Math.floor((today.getTime() - q.createdAt.getTime()) / 86_400_000)), q.inquiry.no, `/purchasing/inquiries/${q.inquiry.no}`, q.supplier.name);
    // 价目表 (开发说明 §12.4): a partner quote with items priced by hand waits for purchasing or the MD
    const { partnerItemsWaiting } = await import("@/server/partner-portal");
    for (const q of await partnerItemsWaiting()) push("partnerItems", -Math.max(0, Math.floor((today.getTime() - q.createdAt.getTime()) / 86_400_000)), q.inquiry.no, `/purchasing/inquiries/${q.inquiry.no}`, q.supplier.name);
    // 备件询价 (rules 129/130/132): shown to the default supplier and not answered — the MD has it with its link to pass on; the 24 hours of comparing after the customer's PO
    const pd = await import("@/server/parts-desk");
    if (lead) for (const q of await pd.partsWaiting()) push("partsAsked", -Math.max(0, Math.floor((today.getTime() - q.createdAt.getTime()) / 86_400_000)), q.no, `/purchasing/inquiries/${q.no}#share`, q.supplier);
    for (const c of await pd.comparesOpen(today)) if (!c.asked) push("partsCompare", c.over ? -1 : 0, c.no, `/purchasing/inquiries/${c.no}#share`, c.orders.join(", "));
  } catch (e) { console.warn(`[partner] notices: ${(e as Error).message.slice(0, 200)}`); }
  // 门户申请 (2026-12-02): a repair or papers a customer sent through the portal and nobody has answered; a registration waiting for a look
  try {
    const { deskOpen } = await import("@/server/portal-desk");
    const d = await deskOpen(me);
    const days = (at: Date) => -Math.max(0, Math.floor((today.getTime() - at.getTime()) / 86_400_000));
    // 朱总 2026-12-02 13:55 ("在铃铛里看不到提醒"): it was there — in the middle of the list, named "门户申请：<company>" and
    // marked a day late the minute it arrived. Now: what it is (物料询价 / 待修清单 / 订单 / 报修), today is today, one line a request, on top.
    for (const r of d.requests.filter((x) => x.status === "NEW")) out.push({ id: `portal:${r.id}`, kind: r.kind === "REPAIR" ? "portalRepair" : `portal_${r.topic ?? "OTHER"}`, level: days(r.at) < 0 ? "late" : "soon", days: days(r.at), ref: `${r.customer.shortName || r.customer.name}${r.refNo ? ` · ${r.refNo}` : ""}`, who: r.contact?.name ?? requestFrom(r), href: `/customer-requests/${r.id}` });
    // an item list the system carried to an order: Sales knows it exists and where it stands
    for (const r of d.requests.filter((x) => x.status === "IN_HAND" && x.orderNo && x.lines != null && !x.reply)) out.push({ id: `portal:${r.id}`, kind: "portalAuto", level: "soon", days: days(r.at), ref: `${r.customer.shortName || r.customer.name} · ${r.orderNo}${r.inquiryNo ? ` · ${r.inquiryNo}` : ""}`, who: r.contact?.name ?? requestFrom(r), href: `/customer-requests/${r.id}` });
    for (const s of d.signups) push("portalSignup", days(s.at) - 1, (s.company as { name?: string }).name ?? s.email, "/customer-requests");
    for (const c of d.newCustomers) push("portalSignup", days(c.selfRegisteredAt!), `${c.code} ${c.name}`, "/customer-requests");
  } catch (e) { console.warn(`[portal] notices: ${(e as Error).message.slice(0, 200)}`); }
  // 报价已准备好 (朱总 2026-12-02): a trade order whose supplier is chosen and whose quote is drafted waits for Sales to look and send
  if (hasRole(me, "MD", "SALES")) try {
    for (const o of await prisma.serviceOrder.findMany({ where: { status: "RECEIVED", mode: "DOMESTIC_TRADE", quoteSentAt: null, lines: { some: {} }, ...mine }, select: { no: true, customer: { select: { name: true, shortName: true } } }, take: 30 })) push("quoteReady", 0, o.no, `/service-orders/${o.no}/quote`, o.customer.shortName || o.customer.name);
    // 流程简化 第 3 步: a repair quote the system drafted from our INTH or the partner's quote waits for Sales the same way (待销售核验)
    for (const o of await prisma.serviceOrder.findMany({ where: { status: { in: ["RECEIVED", "ASSIGNED", "DIAGNOSING"] }, quoteSource: { not: null }, quoteSentAt: null, lines: { some: {} }, ...mine }, select: { no: true, customer: { select: { name: true, shortName: true } } }, take: 30 })) push("quoteReady", 0, o.no, `/service-orders/${o.no}/quote`, o.customer.shortName || o.customer.name);
  } catch (e) { console.warn(`[quote] notices: ${(e as Error).message.slice(0, 200)}`); }
  // 这一单可以维修了 (流程简化 §5.1): a report the system opened at the customer's yes waits for its engineer to start — or for its parts
  try {
    for (const j of await prisma.repairJob.findMany({ where: { pendingStart: true, finishedAt: null, serviceOrder: { status: "IN_PROGRESS" }, ...(lead ? {} : { OR: [{ engineerId: me.id }, { serviceOrder: { assigneeId: me.id } }] }) }, select: { no: true, startedAt: true, serviceOrder: { select: { no: true, customer: { select: { name: true, shortName: true } } } } }, take: 30 }))
      push("repairReady", Math.min(0, daysUntil(j.startedAt ?? today, today)), j.no, `/service-orders/${j.serviceOrder.no}/repair`, j.serviceOrder.customer.shortName || j.serviceOrder.customer.name);
  } catch (e) { console.warn(`[repair] notices: ${(e as Error).message.slice(0, 200)}`); }
  // 合作维修每日跟进 (流程简化 §5.2): a partner order with no news today → its KAM; every machine 完成 → arrange the one trip
  if (hasRole(me, "MD", "SALES", "PURCHASING")) try {
    const w = await (await import("@/server/partner-flow")).partnerWatch(mine, today);
    for (const q of w.quiet) push("partnerQuiet", -q.days, q.no, `/purchasing/orders/${q.no}`, q.who);
    for (const q of w.done) push("partnerDone", 0, q.no, `/purchasing/orders/${q.no}`, q.who);
    for (const q of w.check) push("partnerCheck", 0, q.no, q.order ? `/service-orders/${q.order}/partner` : `/purchasing/orders/${q.no}`, q.who);
  } catch (e) { console.warn(`[partner] notices: ${(e as Error).message.slice(0, 200)}`); }
  // 重复单作废 (朱总 2026-12-30): an ask to void an order waits for the MD
  if (hasRole(me, "MD")) try {
    for (const v of await (await import("@/server/order-void")).voidAsksWaiting()) push("voidAsk", 0, v.no, `/service-orders/${v.no}`, v.ask.byName);
  } catch (e) { console.warn(`[void] notices: ${(e as Error).message.slice(0, 200)}`); }
  // 账期申请 (朱总 2026-12-30, ruling E): a salesperson's ask to change a customer's payment term waits for the MD
  if (hasRole(me, "MD")) try {
    for (const v of await (await import("@/server/crm")).termAsksWaiting()) push("termAsk", 0, v.code, `/customers/${v.code}`, `${v.name} · ${v.ask.from} → ${v.ask.days}`);
  } catch (e) { console.warn(`[terms] notices: ${(e as Error).message.slice(0, 200)}`); }
  // 月度对账 (朱总 2026-12-24): a partner's monthly statement waits for our signature, or the partner objects to it → the MD and finance
  if (hasRole(me, "MD", "FINANCE")) try {
    for (const st of await (await import("@/server/partner-statement")).statementsWaitingForUs()) push(st.disputedAt && !st.partnerSignedAt ? "statementDisputed" : "statementSign", 0, st.no, `/suppliers/${st.supplier.code}/statements/${st.period}`, st.supplier.name);
  } catch (e) { console.warn(`[statement] notices: ${(e as Error).message.slice(0, 200)}`); }
  // INTH 的有效性 = 是否已生成 QTTH (开发说明 §3.5): an issued inspection report of our own repair whose order still has no quote after a day — the 维修主管 (and the MD) hear of it
  if (lead || (me as { repairLead?: boolean }).repairLead) try {
    const late = await prisma.inspection.findMany({ where: { draft: false, serviceOrder: { mode: "REPAIR", status: { in: ["RECEIVED", "ASSIGNED", "DIAGNOSING"] }, lines: { none: {} } } }, select: { no: true, serviceOrder: { select: { customer: { select: { name: true, shortName: true } } } } }, take: 30 });
    const issued = new Map((await prisma.document.findMany({ where: { no: { in: late.map((x) => x.no) }, voidedAt: null }, select: { no: true, issuedAt: true } })).map((x) => [x.no, x.issuedAt]));
    for (const i of late) { const at = issued.get(i.no); if (at && daysUntil(at, today) <= -1) push("inthNoQuote", daysUntil(at, today), i.no, "/service-reports?kind=inspection&stage=submitted", i.serviceOrder?.customer.shortName || i.serviceOrder?.customer.name); }
  } catch (e) { console.warn(`[inth] notices: ${(e as Error).message.slice(0, 200)}`); }
  // someone locked out, and money waiting for the MD's word, are never pushed off the list by a long tail of late items
  const first = (n: Notice) => n.kind.startsWith("portal") || n.kind === "quoteReady" || n.kind === "resetAsked" || n.kind === "payRelease" || n.kind === "voidAsked" || n.kind === "otApprove" || n.kind === "rcApprove" || n.kind === "fxApprove" || n.kind === "rcConfirm" || n.kind === "quoteCost" || n.kind === "leaveApprove" || n.kind === "expenseApprove" || n.kind === "payrollReview" || n.kind === "otLate" || n.kind === "payrollApprove" || n.kind.startsWith("toInvoice") || n.kind === "poApprove" || n.kind === "payApprove" || n.kind === "payConfirm";
  const sorted = sortNotices(out);
  // the bell shows how many are open, not how many fit in the list (2026-11-19: a capped list stayed at 60 after an approval)
  // 芒果's ledger takes every line (opts.all); the bell of old showed sixty
  return Object.assign([...sorted.filter(first), ...sorted.filter((n) => !first(n))].slice(0, opts?.all ? 1000 : 60), { total: out.length });
}

/**
 * The bell is part of every page, and its list is some thirty queries. Each page view, and every link the browser
 * warms up beforehand, used to run them all again — on a busy screen that is what kept a first page spinning for half a
 * minute (派修单 v4, 07:00). One person's list is now kept for 20 seconds; whoever has just done something sees the
 * result on the next page at the latest 20 seconds later.
 * 2026-11-19: …which meant the bell still counted an approval the MD had just made. Every successful save or approval now
 * forgets the kept lists of everyone (one approval changes other people's bells too); plain page views still use them.
 */
const kept = new Map<string, { at: number; list: Promise<Notice[] & { total?: number }> }>();
export function forgetNotices() { kept.clear(); }
export function cachedNotices(me: Parameters<typeof noticesFor>[0]): Promise<Notice[] & { total?: number }> {
  const key = (me as { id: string }).id, hit = kept.get(key);
  if (hit && Date.now() - hit.at < 20_000) return hit.list;
  const list = noticesFor(me); kept.set(key, { at: Date.now(), list });
  list.catch(() => kept.delete(key));
  if (kept.size > 500) for (const [k, v] of kept) if (Date.now() - v.at > 60_000) kept.delete(k);
  return list;
}
