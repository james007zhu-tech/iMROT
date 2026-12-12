import { describe, expect, it } from "vitest";
import { addWorkdays, atBkk, bkkDate, workdaysBetween } from "./calendar";
import { collectionSchedule, collectionStatus, planCollection, suggestedDue, applyReceipt } from "./collection";
import { readConfig } from "./config";
import { acceptSummary, channelText, digestHasRawDetail, digestShouldSend, reviewInDigest, type DigestModel } from "./digest";
import { afterGoLive, batchGroups, cancelOnClose, claimLease, dueInstant, noteAttempt, reconcile, suppressLegacy } from "./engine";
import { classifyReply, guardDraft, promiseWriteBlock, rejectReasonOk, REJECT_REASON } from "./guards";
import { loopEngineMode, portalLoopStatus } from "./mode";
import {
  compSendBlock, contactBlock, creditHoldBlock, decideBlock, decisionErrors, deferBlock, evidenceGaps, isWritten, laborAdjust,
  lostGaps, outsourceBlock, quoteSendBlock, repairCloseBlock, reworkFailBlock, reworkInvoiceBlock, rfqDeadlineBlock,
  runningConfirmed, scrapBlock, snoozeBlock, suggestPrice, talentPoolBlock, tryClose, wonOpensSalesOrder,
} from "./machines";
import { planReminders, world } from "./plan";
import { costActions, judgeCost, planQuotes } from "./quotes";
import { planRecruit, recruitVisible, retentionUntil } from "./recruit";
import { planRepair, warrantyStart } from "./repair";
import { defaultRfqDeadline, planSupply, rfqCloseable } from "./supply";
import type { CostEventFact, InvoiceFact } from "./types";

const H = ["2026-12-31", "2027-01-01"];
const opts = { holidays: H, workweek: [1, 2, 3, 4, 5], workStart: "08:30", workEnd: "17:30" };
const cfg = readConfig();

function inv(p: Partial<InvoiceFact> & { id: string; dueAt?: string | null }): InvoiceFact {
  return {
    no: p.no ?? p.id, orderId: "o", orderNo: "QT1", customerName: "Acme", issuedAt: "2027-01-05",
    paymentTermDays: 30, amountDue: 1000, paidAmount: 0, whtAmount: 0, deliverySigned: true, hasAcceptance: true, customerRef: "PO-1",
    ...p,
  };
}

describe("calendar A4", () => {
  it("three workdays skip the new-year holidays and the weekend, and the walk is reversible", () => {
    expect(addWorkdays("2026-12-29", 3, opts)).toBe("2027-01-05");
    expect(workdaysBetween("2026-12-29", "2027-01-05", opts)).toBe(3);
    expect(addWorkdays(addWorkdays("2026-12-29", 3, opts), -3, opts)).toBe("2026-12-29");
  });
});

describe("gates", () => {
  it("A2 close lists what is missing, then cancels open reminders", () => {
    const denied = tryClose("COLLECTION", "PAID", []);
    expect(denied.ok).toBe(false);
    if (!denied.ok) expect(denied.code).toBe("LOOP_EVIDENCE_MISSING");
    const ok = tryClose("COLLECTION", "PAID", [{ type: "INVOICE_MATCH" }, { type: "BANK_TXN" }]);
    expect(ok.ok).toBe(true);
    const left = cancelOnClose([{ loopId: "L", status: "PENDING" }, { loopId: "L", status: "RESOLVED" }], ["L"]);
    expect(left.map((e) => e.status)).toEqual(["CANCELLED", "RESOLVED"]);
  });

  it("A3 a phone note is not written; an email with a file is", () => {
    expect(isWritten({ type: "OUTBOUND_MSG", channel: "PHONE" })).toBe(false);
    expect(isWritten({ type: "VERBAL", channel: "VERBAL" })).toBe(false);
    expect(evidenceGaps(["WRITTEN:OUTBOUND_MSG"], [{ type: "OUTBOUND_MSG", channel: "PHONE" }])).toEqual(["WRITTEN:OUTBOUND_MSG"]);
    expect(evidenceGaps(["WRITTEN:OUTBOUND_MSG"], [{ type: "OUTBOUND_MSG", channel: "EMAIL", attachmentRef: "a.pdf", source: "USER" }])).toEqual([]);
  });

  it("A5 each decision field has its own code", () => {
    expect(decisionErrors({ options: [{ key: "A" }], recommendedOption: "A", nextChaseAt: "2027-01-06" })).toContain("DECISION_OPTIONS_MIN2");
    expect(decisionErrors({ options: [{ key: "A" }, { key: "B" }], recommendedOption: "", nextChaseAt: "2027-01-06" })).toContain("DECISION_RECOMMENDATION_REQUIRED");
    expect(decisionErrors({ options: [{ key: "A" }, { key: "B" }], recommendedOption: "A", nextChaseAt: null })).toContain("DECISION_CHASE_REQUIRED");
  });

  it("A10 moving a date needs a reason and a new date", () => {
    expect(snoozeBlock("", "2027-01-08")).toBe("LOOP_REASON_REQUIRED");
    expect(snoozeBlock("customer travelling", "")).toBe("LOOP_NEXT_ACTION_REQUIRED");
    expect(snoozeBlock("customer travelling", "2027-01-08")).toBeNull();
  });

  it("B1 every quote needs the MD, including one above the floor", () => {
    expect(quoteSendBlock({ quoteApprovedAt: null, marginApproval: "NOT_NEEDED" }, true)).toBe("QUOTE_NOT_APPROVED");
    expect(quoteSendBlock({ quoteApprovedAt: "2027-01-06", marginApproval: "NOT_NEEDED" }, true)).toBeNull();
    expect(quoteSendBlock({ quoteApprovedAt: "2027-01-06", marginApproval: "PENDING" }, true)).toBe("QUOTE_NOT_APPROVED");
  });

  it("B2 a lost quote needs a reason and a date", () => {
    expect(lostGaps("", "2027-01-06")).toContain("LOST_REASON");
    expect(lostGaps("PRICE", "")).toContain("LOST_DATE");
    expect(lostGaps("PRICE", "2027-01-06")).toEqual([]);
  });

  it("B3 winning a quote opens the sales-order loop", () => {
    expect(wonOpensSalesOrder("CUST_QUOTE", "WON")).toBe(true);
    expect(wonOpensSalesOrder("CUST_QUOTE", "LOST")).toBe(false);
  });
});

