-- Additive migration for links.et automated payment receipt verification.
-- Written idempotently to match recent project migrations.

-- Add MANUAL_REVIEW to PaymentVerificationStatus enum (safe if already present).
DO $$ BEGIN
  ALTER TYPE "PaymentVerificationStatus" ADD VALUE IF NOT EXISTS 'MANUAL_REVIEW';
EXCEPTION WHEN duplicate_object THEN null; END $$;

-- Additive verification tracking columns on existing PaymentReceipt table.
ALTER TABLE "PaymentReceipt"
  ADD COLUMN IF NOT EXISTS "linksRequestId"         TEXT,
  ADD COLUMN IF NOT EXISTS "linksProviderKey"       TEXT,
  ADD COLUMN IF NOT EXISTS "verifiedTransactionRef" TEXT,
  ADD COLUMN IF NOT EXISTS "verifiedAt"             TIMESTAMP(3),
  ADD COLUMN IF NOT EXISTS "lastWebhookEventId"     TEXT,
  ADD COLUMN IF NOT EXISTS "verificationMetadata"   JSONB;

-- Unique constraints prevent duplicate transaction claims across appointments
-- and duplicate links.et webhook event processing.
CREATE UNIQUE INDEX IF NOT EXISTS "PaymentReceipt_linksRequestId_key"
  ON "PaymentReceipt"("linksRequestId");
CREATE UNIQUE INDEX IF NOT EXISTS "PaymentReceipt_verifiedTransactionRef_key"
  ON "PaymentReceipt"("verifiedTransactionRef");
CREATE UNIQUE INDEX IF NOT EXISTS "PaymentReceipt_lastWebhookEventId_key"
  ON "PaymentReceipt"("lastWebhookEventId");
