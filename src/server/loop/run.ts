/**
 * The reminder sweep. Same shape as the overtime close and the flow dispatcher:
 * one process holds the lease, the pass can be repeated, shadow writes rows and
 * does not touch the bell. Legacy services are not each given an emitter; this
 * sweep is the backstop the spec requires, and it is idempotent on dedupeKey.
 */
import { Prisma } from "@prisma/client";
import { bkkDate, bkkMinutes } from "@/lib/loop/calendar";
import { CONFIG_ITEMS, readConfig, type LoopConfig } from "@/lib/loop/config";
import { reconcile, statusForNew } from "@/lib/loop/engine";
import { loopEngineMode } from "@/lib/loop/mode";
import { planReminders, world } from "@/lib/loop/plan";
import { resolveRecipients, type StaffRow } from "@/lib/loop/recipients";
import { RULES } from "@/lib/loop/rules";
import type { Planned, World } from "@/lib/loop/types";
import { businessClosureOn } from "@/lib/closure";
import { prisma } from "@/lib/db";

const day = (d: Date | null | undefined) => (d ? bkkDate(d) : undefined);
const num = (v: unknown) => Number(v ?? 0);

let lastOffHours = 0;

export async function readStoredConfig(): Promise<LoopConfig> {
  try {
    const rows = await prisma.reminderConfig.findMany();
    const over: Record<string, unknown> = {};
    for (const r of rows) over[r.key] = r.valueJson;
    return readConfig(over);
  } catch {
    return readConfig();
  }
}

async function seed(): Promise<void> {
  const have = new Set((await prisma.reminderRule.findMany({ select: { id: true } })).map((r) => r.id));
  const missing = RULES.filter((r) => !have.has(r.id));
  if (missing.length) await prisma.reminderRule.createMany({ data: missing.map((r) => ({ id: r.id, scenario: r.scenario, trigger: r.trigger, recipientRole: r.recipientRole, templateKey: r.templateKey, severity: r.severity, channels: ["IN", "WX"], enabled: true })) });
  const keys = new Set((await prisma.reminderConfig.findMany({ select: { key: true } })).map((r) => r.key));
  const cfgMissing = CONFIG_ITEMS.filter((i) => !keys.has(i.key));
  if (cfgMissing.length) await prisma.reminderConfig.createMany({ data: cfgMissing.map((i) => ({ key: i.key, valueJson: i.value as Prisma.InputJsonValue, valueType: i.type, editableBy: i.editableBy, unit: i.unit })) });
  const yearEnd = new Date("2026-12-31T00:00:00Z");
  const newYear = new Date("2027-01-01T00:00:00Z");
  for (const [date, name] of [[yearEnd, "New Year's Eve"], [newYear, "New Year"]] as [Date, string][]) {
    await prisma.businessCalendar.upsert({ where: { date }, create: { date, isWorkday: false, name, source: "THAI_PUBLIC" }, update: {} });
  }
}

async function claim(holder: string): Promise<boolean> {
  const now = new Date();
  const key = "loop-scan";
  const until = new Date(now.getTime() + 90_000);
  const taken = await prisma.jobLock.updateMany({ where: { key, OR: [{ leaseUntil: { lt: now } }, { holder }] }, data: { holder, leaseUntil: until } });
  if (taken.count === 1) return true;
  try {
    await prisma.jobLock.create({ data: { key, holder, leaseUntil: until } });
    return true;
  } catch {
    return false;
  }
}