describe("engine", () => {
  it("A1 a loop with nobody or no date raises G1, and filling both clears it", () => {
    const now = atBkk("2027-01-06", "10:00");
    const open = planReminders(world(now, { loops: [{ id: "l", type: "REPAIR", status: "OPENED", sourceModel: "ServiceOrder", sourceId: "s", ownerId: null, nextActionDueAt: null, openedAt: "2027-01-06", version: 1 }] }));
    expect(open.some((p) => p.ruleId === "G1")).toBe(true);
    const filled = planReminders(world(now, { loops: [{ id: "l", type: "REPAIR", status: "OPENED", sourceModel: "ServiceOrder", sourceId: "s", ownerId: "e", nextActionDueAt: "2027-01-20", openedAt: "2027-01-06", version: 1 }] }));
    expect(filled.some((p) => p.ruleId === "G1")).toBe(false);
  });

  it("A6 the event path and the sweep share one dedupe key", () => {
    const planned = [{ dedupeKey: "COL-N1:i:2027-01-15:L0" }, { dedupeKey: "COL-N1:i:2027-01-15:L0" }];
    const first = reconcile([], [planned[0]], "shadow");
    const second = reconcile([{ dedupeKey: planned[0].dedupeKey, status: "SHADOW" }], planned, "shadow");
    expect(first.create).toHaveLength(1);
    expect(second.create).toHaveLength(0);
  });

  it("A7 only the lease holder runs, and a repeat is the same result", () => {
    const a = claimLease([], "scan", "i1", 0, 90_000);
    const b = claimLease(a.rows, "scan", "i2", 1_000, 90_000);
    expect(a.ok).toBe(true);
    expect(b.ok).toBe(false);
    const again = claimLease(a.rows, "scan", "i1", 2_000, 90_000);
    expect(again.ok).toBe(true);
    expect(claimLease(a.rows, "scan", "i2", 90_001, 90_000).ok).toBe(true);
  });

  it("A8 quiet hours, including an urgent item when off-hours push is off, wait for 08:30", () => {
    const sat = atBkk("2027-01-02", "21:00");
    const due = dueInstant(sat, true, cfg, H);
    expect(bkkDate(due)).toBe("2027-01-04");
    expect(due.toISOString()).toBe(atBkk("2027-01-04", "08:30").toISOString());
  });

  it("A9 five reminders in one slot become one list", () => {
    const due = atBkk("2027-01-06", "13:30").toISOString();
    const items = [1, 2, 3, 4, 5].map((n) => ({ id: String(n), recipientId: "e", dueAt: due }));
    const groups = batchGroups(items, cfg);
    expect(groups).toHaveLength(1);
    expect(groups[0].ids).toHaveLength(5);
  });

  it("A11 shadow rows are not promoted when the switch turns on", () => {
    const existing = [{ dedupeKey: "G1:s:owner-due:L0", status: "SHADOW" }];
    expect(afterGoLive(existing)[0].status).toBe("SHADOW");
    expect(reconcile(existing, [{ dedupeKey: existing[0].dedupeKey }], "on").create).toEqual([]);
  });

  it("A12 a channel that fails three times is FAILED and the in-app item stays", () => {
    let n = noteAttempt(0, false);
    n = noteAttempt(n.attempts, false);
    n = noteAttempt(n.attempts, false);
    expect(n.status).toBe("FAILED");
    expect(n.inAppKept).toBe(true);
    expect(noteAttempt(0, true).status).toBe("SENT");
  });

  it("A13 without a model the template stands, and a model that invents a number is dropped", () => {
    expect(acceptSummary("decisions 2", null, [2])).toBe("decisions 2");
    expect(acceptSummary("decisions 2", "please see 9 items", [2])).toBe("decisions 2");
    expect(acceptSummary("decisions 2", "two decisions waiting", [2])).toBe("two decisions waiting");
  });

  it("A14 the portal is refused", () => {
    expect(portalLoopStatus("portal")).toBe(403);
    expect(portalLoopStatus("none")).toBe(403);
    expect(portalLoopStatus("staff")).toBe(200);
  });

  it("X1 the old bell and the new rule do not both ring once live", () => {
    const legacy = [{ kind: "quoteWaiting", ref: "QT1" }, { kind: "staffBirthday", ref: "ETH1" }];
    const loop = [{ ruleId: "Q3", ref: "QT1" }];
    expect(suppressLegacy(legacy, loop, "shadow")).toHaveLength(2);
    const live = suppressLegacy(legacy, loop, "on");
    expect(live.map((n) => n.kind)).toEqual(["staffBirthday"]);
  });

  it("the default mode is shadow", () => {
    expect(loopEngineMode(undefined)).toBe("shadow");
    expect(loopEngineMode("on")).toBe("on");
    expect(loopEngineMode("nope")).toBe("shadow");
  });
});

