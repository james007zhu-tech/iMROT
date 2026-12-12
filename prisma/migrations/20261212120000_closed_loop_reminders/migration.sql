-- Closed-loop reminders. Additive only: new tables and nullable / defaulted columns.
-- Apply with `npx prisma migrate deploy` or `npx prisma db push`. Do not run this against production from this change.

ALTER TABLE "Employee" ADD COLUMN IF NOT EXISTS "duties" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[];
ALTER TABLE "Employee" ADD COLUMN IF NOT EXISTS "notifyChannels" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[];

ALTER TABLE "Customer" ADD COLUMN IF NOT EXISTS "creditHold" BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE "Customer" ADD COLUMN IF NOT EXISTS "creditHoldDecisionId" TEXT;

ALTER TABLE "ServiceOrder" ADD COLUMN IF NOT EXISTS "customerQuoteDeadline" TIMESTAMP(3);
ALTER TABLE "ServiceOrder" ADD COLUMN IF NOT EXISTS "quoteValidUntil" TIMESTAMP(3);
ALTER TABLE "ServiceOrder" ADD COLUMN IF NOT EXISTS "quoteVersion" INTEGER NOT NULL DEFAULT 1;
ALTER TABLE "ServiceOrder" ADD COLUMN IF NOT EXISTS "quoteApprovedById" TEXT;
ALTER TABLE "ServiceOrder" ADD COLUMN IF NOT EXISTS "quoteApprovedAt" TIMESTAMP(3);
ALTER TABLE "ServiceOrder" ADD COLUMN IF NOT EXISTS "inspectionFeeAgreed" DECIMAL(18,2);
ALTER TABLE "ServiceOrder" ADD COLUMN IF NOT EXISTS "isRework" BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE "ServiceOrder" ADD COLUMN IF NOT EXISTS "originalOrderId" TEXT;
ALTER TABLE "ServiceOrder" ADD COLUMN IF NOT EXISTS "repairOutcome" TEXT;
ALTER TABLE "ServiceOrder" ADD COLUMN IF NOT EXISTS "returnedToCustomerAt" TIMESTAMP(3);
ALTER TABLE "ServiceOrder" ADD COLUMN IF NOT EXISTS "customerRunningConfirmedAt" TIMESTAMP(3);
ALTER TABLE "ServiceOrder" ADD COLUMN IF NOT EXISTS "arHoldReason" TEXT;
ALTER TABLE "ServiceOrder" ADD COLUMN IF NOT EXISTS "estimatedLaborHours" DECIMAL(10,2);
ALTER TABLE "ServiceOrder" ADD COLUMN IF NOT EXISTS "laborVariance" DECIMAL(10,4);
ALTER TABLE "ServiceOrder" ADD COLUMN IF NOT EXISTS "agreedDeliveryDate" TIMESTAMP(3);
ALTER TABLE "ServiceOrder" ADD COLUMN IF NOT EXISTS "reworkCommitDueAt" TIMESTAMP(3);

ALTER TABLE "QuoteLine" ADD COLUMN IF NOT EXISTS "costSourceType" TEXT;
ALTER TABLE "QuoteLine" ADD COLUMN IF NOT EXISTS "costSourceId" TEXT;
ALTER TABLE "QuoteLine" ADD COLUMN IF NOT EXISTS "unitCostAtQuote" DECIMAL(18,2);
ALTER TABLE "QuoteLine" ADD COLUMN IF NOT EXISTS "marginAtQuote" DECIMAL(8,4);
ALTER TABLE "QuoteLine" ADD COLUMN IF NOT EXISTS "leadTimeAtQuote" INTEGER;
ALTER TABLE "QuoteLine" ADD COLUMN IF NOT EXISTS "estimatedLaborHours" DECIMAL(10,2);

ALTER TABLE "StockMovement" ADD COLUMN IF NOT EXISTS "carrier" TEXT;
ALTER TABLE "PurchaseInquiry" ADD COLUMN IF NOT EXISTS "rfqType" TEXT;
ALTER TABLE "PurchaseOrder" ADD COLUMN IF NOT EXISTS "supplierConfirmedAt" TIMESTAMP(3);
ALTER TABLE "PurchaseOrder" ADD COLUMN IF NOT EXISTS "arrivedAt" TIMESTAMP(3);