async function loadWorld(now: Date, config: LoopConfig): Promise<{ world: World; scanned: Set<string> }> {
  const scanned = new Set<string>();
  const holidays = (await prisma.businessCalendar.findMany({ where: { isWorkday: false }, select: { date: true } })).map((h) => h.date.toISOString().slice(0, 10));
  const company = await prisma.holiday.findMany({ select: { date: true }, take: 400 });
  for (const h of company) holidays.push(h.date.toISOString().slice(0, 10));

  const invoices = await prisma.invoice.findMany({
    where: { cancelledAt: null },
    take: 400,
    orderBy: { issuedAt: "desc" },
    select: {
      id: true, no: true, issuedAt: true, dueAt: true, amountDue: true, paidAmount: true, whtAmount: true, paidAt: true, bankRef: true, promisedPayDate: true,
      serviceOrder: { select: { id: true, no: true, customerRef: true, salesId: true, customer: { select: { name: true, paymentTermDays: true } }, deliveries: { select: { status: true }, take: 5 }, acceptance: { select: { id: true } } } },
    },
  });
  const orders = await prisma.serviceOrder.findMany({
    where: { status: { notIn: ["CLOSED", "CANCELLED"] } },
    take: 400,
    orderBy: { reportedAt: "desc" },
    select: {
      id: true, no: true, mode: true, status: true, salesId: true, assigneeId: true, quoteSentAt: true, quoteApprovedAt: true, quoteValidUntil: true,
      customerQuoteDeadline: true, quoteVersion: true, marginPct: true, marginApproval: true, poLines: true, quoteConfirmedAt: true, agreedDeliveryDate: true,
      isRework: true, returnedToCustomerAt: true, customerRunningConfirmedAt: true, arHoldReason: true, reworkCommitDueAt: true, reportedAt: true,
      customer: { select: { name: true } },
    },
  });
  const pos = await prisma.purchaseOrder.findMany({
    where: { status: { in: ["SENT", "PARTIAL", "RECEIVED"] } },
    take: 200,
    select: { id: true, no: true, status: true, orderedAt: true, expectedAt: true, supplierConfirmedAt: true, arrivedAt: true },
  });
  const supInv = await prisma.supplierInvoice.findMany({ where: { status: "OPEN" }, take: 200, select: { id: true, invoiceNo: true, dueDate: true, status: true, paidAt: true } });
  const statements = await prisma.monthlyStatement.findMany({ orderBy: { issuedAt: "desc" }, take: 100, select: { id: true, no: true, period: true, issuedAt: true, sentAt: true, confirmStatus: true, customerId: true } });
  const statementCustomers = await prisma.customer.findMany({ where: { id: { in: statements.map((s) => s.customerId) } }, select: { id: true, name: true, monthlyStatement: true } });
  const customerById = new Map(statementCustomers.map((c) => [c.id, c]));
  const candidates = await prisma.candidate.findMany({ take: 200, select: { id: true, name: true, stage: true, contactedAt: true, talentPool: true, consentAt: true, retentionUntil: true, onboardDate: true, events: { where: { kind: "INTERVIEW" }, orderBy: { at: "desc" }, take: 1, select: { at: true, outcome: true, confirmedAt: true, result: true } } } });
  const quoteLines = await prisma.quoteLine.findMany({
    where: { serviceOrder: { status: "QUOTE_PENDING", quoteSentAt: { not: null } }, partId: { not: null }, unitCost: { not: null } },
    take: 400,
    select: { unitCost: true, unitPrice: true, serviceOrderId: true, part: { select: { lastCost: true } }, serviceOrder: { select: { no: true, quoteVersion: true, quoteValidUntil: true, quoteConfirmedAt: true, customer: { select: { name: true } } } } },
  });
  const milestones = await prisma.subcontractMilestone.findMany({ orderBy: { at: "desc" }, take: 300, select: { at: true, purchaseOrder: { select: { serviceOrderId: true } } } });
  const lastMilestone = new Map<string, Date>();
  for (const m of milestones) {
    const id = m.purchaseOrder.serviceOrderId;
    if (id && !lastMilestone.has(id)) lastMilestone.set(id, m.at);
  }
  const loops = await prisma.loop.findMany({ where: { closedAt: null }, take: 500 });
  const decisions = await prisma.decisionRequest.findMany({ where: { status: { in: ["OPEN", "DECIDED"] } }, take: 200, orderBy: { createdAt: "desc" } });

  for (const i of invoices) scanned.add(i.id);
  for (const o of orders) scanned.add(o.id);
  for (const p of pos) scanned.add(p.id);
  for (const s of supInv) scanned.add(s.id);
  for (const s of statements) scanned.add(s.id);
  for (const c of candidates) scanned.add(c.id);
  for (const l of loops) scanned.add(l.sourceId);
  for (const d of decisions) scanned.add(d.id);

  const pastQuote = new Set(["IN_PROGRESS", "ACCEPTANCE_PENDING", "ACCEPTED", "INVOICED"]);
  const w = world(now, {
    config,
    holidays: [...new Set(holidays)],
    closureOn: businessClosureOn(),
    invoices: invoices.map((i) => ({
      id: i.id, no: i.no, orderId: i.serviceOrder.id, orderNo: i.serviceOrder.no, customerName: i.serviceOrder.customer.name,
      issuedAt: day(i.issuedAt)!, dueAt: i.dueAt ? day(i.dueAt) : null, paymentTermDays: i.serviceOrder.customer.paymentTermDays,
      amountDue: num(i.amountDue), paidAmount: num(i.paidAmount), whtAmount: num(i.whtAmount), paidAt: i.paidAt ? day(i.paidAt) : null,
      bankRef: i.bankRef, promisedPayDate: i.promisedPayDate ? day(i.promisedPayDate) : null, customerRef: i.serviceOrder.customerRef,
      deliverySigned: i.serviceOrder.deliveries.some((d) => d.status === "SIGNED"), hasAcceptance: !!i.serviceOrder.acceptance, salesId: i.serviceOrder.salesId,
    })),
    orders: orders.map((o) => ({
      id: o.id, no: o.no, mode: o.mode, status: o.status, customerName: o.customer.name, salesId: o.salesId, ownerId: o.salesId ?? o.assigneeId,
      quoteSentAt: o.quoteSentAt ? day(o.quoteSentAt) : null, quoteApprovedAt: o.quoteApprovedAt ? day(o.quoteApprovedAt) : null,
      quoteValidUntil: o.quoteValidUntil ? day(o.quoteValidUntil) : null, customerQuoteDeadline: o.customerQuoteDeadline ? day(o.customerQuoteDeadline) : null,
      quoteVersion: o.quoteVersion, marginPct: o.marginPct == null ? null : num(o.marginPct), marginApproval: o.marginApproval,
      poPlaced: pastQuote.has(o.status) || !!o.quoteConfirmedAt || (Array.isArray(o.poLines) && (o.poLines as unknown[]).length > 0),
      followups: 0, hasReply: !!o.quoteConfirmedAt, agreedDeliveryDate: o.agreedDeliveryDate ? day(o.agreedDeliveryDate) : null,
    })),
    repairs: orders.filter((o) => o.mode === "REPAIR" || o.mode === "PARTNER_REPAIR" || o.mode === "MAINTENANCE").map((o) => ({
      id: o.id, no: o.no, status: o.returnedToCustomerAt ? "RETURNED" : o.status, outsourced: o.mode === "PARTNER_REPAIR",
      returnedAt: o.returnedToCustomerAt ? day(o.returnedToCustomerAt) : null, lastVendorUpdate: lastMilestone.get(o.id) ? day(lastMilestone.get(o.id)!) : null, hasTestRecord: true, runningConfirmed: !!o.customerRunningConfirmedAt,
      runningReplyOther: false, invoiced: o.status === "INVOICED", confirmedAt: o.customerRunningConfirmedAt ? day(o.customerRunningConfirmedAt) : null,
      arHoldReason: o.arHoldReason, collectionOpen: false, paid: false, engineerId: o.assigneeId,
    })),
    reworks: orders.filter((o) => o.isRework).map((o) => ({
      id: o.id, no: o.no, openedAt: day(o.reportedAt)!, apologized: false, commitDueAt: o.reworkCommitDueAt ? day(o.reworkCommitDueAt) : null,
      commitTold: !!o.reworkCommitDueAt, done: false, rcaClosed: false, rcaSop: false, rcaAck: false, failed: false, hasDecision: false, compApproved: false,
    })),
    purchaseOrders: pos.map((p) => ({
      id: p.id, no: p.no, status: p.status, sentAt: p.status === "SENT" || p.status === "PARTIAL" ? day(p.orderedAt) : null,
      confirmed: !!p.supplierConfirmedAt, expectedAt: p.expectedAt ? day(p.expectedAt) : null, arrivedAt: p.arrivedAt ? day(p.arrivedAt) : null,
      stocked: p.status === "RECEIVED", newDateEvidence: false,
    })),
    supplierInvoices: supInv.map((s) => ({ id: s.id, no: s.invoiceNo, dueDate: day(s.dueDate)!, status: s.status, paid: !!s.paidAt })),
    statements: statements.map((s) => {
      const c = customerById.get(s.customerId);
      return {
        id: s.id, no: s.no, party: c?.name ?? "", period: s.period, sentAt: s.sentAt ? day(s.sentAt) : (s.confirmStatus === "SENT" ? day(s.issuedAt) : null),
        replied: s.confirmStatus === "CONFIRMED" || s.confirmStatus === "DIFF_RESOLVED", monthly: !!c?.monthlyStatement, periodEnd: s.period.length === 4 ? `20${s.period.slice(0, 2)}-${s.period.slice(2, 4)}-28` : `${s.period}-28`,
      };
    }),
    costEvents: quoteLines.flatMap((l) => {
      const oldCost = num(l.unitCost);
      const newCost = num(l.part?.lastCost);
      if (!(oldCost > 0) || !(newCost > 0) || Math.abs(newCost / oldCost - 1) < 0.005) return [];
      const price = num(l.unitPrice);
      const o = l.serviceOrder;
      return [{
        id: `${l.serviceOrderId}:${oldCost}:${newCost}`, orderId: l.serviceOrderId, orderNo: o.no, customerName: o.customer.name,
        quoteVersion: o.quoteVersion, changeType: newCost > oldCost ? "COST_UP" : "COST_DOWN", oldCost, newCost, oldPrice: price,
        newMargin: price > 0 ? (price - newCost) / price : 0, poPlaced: !!o.quoteConfirmedAt,
        validUntil: o.quoteValidUntil ? day(o.quoteValidUntil) : null, detectedAt: now.toISOString(), noticed: false,
      }];
    }),
    candidates: candidates.map((c) => {
      const iv = c.events[0];
      return {
        id: c.id, name: c.name, status: c.stage, sent: !!c.contactedAt, interviewAt: iv ? iv.at.toISOString() : null,
        confirmed: !!iv?.confirmedAt, outcome: iv?.outcome, interviewDate: iv ? day(iv.at) : null, notified: iv?.result === "PASS" || iv?.result === "FAIL",
        onboardDate: c.onboardDate ? day(c.onboardDate) : null, talentPool: c.talentPool, consent: !!c.consentAt, retentionUntil: c.retentionUntil ? day(c.retentionUntil) : null,
      };
    }),
    loops: loops.map((l) => ({
      id: l.id, type: l.type, status: l.status, sourceModel: l.sourceModel, sourceId: l.sourceId, subKey: l.subKey, ownerId: l.ownerId,
      nextActionDueAt: l.nextActionDueAt ? day(l.nextActionDueAt) : null, waitingOn: l.waitingOn, openedAt: day(l.openedAt)!, closedAt: null,
      version: l.version, createdById: l.createdById, lastActorId: l.lastActorId,
    })),
    decisions: decisions.map((d) => ({
      id: d.id, loopId: d.loopId, sourceId: d.sourceId, requesterId: d.requesterId, status: d.status as "OPEN" | "DECIDED",
      nextChaseAt: day(d.nextChaseAt), recommendedOption: d.recommendedOption, decidedOption: d.decidedOption, urgency: d.urgency as "NORMAL" | "URGENT", question: d.question,
    })),
  });
  return { world: w, scanned };
}