describe("decisions and digest", () => {
  it("H1 the chase goes to the person who asked, not to the MD", () => {
    const now = atBkk("2027-01-08", "09:00");
    const planned = planReminders(world(now, { decisions: [{ id: "d", requesterId: "sales", status: "OPEN", nextChaseAt: "2027-01-08", recommendedOption: "A", question: "Hold credit?" }] }));
    const chase = planned.find((p) => p.ruleId === "D2");
    expect(chase?.recipientRole).toBe("REQUESTER");
    expect(planned.filter((p) => p.ruleId === "D2").every((p) => p.recipientRole !== "DONGSHENG")).toBe(true);
  });

  it("H2 only the MD decides, and the asker is told", () => {
    expect(decideBlock(false)).toBe("DECISION_MD_ONLY");
    expect(decideBlock(true)).toBeNull();
    const planned = planReminders(world(atBkk("2027-01-08", "09:00"), { decisions: [{ id: "d", requesterId: "sales", status: "DECIDED", decidedOption: "A", sourceId: "QT1" }] }));
    expect(planned.find((p) => p.ruleId === "D3")?.recipientRole).toBe("REQUESTER");
  });

  it("DG1 a workday at 08:30 sends one note, a holiday sends none, and the text has no amounts", () => {
    expect(digestShouldSend(atBkk("2027-01-01", "09:00"), null, opts, "08:30").send).toBe(false);
    const back = digestShouldSend(atBkk("2027-01-04", "08:30"), "2026-12-30", opts, "08:30");
    expect(back.send).toBe(true);
    expect(back.merged).toBe(true);
    expect(digestShouldSend(atBkk("2027-01-06", "08:00"), null, opts, "08:30").send).toBe(false);
    const model: DigestModel = { date: "2027-01-04", decisions: [{ id: "d", question: "Hold the account?", options: "A,B", recommended: "A" }], exceptions: 1, overdue30: 2, overdue60: 0, reworkOpen: 0, closedYesterday: 3, review: false };
    const text = channelText(model);
    expect(digestHasRawDetail(text)).toBe(false);
    expect(text).not.toContain("THB");
    expect(reviewInDigest("2027-01-05", opts)).toBe(true);
    expect(reviewInDigest("2027-01-04", opts)).toBe(false);
  });
});