ALTER TABLE "Invoice" ADD COLUMN IF NOT EXISTS "promisedPayDate" TIMESTAMP(3);
ALTER TABLE "Invoice" ADD COLUMN IF NOT EXISTS "promisedPayEvidenceId" TEXT;

ALTER TABLE "MonthlyStatement" ADD COLUMN IF NOT EXISTS "confirmStatus" TEXT NOT NULL DEFAULT 'ISSUED';
ALTER TABLE "MonthlyStatement" ADD COLUMN IF NOT EXISTS "sentAt" TIMESTAMP(3);
ALTER TABLE "MonthlyStatement" ADD COLUMN IF NOT EXISTS "sentEvidenceId" TEXT;

ALTER TABLE "Candidate" ADD COLUMN IF NOT EXISTS "talentPool" BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE "Candidate" ADD COLUMN IF NOT EXISTS "consentAt" TIMESTAMP(3);
ALTER TABLE "Candidate" ADD COLUMN IF NOT EXISTS "retentionUntil" TIMESTAMP(3);
ALTER TABLE "Candidate" ADD COLUMN IF NOT EXISTS "contactedAt" TIMESTAMP(3);
ALTER TABLE "Candidate" ADD COLUMN IF NOT EXISTS "onboardDate" TIMESTAMP(3);

ALTER TABLE "CandidateEvent" ADD COLUMN IF NOT EXISTS "outcome" TEXT;
ALTER TABLE "CandidateEvent" ADD COLUMN IF NOT EXISTS "confirmedAt" TIMESTAMP(3);
ALTER TABLE "CandidateEvent" ADD COLUMN IF NOT EXISTS "calendarRef" TEXT;

