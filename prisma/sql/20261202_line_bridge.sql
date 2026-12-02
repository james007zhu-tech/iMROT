-- Additive only (LINE OA bridge). Apply on a database already at the current schema,
-- or use `npx prisma db push`, which makes the same additions and changes no existing column.
-- Do not drop, rename, or retype anything that is already there.

ALTER TABLE "Contact" ADD COLUMN IF NOT EXISTS "lineUserId" TEXT;
CREATE UNIQUE INDEX IF NOT EXISTS "Contact_lineUserId_key" ON "Contact"("lineUserId");

ALTER TABLE "PortalRequest" ADD COLUMN IF NOT EXISTS "source" TEXT;
ALTER TABLE "PortalRequest" ADD COLUMN IF NOT EXISTS "urgency" TEXT;

CREATE TABLE IF NOT EXISTS "LineRegistration" (
    "id" TEXT NOT NULL,
    "at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "lineUserId" TEXT NOT NULL,
    "lineName" TEXT,
    "company" TEXT NOT NULL,
    "taxId" TEXT NOT NULL,
    "branch" TEXT,
    "contactName" TEXT NOT NULL,
    "title" TEXT,
    "phone" TEXT NOT NULL,
    "email" TEXT,
    "siteName" TEXT NOT NULL,
    "siteAddress" TEXT NOT NULL,
    "locale" TEXT NOT NULL DEFAULT 'th',
    "status" TEXT NOT NULL DEFAULT 'PENDING',
    "customerId" TEXT,
    "contactId" TEXT,
    "handledById" TEXT,
    "handledAt" TIMESTAMP(3),
    "note" TEXT,
    CONSTRAINT "LineRegistration_pkey" PRIMARY KEY ("id")
);
CREATE INDEX IF NOT EXISTS "LineRegistration_status_idx" ON "LineRegistration"("status");
CREATE INDEX IF NOT EXISTS "LineRegistration_lineUserId_idx" ON "LineRegistration"("lineUserId");

CREATE TABLE IF NOT EXISTS "LineOutbox" (
    "id" TEXT NOT NULL,
    "at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "contactId" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "ref" TEXT NOT NULL,
    "sentAt" TIMESTAMP(3),
    "error" TEXT,
    CONSTRAINT "LineOutbox_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX IF NOT EXISTS "LineOutbox_kind_ref_contactId_key" ON "LineOutbox"("kind", "ref", "contactId");