describe("collection", () => {
  it("F1 N1 is three workdays before a Friday due date, and N4 waits for Monday saying 31 days", () => {
    const sch = collectionSchedule("2027-01-15", cfg, H);
    expect(sch.n1).toBe("2027-01-12");
    expect(sch.n2).toBe("2027-01-15");
    expect(sch.n3).toBe("2027-01-22");
    expect(sch.n4).toBe("2027-02-14");
    expect(sch.n4Send).toBe("2027-02-15");
    expect(sch.n4Days).toBe(31);
    expect(sch.n5).toBe("2027-03-16");
    const onN1 = planCollection(world(atBkk("2027-01-12", "09:00"), { invoices: [inv({ id: "i", dueAt: "2027-01-15" })] }));
    expect(onN1.some((p) => p.ruleId === "COL-N1")).toBe(true);
    const onN4 = planCollection(world(atBkk("2027-02-14", "10:00"), { invoices: [inv({ id: "i", dueAt: "2027-01-15" })] }));
    const n4 = onN4.find((p) => p.ruleId === "COL-N4");
    expect(n4?.payload.days).toBe("31");
    expect(bkkDate(new Date(n4!.dueAt))).toBe("2027-02-15");
  });

  it("F2 a due invoice with no promised date raises N2b, and a promise clears it", () => {
    const open = planCollection(world(atBkk("2027-01-18", "09:00"), { invoices: [inv({ id: "i", dueAt: "2027-01-15" })] }));
    expect(open.some((p) => p.ruleId === "COL-N2b")).toBe(true);
    const promised = planCollection(world(atBkk("2027-01-18", "09:00"), { invoices: [inv({ id: "i", dueAt: "2027-01-15", promisedPayDate: "2027-01-25" })] }));
    expect(promised.some((p) => p.ruleId === "COL-N2b")).toBe(false);
  });

  it("F3 day 7 lists the missing delivery, acceptance and customer reference", () => {
    const rows = planCollection(world(atBkk("2027-01-22", "09:00"), { invoices: [inv({ id: "i", dueAt: "2027-01-15", deliverySigned: false, hasAcceptance: false, customerRef: "" })] }));
    const n3 = rows.find((p) => p.ruleId === "COL-N3");
    expect(n3?.payload.missing_docs).toContain("DN_UNSIGNED");
    expect(n3?.payload.missing_docs).toContain("NO_ACCEPTANCE");
    expect(n3?.payload.missing_docs).toContain("NO_CUSTOMER_REF");
  });

  it("F4 credit hold is written only from the MD's option B", () => {
    expect(creditHoldBlock(null)).toBe("CREDIT_HOLD_NEEDS_DECISION");
    expect(creditHoldBlock({ status: "OPEN", optionKey: "B" })).toBe("CREDIT_HOLD_NEEDS_DECISION");
    expect(creditHoldBlock({ status: "DECIDED", optionKey: "A" })).toBe("CREDIT_HOLD_NEEDS_DECISION");
    expect(creditHoldBlock({ status: "DECIDED", optionKey: "B" })).toBeNull();
  });

  it("F5 a full receipt with a bank reference closes; a part payment keeps the same anchor", () => {
    const i = inv({ id: "i", dueAt: "2027-01-15" });
    const part = applyReceipt(i, 400, "BNK1");
    expect(part.paid).toBe(false);
    expect(part.anchor).toBe("2027-01-15");
    const full = applyReceipt(i, 1000, "BNK1");
    expect(full.paid).toBe(true);
    expect(full.bank).toBe(true);
    expect(tryClose("COLLECTION", "PAID", [{ type: "INVOICE_MATCH", source: "SYSTEM" }, { type: "BANK_TXN", source: "SYSTEM" }]).ok).toBe(true);
  });

  it("F6 'still in process' is not a promise date", () => {
    expect(classifyReply("在走流程")).toBe("NON_PROMISE");
    expect(promiseWriteBlock("在走流程")).toBe("COL_REPLY_NOT_PROMISE");
    expect(classifyReply("we will pay 2027-02-01")).toBe("PROMISE_DATE");
    const rows = planCollection(world(atBkk("2027-01-16", "09:00"), { invoices: [inv({ id: "i", dueAt: "2027-01-20", pastedReply: "再看看" })] }));
    expect(rows.some((p) => p.ruleId === "COL-X")).toBe(true);
  });

  it("F7 a missing due date suggests issued plus the customer's term", () => {
    expect(suggestedDue("2027-01-05", 30)).toBe("2027-02-04");
    const rows = planCollection(world(atBkk("2027-01-05", "18:00"), { invoices: [inv({ id: "i", dueAt: null })] }));
    const n = rows.find((p) => p.ruleId === "COL-N0b");
    expect(n?.payload.suggest).toBe("2027-02-04");
  });

  it("F8 a lapsed promise is chased and the status is overdue again", () => {
    const i = inv({ id: "i", dueAt: "2027-01-15", promisedPayDate: "2027-01-20" });
    expect(collectionStatus(i, "2027-01-21", cfg).startsWith("OVERDUE")).toBe(true);
    const rows = planCollection(world(atBkk("2027-01-21", "09:00"), { invoices: [i] }));
    expect(rows.some((p) => p.ruleId === "COL-P")).toBe(true);
  });

  it("F9 collection stays quiet while the money switch is off", () => {
    const rows = planCollection(world(atBkk("2027-01-22", "09:00"), { closureOn: false, invoices: [inv({ id: "i", dueAt: "2027-01-15" })] }));
    expect(rows).toEqual([]);
  });
});

