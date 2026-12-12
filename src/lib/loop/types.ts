import type { CalendarOpts } from "./calendar";
import type { LoopConfig } from "./config";

export type Severity = "INFO" | "WARN" | "URGENT";

export interface Evidence {
  id?: string;
  loopId?: string;
  sourceId?: string;
  type: string;
  channel?: string;
  occurredAt?: string;
  attachmentRef?: string | null;
  source?: "USER" | "SYSTEM" | "AI_SUGGESTED_CONFIRMED";
  replyOutcome?: string;
  promisedDate?: string | null;
  contentSummary?: string;
}

export interface LoopRow {
  id: string;
  type: string;
  status: string;
  sourceModel: string;
  sourceId: string;
  subKey?: string;
  ownerId?: string | null;
  nextActionDueAt?: string | null;
  waitingOn?: string;
  openedAt: string;
  closedAt?: string | null;
  closeReason?: string | null;
  version: number;
  createdById?: string | null;
  lastActorId?: string | null;
}

export interface DecisionRow {
  id: string;
  loopId?: string | null;
  sourceId?: string | null;
  requesterId: string;
  status: "OPEN" | "DECIDED" | "WITHDRAWN";
  nextChaseAt?: string | null;
  recommendedOption?: string | null;
  decidedOption?: string | null;
  urgency?: "NORMAL" | "URGENT";
  question?: string;
  amountThb?: number | null;
}

export interface Planned {
  ruleId: string;
  dedupeKey: string;
  sourceModel: string;
  sourceId: string;
  loopType: string;
  subKey: string;
  recipientRole: string;
  level: number;
  severity: Severity;
  urgent: boolean;
  templateKey: string;
  payload: Record<string, string>;
  anchor: string;
  /** Business number used to collapse the old bell onto this reminder. */
  ref: string;
  dueAt: string;
}

export interface InvoiceFact {
  id: string;
  no: string;
  orderId: string;
  orderNo: string;
  customerName: string;
  issuedAt: string;
  dueAt?: string | null;
  paymentTermDays: number;
  amountDue: number;
  paidAmount: number;
  whtAmount: number;
  paidAt?: string | null;
  bankRef?: string | null;
  promisedPayDate?: string | null;
  customerRef?: string | null;
  deliverySigned: boolean;
  hasAcceptance: boolean;
  salesId?: string | null;
  /** A pasted customer reply still waiting to be classified. */
  pastedReply?: string | null;
}

export interface OrderFact {
  id: string;
  no: string;
  mode?: string;
  status: string;
  customerName: string;
  salesId?: string | null;
  ownerId?: string | null;
  quoteSentAt?: string | null;
  quoteApprovedAt?: string | null;
  quoteValidUntil?: string | null;
  customerQuoteDeadline?: string | null;
  quoteVersion?: number;
  marginPct?: number | null;
  marginApproval?: string | null;
  poPlaced: boolean;
  followups: number;
  hasReply: boolean;
  agreedDeliveryDate?: string | null;
  shippedAt?: string | null;
  signedAt?: string | null;
  acceptedAt?: string | null;
}

export interface CostEventFact {
  id: string;
  orderId: string;
  orderNo: string;
  customerName: string;
  quoteVersion: number;
  changeType: string;
  oldCost: number;
  newCost: number;
  oldPrice: number;
  newMargin: number;
  poPlaced: boolean;
  validUntil?: string | null;
  detectedAt: string;
  noticed: boolean;
}

export interface RepairFact {
  id: string;
  no: string;
  status: string;
  outsourced: boolean;
  handoverAt?: string | null;
  carrier?: string | null;
  lastVendorUpdate?: string | null;
  expectedBack?: string | null;
  returnedAt?: string | null;
  hasTestRecord: boolean;
  runningConfirmed: boolean;
  runningReplyOther: boolean;
  invoiced: boolean;
  confirmedAt?: string | null;
  arHoldReason?: string | null;
  collectionOpen: boolean;
  paid: boolean;
  engineerId?: string | null;
}

export interface ReworkFact {
  id: string;
  no: string;
  openedAt: string;
  apologized: boolean;
  commitDueAt?: string | null;
  commitTold: boolean;
  done: boolean;
  customerRunningAt?: string | null;
  rcaClosed: boolean;
  rcaSop: boolean;
  rcaAck: boolean;
  failed: boolean;
  hasDecision: boolean;
  compApproved: boolean;
}

export interface RfqFact {
  id: string;
  supplierName: string;
  rfqType: "CATALOG" | "NON_STANDARD";
  sentAt?: string | null;
  responseDeadline?: string | null;
  customerQuoteDeadline?: string | null;
  status: string;
  quoted: boolean;
  decidedAt?: string | null;
  nextReplyAt?: string | null;
  notified: boolean;
  ledgerNote: boolean;
}

export interface PoFact {
  id: string;
  no: string;
  status: string;
  sentAt?: string | null;
  confirmed: boolean;
  expectedAt?: string | null;
  arrivedAt?: string | null;
  stocked: boolean;
  newDateEvidence: boolean;
}

export interface SupInvFact {
  id: string;
  no: string;
  dueDate: string;
  status: string;
  paid: boolean;
}

export interface StatementFact {
  id: string;
  no: string;
  party: string;
  period: string;
  sentAt?: string | null;
  replied: boolean;
  monthly: boolean;
  periodEnd: string;
}

export interface DiffFact {
  id: string;
  statementNo: string;
  openedAt: string;
  resolved: boolean;
}

export interface CandidateFact {
  id: string;
  name: string;
  status: string;
  sent: boolean;
  interviewAt?: string | null;
  confirmed: boolean;
  outcome?: string | null;
  interviewDate?: string | null;
  notified: boolean;
  onboardDate?: string | null;
  arrived?: boolean;
  talentPool: boolean;
  consent: boolean;
  retentionUntil?: string | null;
}

export interface SupplierQuoteFact {
  id: string;
  supplierName: string;
  inviteId?: string | null;
  inviteStatus?: string | null;
}

export interface World {
  now: Date;
  config: LoopConfig;
  holidays: string[];
  closureOn: boolean;
  loops: LoopRow[];
  evidence: Evidence[];
  decisions: DecisionRow[];
  invoices: InvoiceFact[];
  orders: OrderFact[];
  costEvents: CostEventFact[];
  openChanges: { orderId: string; quoteVersion: number; changeType: string }[];
  repairs: RepairFact[];
  reworks: ReworkFact[];
  invites: RfqFact[];
  purchaseOrders: PoFact[];
  supplierInvoices: SupInvFact[];
  statements: StatementFact[];
  diffs: DiffFact[];
  candidates: CandidateFact[];
  supplierQuotes: SupplierQuoteFact[];
  supplierNames: string[];
  customerNames: string[];
}

export function calOf(cfg: { workweek: number[]; workStart: string; workEnd: string }, holidays: string[]): CalendarOpts {
  return { workweek: cfg.workweek, holidays, workStart: cfg.workStart, workEnd: cfg.workEnd };
}