async function persist(planned: Planned[], staff: StaffRow[], mode: "shadow" | "on", scanned: Set<string>, now: Date) {
  const disabled = new Set((await prisma.reminderRule.findMany({ where: { enabled: false }, select: { id: true } })).map((r) => r.id));
  const live = planned.filter((p) => !disabled.has(p.ruleId));
  const rows: { dedupeKey: string; planned: Planned; recipientId: string }[] = [];
  for (const p of live) {
    const ids = resolveRecipients(p.recipientRole, staff, {
      ownerId: p.payload.ownerId || null,
      salesId: p.payload.salesId || null,
      requesterId: p.payload.requesterId || null,
      engineerId: p.payload.engineerId || null,
    });
    for (const recipientId of ids) rows.push({ dedupeKey: `${p.dedupeKey}:${recipientId}`, planned: p, recipientId });
  }
  const existing = await prisma.reminderEvent.findMany({ where: { status: { in: ["SHADOW", "PENDING", "SENT", "ACKED", "SNOOZED"] } }, select: { dedupeKey: true, status: true, sourceId: true } });
  const rec = reconcile(existing.filter((e) => scanned.has(e.sourceId)), rows.map((r) => ({ dedupeKey: r.dedupeKey })), mode);
  const status = statusForNew(mode);
  for (const row of rows) {
    if (!rec.create.includes(row.dedupeKey)) continue;
    await prisma.reminderEvent.create({
      data: {
        ruleId: row.planned.ruleId, sourceModel: row.planned.sourceModel, sourceId: row.planned.sourceId, dedupeKey: row.dedupeKey,
        status, recipientId: row.recipientId, recipientRole: row.planned.recipientRole, escalationLevel: row.planned.level,
        dueAt: new Date(row.planned.dueAt), payload: row.planned.payload as Prisma.InputJsonValue, templateKey: row.planned.templateKey, ref: row.planned.ref,
      },
    });
  }
  if (rec.resolve.length) await prisma.reminderEvent.updateMany({ where: { dedupeKey: { in: rec.resolve } }, data: { status: "RESOLVED", resolution: "AUTO_CANCELLED", resolvedAt: now } });
  if (mode !== "on") return;
  const due = await prisma.reminderEvent.findMany({ where: { status: "PENDING", dueAt: { lte: now } }, take: 200 });
  for (const e of due) {
    await prisma.notificationOutbox.create({ data: { eventId: e.id, userId: e.recipientId ?? "", channel: "IN", status: "SENT", attempts: 1, sentAt: now } });
    await prisma.reminderEvent.update({ where: { id: e.id }, data: { status: "SENT", sentAt: now } });
  }
}

export async function loopTick(now = new Date()): Promise<{ mode: string; skipped?: string; planned?: number }> {
  const mode = loopEngineMode();
  if (mode === "off") return { mode, skipped: "off" };
  const mins = bkkMinutes(now);
  const inWindow = mins >= 7 * 60 && mins < 19 * 60;
  if (!inWindow && now.getTime() - lastOffHours < 55 * 60 * 1000) return { mode, skipped: "hourly" };
  if (!inWindow) lastOffHours = now.getTime();
  const holder = `loop-${process.pid}`;
  if (!(await claim(holder))) return { mode, skipped: "lock" };
  await seed();
  const config = await readStoredConfig();
  const { world: w, scanned } = await loadWorld(now, config);
  const planned = planReminders(w);
  const staff = (await prisma.employee.findMany({ where: { active: true }, select: { id: true, role: true, duties: true, managerId: true } })) as StaffRow[];
  await persist(planned, staff, mode === "on" ? "on" : "shadow", scanned, now);
  return { mode, planned: planned.length };
}