describe("quotes", () => {
  it("B4 warns the workday before the customer's deadline and escalates after that day ends", () => {
    const order = { id: "o", no: "QT1", status: "DRAFTING", customerName: "Acme", poPlaced: false, followups: 0, hasReply: false, customerQuoteDeadline: "2027-01-06" };
    const before = planQuotes(world(atBkk("2027-01-05", "16:00"), { orders: [order] }));
    expect(before.some((p) => p.ruleId === "Q1")).toBe(true);
    const after = planQuotes(world(atBkk("2027-01-06", "18:00"), { orders: [order] }));
    expect(after.some((p) => p.ruleId === "Q6")).toBe(true);
  });

  it("B5 a sent quote with no MD record is an exception", () => {
    const rows = planQuotes(world(atBkk("2027-01-06", "10:00"), { orders: [{ id: "o", no: "QT9", status: "QUOTE_PENDING", customerName: "Acme", poPlaced: false, followups: 0, hasReply: false, quoteSentAt: "2027-01-06", quoteApprovedAt: null }] }));
    expect(rows.some((p) => p.ruleId === "V-1" && p.urgent)).toBe(true);
  });

  const ev = (p: Partial<CostEventFact>): CostEventFact => ({
    id: "e", orderId: "o", orderNo: "QT1", customerName: "Acme", quoteVersion: 1, changeType: "COST_UP",
    oldCost: 100, newCost: 106, oldPrice: 200, newMargin: 0.47, poPlaced: false, detectedAt: atBkk("2027-01-04", "08:30").toISOString(), noticed: false, ...p,
  });

  it("E1 a 6% rise opens one decision with a price that keeps the margin", () => {
    const j = judgeCost(ev({}), cfg, "2027-01-06", 0.5);
    expect(j.open).toBe(true);
    expect(suggestPrice(100, 106, 200, "KEEP_MARGIN_PCT")).toBe(212);
  });

  it("E2 a 3% rise under the floor is only a log", () => {
    const j = judgeCost(ev({ newCost: 103, newMargin: 0.55 }), cfg, "2027-01-06", 0.5);
    expect(j.open).toBe(false);
    expect(j.logOnly).toBe(true);
  });

  it("E3 an unchanged cost that breaks the floor still opens a decision", () => {
    expect(judgeCost(ev({ newCost: 100, newMargin: 0.4 }), cfg, "2027-01-06", 0.5).open).toBe(true);
  });

  it("E4 a quote with a PO, or one that has expired, is not repriced", () => {
    expect(judgeCost(ev({ poPlaced: true }), cfg, "2027-01-06", 0.5).open).toBe(false);
    expect(judgeCost(ev({ validUntil: "2027-01-01" }), cfg, "2027-01-06", 0.5).skip).toBe(true);
  });

  it("E5 a revised quote cannot go out before the MD, and the suggestion is a new version", () => {
    expect(quoteSendBlock({ quoteApprovedAt: null }, true)).toBe("QUOTE_NOT_APPROVED");
    expect(suggestPrice(100, 106, 200, "KEEP_MARGIN_PCT")).toBe(212);
  });

  it("E6 a longer lead time nudges after four work hours and reaches the MD after one workday", () => {
    const detected = atBkk("2027-01-04", "08:30").toISOString();
    const early = planQuotes(world(atBkk("2027-01-04", "12:30"), { costEvents: [ev({ id: "e", changeType: "LEAD_TIME_LONGER", detectedAt: detected })] }));
    expect(early.some((p) => p.ruleId === "QC-L" && p.recipientRole === "SALES")).toBe(true);
    const late = planQuotes(world(atBkk("2027-01-05", "08:30"), { costEvents: [ev({ id: "e", changeType: "LEAD_TIME_LONGER", detectedAt: detected })] }));
    expect(late.some((p) => p.ruleId === "QC-L" && p.urgent && p.recipientRole === "DONGSHENG")).toBe(true);
  });

  it("E7 extra hours need a written consent from before the work; less hours reduce the bill", () => {
    expect(laborAdjust(8, 10, false).code).toBe("LABOR_SURCHARGE_NO_PRIOR_CONSENT");
    expect(laborAdjust(8, 10, true).code).toBeUndefined();
    expect(laborAdjust(8, 6, false).adjust).toBe("DOWN");
  });

  it("E8 one decision per quote, and the same type updates", () => {
    const a = ev({ id: "a", orderId: "o1", orderNo: "QT1" });
    const b = ev({ id: "b", orderId: "o2", orderNo: "QT2" });
    const first = costActions([a, b], cfg, "2027-01-06", [], 0.5);
    expect(first.create).toHaveLength(2);
    const second = costActions([a], cfg, "2027-01-06", [{ orderId: "o1", quoteVersion: 1, changeType: "COST_UP" }], 0.5);
    expect(second.create).toHaveLength(0);
    expect(second.update).toHaveLength(1);
  });

  it("E9 the same cost event twice is one reminder", () => {
    const e = ev({});
    const rows = planReminders(world(atBkk("2027-01-06", "09:00"), { costEvents: [e, { ...e }] }));
    expect(rows.filter((p) => p.ruleId === "M3")).toHaveLength(1);
  });
});