CREATE TABLE IF NOT EXISTS "Loop" (
  "id" TEXT NOT NULL, "type" TEXT NOT NULL, "entityId" TEXT NOT NULL, "sourceModel" TEXT NOT NULL, "sourceId" TEXT NOT NULL,
  "subKey" TEXT NOT NULL DEFAULT '', "serviceOrderId" TEXT, "customerId" TEXT, "supplierId" TEXT, "assetCodes" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[],
  "status" TEXT NOT NULL, "ownerId" TEXT, "nextAction" TEXT, "nextActionDueAt" TIMESTAMP(3), "waitingOn" TEXT NOT NULL DEFAULT 'NONE', "waitingOnNote" TEXT,
  "escalationLevel" INTEGER NOT NULL DEFAULT 0, "openedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP, "closedAt" TIMESTAMP(3),
  "closeResult" TEXT, "closeReason" TEXT, "closeChannel" TEXT, "version" INTEGER NOT NULL DEFAULT 1, "createdById" TEXT, "lastActorId" TEXT,
  CONSTRAINT "Loop_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX IF NOT EXISTS "Loop_type_sourceModel_sourceId_subKey_key" ON "Loop"("type", "sourceModel", "sourceId", "subKey");
CREATE INDEX IF NOT EXISTS "Loop_status_ownerId_idx" ON "Loop"("status", "ownerId");
CREATE INDEX IF NOT EXISTS "Loop_type_status_nextActionDueAt_idx" ON "Loop"("type", "status", "nextActionDueAt");
CREATE INDEX IF NOT EXISTS "Loop_customerId_idx" ON "Loop"("customerId");

CREATE TABLE IF NOT EXISTS "LoopEvidence" (
  "id" TEXT NOT NULL, "loopId" TEXT NOT NULL, "type" TEXT NOT NULL, "channel" TEXT, "occurredAt" TIMESTAMP(3) NOT NULL,
  "counterparty" TEXT, "contentSummary" TEXT, "replyOutcome" TEXT, "promisedDate" TIMESTAMP(3), "attachmentRef" TEXT,
  "source" TEXT NOT NULL DEFAULT 'USER', "recordedById" TEXT, "recordedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP, "supersedesId" TEXT,
  CONSTRAINT "LoopEvidence_pkey" PRIMARY KEY ("id")
);
CREATE INDEX IF NOT EXISTS "LoopEvidence_loopId_occurredAt_idx" ON "LoopEvidence"("loopId", "occurredAt");

CREATE TABLE IF NOT EXISTS "LoopTransition" (
  "id" TEXT NOT NULL, "loopId" TEXT NOT NULL, "fromStatus" TEXT NOT NULL, "toStatus" TEXT NOT NULL, "at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "actorId" TEXT, "evidenceId" TEXT, "note" TEXT,
  CONSTRAINT "LoopTransition_pkey" PRIMARY KEY ("id")
);
CREATE INDEX IF NOT EXISTS "LoopTransition_loopId_at_idx" ON "LoopTransition"("loopId", "at");

CREATE TABLE IF NOT EXISTS "ReminderRule" (
  "id" TEXT NOT NULL, "scenario" TEXT NOT NULL, "enabled" BOOLEAN NOT NULL DEFAULT true, "trigger" TEXT NOT NULL, "params" JSONB,
  "recipientRole" TEXT NOT NULL, "channels" TEXT[] NOT NULL DEFAULT ARRAY['IN']::TEXT[], "escalation" JSONB, "templateKey" TEXT NOT NULL,
  "severity" TEXT NOT NULL DEFAULT 'WARN', "version" INTEGER NOT NULL DEFAULT 1, "updatedById" TEXT, "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP, "changeNote" TEXT,
  CONSTRAINT "ReminderRule_pkey" PRIMARY KEY ("id")
);

CREATE TABLE IF NOT EXISTS "ReminderRuleVersion" (
  "id" TEXT NOT NULL, "ruleId" TEXT NOT NULL, "snapshot" JSONB NOT NULL, "byId" TEXT, "at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP, "changeNote" TEXT,
  CONSTRAINT "ReminderRuleVersion_pkey" PRIMARY KEY ("id")
);
CREATE INDEX IF NOT EXISTS "ReminderRuleVersion_ruleId_at_idx" ON "ReminderRuleVersion"("ruleId", "at");

CREATE TABLE IF NOT EXISTS "ReminderConfig" (
  "key" TEXT NOT NULL, "valueJson" JSONB NOT NULL, "valueType" TEXT NOT NULL, "editableBy" TEXT NOT NULL, "unit" TEXT NOT NULL,
  "description" TEXT NOT NULL DEFAULT '', "version" INTEGER NOT NULL DEFAULT 1, "updatedById" TEXT, "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "ReminderConfig_pkey" PRIMARY KEY ("key")
);

CREATE TABLE IF NOT EXISTS "ReminderEvent" (
  "id" TEXT NOT NULL, "ruleId" TEXT NOT NULL, "loopId" TEXT, "sourceModel" TEXT NOT NULL, "sourceId" TEXT NOT NULL, "dedupeKey" TEXT NOT NULL,
  "status" TEXT NOT NULL, "recipientId" TEXT, "recipientRole" TEXT NOT NULL, "escalationLevel" INTEGER NOT NULL DEFAULT 0,
  "dueAt" TIMESTAMP(3) NOT NULL, "sentAt" TIMESTAMP(3), "ackedAt" TIMESTAMP(3), "resolvedAt" TIMESTAMP(3), "resolution" TEXT, "feedback" TEXT, "feedbackNote" TEXT,
  "payload" JSONB NOT NULL, "draftText" TEXT, "templateKey" TEXT NOT NULL, "ref" TEXT NOT NULL DEFAULT '', "digestId" TEXT,
  CONSTRAINT "ReminderEvent_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX IF NOT EXISTS "ReminderEvent_dedupeKey_key" ON "ReminderEvent"("dedupeKey");
CREATE INDEX IF NOT EXISTS "ReminderEvent_status_recipientId_idx" ON "ReminderEvent"("status", "recipientId");
CREATE INDEX IF NOT EXISTS "ReminderEvent_ruleId_status_idx" ON "ReminderEvent"("ruleId", "status");
CREATE INDEX IF NOT EXISTS "ReminderEvent_dueAt_idx" ON "ReminderEvent"("dueAt");

CREATE TABLE IF NOT EXISTS "NotificationOutbox" (
  "id" TEXT NOT NULL, "eventId" TEXT, "digestId" TEXT, "userId" TEXT NOT NULL, "channel" TEXT NOT NULL, "status" TEXT NOT NULL,
  "attempts" INTEGER NOT NULL DEFAULT 0, "lastError" TEXT, "providerRef" TEXT, "sentAt" TIMESTAMP(3), "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "NotificationOutbox_pkey" PRIMARY KEY ("id")
);
CREATE INDEX IF NOT EXISTS "NotificationOutbox_status_createdAt_idx" ON "NotificationOutbox"("status", "createdAt");
CREATE INDEX IF NOT EXISTS "NotificationOutbox_userId_idx" ON "NotificationOutbox"("userId");

CREATE TABLE IF NOT EXISTS "DigestRun" (
  "id" TEXT NOT NULL, "forUserId" TEXT NOT NULL, "kind" TEXT NOT NULL, "scheduledFor" TIMESTAMP(3) NOT NULL, "sentAt" TIMESTAMP(3),
  "itemCount" INTEGER NOT NULL DEFAULT 0, "payload" JSONB NOT NULL, "aiSummaryVersion" TEXT,
  CONSTRAINT "DigestRun_pkey" PRIMARY KEY ("id")
);
CREATE INDEX IF NOT EXISTS "DigestRun_forUserId_scheduledFor_idx" ON "DigestRun"("forUserId", "scheduledFor");

CREATE TABLE IF NOT EXISTS "BusinessCalendar" (
  "date" DATE NOT NULL, "isWorkday" BOOLEAN NOT NULL, "name" TEXT NOT NULL, "source" TEXT NOT NULL,
  CONSTRAINT "BusinessCalendar_pkey" PRIMARY KEY ("date")
);
CREATE INDEX IF NOT EXISTS "BusinessCalendar_isWorkday_idx" ON "BusinessCalendar"("isWorkday");

CREATE TABLE IF NOT EXISTS "JobLock" (
  "key" TEXT NOT NULL, "holder" TEXT NOT NULL, "leaseUntil" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "JobLock_pkey" PRIMARY KEY ("key")
);

CREATE TABLE IF NOT EXISTS "LoopMetricDaily" (
  "id" TEXT NOT NULL, "date" DATE NOT NULL, "scenario" TEXT NOT NULL, "openCount" INTEGER NOT NULL DEFAULT 0, "overdueCount" INTEGER NOT NULL DEFAULT 0,
  "brokenCount" INTEGER NOT NULL DEFAULT 0, "closedCount" INTEGER NOT NULL DEFAULT 0, "avgCloseHours" DECIMAL(10,2) NOT NULL DEFAULT 0,
  "escalatedCount" INTEGER NOT NULL DEFAULT 0, "remindersSent" INTEGER NOT NULL DEFAULT 0, "remindersActed" INTEGER NOT NULL DEFAULT 0,
  CONSTRAINT "LoopMetricDaily_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX IF NOT EXISTS "LoopMetricDaily_date_scenario_key" ON "LoopMetricDaily"("date", "scenario");

CREATE TABLE IF NOT EXISTS "LoopEvent" (
  "id" TEXT NOT NULL, "kind" TEXT NOT NULL, "sourceModel" TEXT NOT NULL, "sourceId" TEXT NOT NULL, "at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "payload" JSONB, "handledAt" TIMESTAMP(3),
  CONSTRAINT "LoopEvent_pkey" PRIMARY KEY ("id")
);
CREATE INDEX IF NOT EXISTS "LoopEvent_handledAt_at_idx" ON "LoopEvent"("handledAt", "at");

CREATE TABLE IF NOT EXISTS "DecisionRequest" (
  "id" TEXT NOT NULL, "loopId" TEXT, "sourceId" TEXT, "requesterId" TEXT NOT NULL, "question" TEXT NOT NULL, "options" JSONB NOT NULL,
  "recommendedOption" TEXT NOT NULL, "contextLinks" JSONB, "amountThb" DECIMAL(18,2), "urgency" TEXT NOT NULL DEFAULT 'NORMAL',
  "nextChaseAt" TIMESTAMP(3) NOT NULL, "status" TEXT NOT NULL DEFAULT 'OPEN', "decidedOption" TEXT, "decidedAt" TIMESTAMP(3),
  "decidedById" TEXT, "decisionNote" TEXT, "customText" TEXT, "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "DecisionRequest_pkey" PRIMARY KEY ("id")
);
CREATE INDEX IF NOT EXISTS "DecisionRequest_status_nextChaseAt_idx" ON "DecisionRequest"("status", "nextChaseAt");
CREATE INDEX IF NOT EXISTS "DecisionRequest_requesterId_idx" ON "DecisionRequest"("requesterId");

CREATE TABLE IF NOT EXISTS "RfqInvite" (
  "id" TEXT NOT NULL, "inquiryId" TEXT NOT NULL, "supplierId" TEXT NOT NULL, "supplierName" TEXT NOT NULL, "sentAt" TIMESTAMP(3),
  "responseDeadline" TIMESTAMP(3), "rfqType" TEXT NOT NULL, "status" TEXT NOT NULL DEFAULT 'SENT', "nextReplyAt" TIMESTAMP(3),
  "closedNoticeEvidenceId" TEXT, "decidedAt" TIMESTAMP(3),
  CONSTRAINT "RfqInvite_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX IF NOT EXISTS "RfqInvite_inquiryId_supplierId_key" ON "RfqInvite"("inquiryId", "supplierId");
CREATE INDEX IF NOT EXISTS "RfqInvite_status_responseDeadline_idx" ON "RfqInvite"("status", "responseDeadline");

CREATE TABLE IF NOT EXISTS "StatementDiff" (
  "id" TEXT NOT NULL, "statementId" TEXT NOT NULL, "lineRef" TEXT, "description" TEXT NOT NULL, "resolution" TEXT,
  "resolvedEvidenceId" TEXT, "resolvedAt" TIMESTAMP(3), "openedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "StatementDiff_pkey" PRIMARY KEY ("id")
);
CREATE INDEX IF NOT EXISTS "StatementDiff_statementId_idx" ON "StatementDiff"("statementId");

CREATE TABLE IF NOT EXISTS "SupplierStatement" (
  "id" TEXT NOT NULL, "entityId" TEXT NOT NULL, "supplierId" TEXT NOT NULL, "period" TEXT NOT NULL, "status" TEXT NOT NULL DEFAULT 'DRAFT',
  "sentAt" TIMESTAMP(3), "sentEvidenceId" TEXT,
  CONSTRAINT "SupplierStatement_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX IF NOT EXISTS "SupplierStatement_supplierId_period_key" ON "SupplierStatement"("supplierId", "period");

CREATE TABLE IF NOT EXISTS "RcaReport" (
  "id" TEXT NOT NULL, "serviceOrderId" TEXT NOT NULL, "category" TEXT NOT NULL, "description" TEXT NOT NULL, "correctiveAction" TEXT,
  "sopRef" TEXT, "closedAt" TIMESTAMP(3), "closedById" TEXT, "mdAckById" TEXT, "mdAckAt" TIMESTAMP(3),
  CONSTRAINT "RcaReport_pkey" PRIMARY KEY ("id")
);
CREATE INDEX IF NOT EXISTS "RcaReport_serviceOrderId_idx" ON "RcaReport"("serviceOrderId");

CREATE TABLE IF NOT EXISTS "QuoteChange" (
  "id" TEXT NOT NULL, "serviceOrderId" TEXT NOT NULL, "quoteVersion" INTEGER NOT NULL, "changeType" TEXT NOT NULL, "status" TEXT NOT NULL DEFAULT 'DETECTED',
  "detectedEventId" TEXT, "oldUnitCost" DECIMAL(18,2), "newUnitCost" DECIMAL(18,2), "suggestedPrice" DECIMAL(18,2), "approvedPrice" DECIMAL(18,2),
  "noticeEvidenceId" TEXT, "replyEvidenceId" TEXT, "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "QuoteChange_pkey" PRIMARY KEY ("id")
);
CREATE INDEX IF NOT EXISTS "QuoteChange_serviceOrderId_changeType_status_idx" ON "QuoteChange"("serviceOrderId", "changeType", "status");

CREATE TABLE IF NOT EXISTS "QuoteCostEventLog" (
  "id" TEXT NOT NULL, "eventType" TEXT NOT NULL, "sourceRef" TEXT NOT NULL, "affectedQuoteIds" JSONB NOT NULL, "computedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP, "resultSummary" TEXT,
  CONSTRAINT "QuoteCostEventLog_pkey" PRIMARY KEY ("id")
);
CREATE INDEX IF NOT EXISTS "QuoteCostEventLog_computedAt_idx" ON "QuoteCostEventLog"("computedAt");

CREATE TABLE IF NOT EXISTS "QuoteChangeLog" (
  "id" TEXT NOT NULL, "serviceOrderId" TEXT NOT NULL, "quoteVersion" INTEGER NOT NULL, "changeType" TEXT NOT NULL, "summary" TEXT NOT NULL, "at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "QuoteChangeLog_pkey" PRIMARY KEY ("id")
);
CREATE INDEX IF NOT EXISTS "QuoteChangeLog_serviceOrderId_at_idx" ON "QuoteChangeLog"("serviceOrderId", "at");