describe("repair and rework", () => {
  it("D1 subcontract needs a handover and a carrier", () => {
    expect(outsourceBlock({ handoverAt: null, carrier: "K" })).toBe("REPAIR_HANDOVER_INCOMPLETE");
    expect(outsourceBlock({ handoverAt: "2027-01-06", carrier: null })).toBe("REPAIR_HANDOVER_INCOMPLETE");
    expect(outsourceBlock({ handoverAt: "2027-01-06", carrier: "K" })).toBeNull();
  });

  it("D2 warranty starts when the machine is back", () => {
    expect(warrantyStart("2027-01-10T09:00:00Z")).toBe("2027-01-10");
  });

  it("D3 scrap needs the customer's written authorisation", () => {
    expect(scrapBlock([])).toBe("SCRAP_NOT_AUTHORIZED");
    expect(scrapBlock([{ type: "INBOUND_REPLY", channel: "PHONE", replyOutcome: "AUTHORIZE_SCRAP" }])).toBe("SCRAP_NOT_AUTHORIZED");
    expect(scrapBlock([{ type: "INBOUND_REPLY", channel: "EMAIL", attachmentRef: "ok.pdf", source: "USER", replyOutcome: "AUTHORIZE_SCRAP" }])).toBeNull();
  });

  it("D4 a rework is not invoiced, and it does not close without the report and the standard", () => {
    expect(reworkInvoiceBlock(true)).toBe("REWORK_NOT_BILLABLE");
    const gaps = tryClose("REWORK", "DONE", []);
    expect(gaps.ok).toBe(false);
  });

  it("D5 compensation cannot be sent before the MD decides", () => {
    expect(compSendBlock(false)).toBe("COMP_NOT_APPROVED");
    expect(compSendBlock(true)).toBeNull();
  });

  it("D6 returning a machine with no test record tells the engineer", () => {
    const rows = planRepair(world(atBkk("2027-01-06", "10:00"), { repairs: [{ id: "r", no: "QT1", status: "RETURNED", outsourced: false, hasTestRecord: false, runningConfirmed: false, runningReplyOther: false, invoiced: false, collectionOpen: false, paid: false }] }));
    expect(rows.some((p) => p.ruleId === "V-2")).toBe(true);
  });

  it("D7 three quiet workdays on a subcontract raise R2, and a new milestone clears it", () => {
    const quiet = planRepair(world(atBkk("2027-01-11", "10:00"), { repairs: [{ id: "r", no: "QT1", status: "OUTSOURCED", outsourced: true, handoverAt: "2027-01-06", lastVendorUpdate: "2027-01-06", hasTestRecord: false, runningConfirmed: false, runningReplyOther: false, invoiced: false, collectionOpen: false, paid: false }] }));
    expect(quiet.some((p) => p.ruleId === "R2")).toBe(true);
    const moved = planRepair(world(atBkk("2027-01-08", "10:00"), { repairs: [{ id: "r", no: "QT1", status: "OUTSOURCED", outsourced: true, handoverAt: "2027-01-06", lastVendorUpdate: "2027-01-08", hasTestRecord: false, runningConfirmed: false, runningReplyOther: false, invoiced: false, collectionOpen: false, paid: false }] }));
    expect(moved.some((p) => p.ruleId === "R2")).toBe(false);
  });

  it("D8 'let me see' is not a running confirmation", () => {
    expect(runningConfirmed([{ type: "INBOUND_REPLY", channel: "EMAIL", attachmentRef: "a", source: "USER", replyOutcome: "OTHER" }])).toBe(false);
    expect(runningConfirmed([{ type: "INBOUND_REPLY", channel: "LINE", attachmentRef: "a", source: "USER", replyOutcome: "RUNNING_OK" }])).toBe(true);
  });

  it("D9 a hold with collection still open can close the repair; a closed collection cannot", () => {
    const base = { hasTest: true, returned: true, running: false, invoiced: true, paid: false };
    expect(repairCloseBlock({ ...base, arHoldReason: "月结", collectionOpen: true }, true)).toBeNull();
    expect(repairCloseBlock({ ...base, arHoldReason: "月结", collectionOpen: false }, true)).toBe("LOOP_EVIDENCE_MISSING");
    expect(repairCloseBlock({ ...base, arHoldReason: null, collectionOpen: false }, true)).toBe("LOOP_EVIDENCE_MISSING");
  });

  it("D10 apology by the end of the day, and a missed commitment goes straight to the MD", () => {
    const rework = { id: "k", no: "QT1", openedAt: "2027-01-06", apologized: false, commitTold: false, done: false, rcaClosed: false, rcaSop: false, rcaAck: false, failed: false, hasDecision: false, compApproved: false };
    expect(planRepair(world(atBkk("2027-01-06", "10:00"), { reworks: [rework] })).some((p) => p.ruleId === "W1")).toBe(false);
    expect(planRepair(world(atBkk("2027-01-06", "18:00"), { reworks: [rework] })).some((p) => p.ruleId === "W1")).toBe(true);
    const late = planRepair(world(atBkk("2027-01-12", "09:00"), { reworks: [{ ...rework, apologized: true, commitDueAt: "2027-01-08" }] }));
    expect(late.some((p) => p.ruleId === "W4" && p.urgent)).toBe(true);
  });

  it("D11 compensation cannot be marked approved without a decision", () => {
    expect(reworkFailBlock("COMP_APPROVED", false)).toBe("COMP_NOT_APPROVED");
    expect(reworkFailBlock("COMP_APPROVED", true)).toBeNull();
  });
});

describe("supply, purchase, statements", () => {
  it("C1 catalog is two workdays, non-standard is five, across a weekend", () => {
    expect(defaultRfqDeadline("2027-01-08", "CATALOG", cfg, H)).toBe("2027-01-12");
    expect(defaultRfqDeadline("2026-12-29", "NON_STANDARD", cfg, H)).toBe("2027-01-07");
  });

  it("C2 the supplier's deadline has to be before the customer's", () => {
    expect(rfqDeadlineBlock("2027-01-10", "2027-01-10")).toBe("RFQ_DEADLINE_AFTER_CUSTOMER");
    expect(rfqDeadlineBlock("2027-01-08", "2027-01-10")).toBeNull();
  });

  it("C3 an overdue invite is reminded until the written notice and the ledger exist", () => {
    const rows = planSupply(world(atBkk("2027-01-12", "10:00"), { invites: [{ id: "r", supplierName: "S1", rfqType: "CATALOG", responseDeadline: "2027-01-08", status: "OVERDUE_PENDING_NOTICE", quoted: false, notified: false, ledgerNote: false }] }));
    expect(rows.some((p) => p.ruleId === "S2")).toBe(true);
    const closed = tryClose("SUP_RFQ", "OVERDUE_NO_QUOTE", [
      { type: "OUTBOUND_MSG", channel: "EMAIL", attachmentRef: "n.pdf", source: "USER" },
      { type: "LEDGER_NO_QUOTE" },
    ]);
    expect(closed.ok).toBe(true);
    const early = tryClose("SUP_RFQ", "OVERDUE_NO_QUOTE", []);
    expect(early.ok).toBe(false);
  });

  it("C4 the lost-supplier draft blocks the other name, a price, the customer and a squeeze", () => {
    const ctx = { kind: "LOST_SUPPLIER" as const, selfName: "Us", otherNames: ["Alpha", "Beta"], customerNames: ["Acme"], pressure: cfg.guardPressure };
    expect(guardDraft("please see Beta", ctx)).toMatch(/^DRAFT_GUARD_HIT:SUPPLIER/);
    expect(guardDraft("your price THB 1,200", ctx)).toMatch(/^DRAFT_GUARD_HIT:PRICE/);
    expect(guardDraft("for Acme", ctx)).toMatch(/^DRAFT_GUARD_HIT:CUSTOMER/);
    expect(guardDraft("别家更便宜", ctx)).toMatch(/^DRAFT_GUARD_HIT:PRESSURE/);
    expect(guardDraft("thank you, not this time", ctx)).toBeNull();
  });

  it("C5 a deferred invite needs the date we will answer", () => {
    expect(deferBlock(null)).toBe("RFQ_NEXT_REPLY_REQUIRED");
    expect(deferBlock("2027-01-20")).toBeNull();
  });

  it("C6 a quote after the round was closed tells purchasing", () => {
    const rows = planSupply(world(atBkk("2027-01-20", "10:00"), { supplierQuotes: [{ id: "q", supplierName: "S1", inviteStatus: "OVERDUE_NO_QUOTE" }] }));
    expect(rows.some((p) => p.ruleId === "V-3")).toBe(true);
  });

  it("C7 every invited supplier needs a result", () => {
    expect(rfqCloseable([{ status: "ADOPTED" }, { status: "OVERDUE_NO_QUOTE" }])).toBe(true);
    expect(rfqCloseable([{ status: "ADOPTED" }, { status: "SENT" }])).toBe(false);
  });

  it("P1 a PO with no written confirmation after one workday is chased", () => {
    const rows = planSupply(world(atBkk("2027-01-07", "10:00"), { purchaseOrders: [{ id: "p", no: "PO1", status: "SENT", sentAt: "2027-01-06", confirmed: false, stocked: false, newDateEvidence: false }] }));
    expect(rows.some((p) => p.ruleId === "P1")).toBe(true);
  });

  it("P3 goods that arrived and are not stocked after one workday tell the warehouse", () => {
    const rows = planSupply(world(atBkk("2027-01-07", "10:00"), { purchaseOrders: [{ id: "p", no: "PO1", status: "PARTIAL", arrivedAt: "2027-01-06", stocked: false, confirmed: true, newDateEvidence: false }] }));
    expect(rows.some((p) => p.ruleId === "P3" && p.recipientRole === "WAREHOUSE")).toBe(true);
  });

  it("O1 O2 O3 delivery, signature and acceptance each have their own reminder, and a spoken 'got it' is not acceptance", () => {
    const base = { id: "o", no: "QT1", status: "IN_PROGRESS", customerName: "Acme", poPlaced: true, followups: 0, hasReply: false };
    expect(planSupply(world(atBkk("2027-01-08", "10:00"), { orders: [{ ...base, agreedDeliveryDate: "2027-01-12" }] })).some((p) => p.ruleId === "O1")).toBe(true);
    expect(planSupply(world(atBkk("2027-01-13", "10:00"), { orders: [{ ...base, shippedAt: "2027-01-08" }] })).some((p) => p.ruleId === "O2")).toBe(true);
    expect(planSupply(world(atBkk("2027-01-13", "10:00"), { orders: [{ ...base, signedAt: "2027-01-08" }] })).some((p) => p.ruleId === "O3")).toBe(true);
    expect(isWritten({ type: "INBOUND_REPLY", channel: "PHONE", replyOutcome: "ACCEPT" })).toBe(false);
  });

  it("T1 T2 T3 a statement with no reply, an open difference, and a monthly statement not sent", () => {
    const sent = planSupply(world(atBkk("2027-01-13", "10:00"), { statements: [{ id: "s", no: "BL1", party: "Acme", period: "2027-01", sentAt: "2027-01-08", replied: false, monthly: true, periodEnd: "2027-01-31" }] }));
    expect(sent.some((p) => p.ruleId === "T1")).toBe(true);
    const diff = planSupply(world(atBkk("2027-01-13", "10:00"), { diffs: [{ id: "d", statementNo: "BL1", openedAt: "2027-01-08", resolved: false }] }));
    expect(diff.some((p) => p.ruleId === "T2")).toBe(true);
    const late = planSupply(world(atBkk("2027-02-04", "10:00"), { statements: [{ id: "s", no: "BL2", party: "Acme", period: "2027-01", replied: false, monthly: true, periodEnd: "2027-01-31" }] }));
    expect(late.some((p) => p.ruleId === "T3")).toBe(true);
  });
});

describe("recruiting", () => {
  it("G1 a draft with nothing sent cannot be marked contacted", () => {
    expect(contactBlock(false)).toBe("RECRUIT_NOT_SENT");
    expect(contactBlock(true)).toBeNull();
  });

  it("G2 the interview day is chased at the end of the day", () => {
    const c = { id: "c", name: "Nok", status: "INTERVIEW", sent: true, interviewDate: "2027-01-06", outcome: null, confirmed: true, talentPool: false, consent: false, notified: false };
    expect(planRecruit(world(atBkk("2027-01-06", "18:00"), { candidates: [c] })).some((p) => p.ruleId === "H3")).toBe(true);
    expect(planRecruit(world(atBkk("2027-01-06", "10:00"), { candidates: [c] })).some((p) => p.ruleId === "H3")).toBe(false);
  });

  it("G3 the rejection reason is the fixed sentence, and a personal word is blocked", () => {
    expect(rejectReasonOk(REJECT_REASON.zh)).toBe(true);
    expect(rejectReasonOk("too old")).toBe(false);
    expect(guardDraft("the candidate is 年龄 40", { kind: "REJECT_CANDIDATE", personal: cfg.guardPersonal, reasonField: REJECT_REASON.zh })).toMatch(/PERSONAL/);
    const late = planRecruit(world(atBkk("2027-01-08", "10:00"), { candidates: [{ id: "c", name: "Nok", status: "INTERVIEW", sent: true, interviewDate: "2027-01-06", outcome: "ATTENDED", notified: false, confirmed: true, talentPool: false, consent: false }] }));
    expect(late.some((p) => p.ruleId === "H4")).toBe(true);
  });

  it("G4 the pool needs consent, and the retention date is chased", () => {
    expect(talentPoolBlock(false)).toBe("TALENT_POOL_NO_CONSENT");
    expect(retentionUntil("2027-01-06", 12)).toBe("2028-01-06");
    const rows = planRecruit(world(atBkk("2028-01-06", "10:00"), { candidates: [{ id: "c", name: "Nok", status: "POOL", sent: true, confirmed: false, talentPool: true, consent: true, retentionUntil: "2028-01-06", notified: false }] }));
    expect(rows.some((p) => p.ruleId === "H7")).toBe(true);
  });

  it("G5 only the recruiter and the MD see a candidate", () => {
    expect(recruitVisible(false, "SALES", [])).toBe(false);
    expect(recruitVisible(false, "HR", [])).toBe(true);
    expect(recruitVisible(true, "SALES", [])).toBe(true);
    expect(recruitVisible(false, "ENGINEER", ["RECRUITER"])).toBe(true);
  });
});
