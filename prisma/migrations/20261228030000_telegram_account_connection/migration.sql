-- Telegram account connection integration.
--
-- Written idempotently (IF NOT EXISTS) to match recent project migrations
-- (see 20261009130000_appointment_confirmation_reminders/migration.sql).

-- ---------------------------------------------------------------------------
-- Enums
-- ---------------------------------------------------------------------------

DO $$ BEGIN
  CREATE TYPE "TelegramConnectionStatus" AS ENUM ('CONNECTED', 'DISCONNECTED');
EXCEPTION WHEN duplicate_object THEN null; END $$;

-- ---------------------------------------------------------------------------
-- TelegramConnection
-- ---------------------------------------------------------------------------

CREATE TABLE IF NOT EXISTS "TelegramConnection" (
  "id"             TEXT NOT NULL,
  "userId"         TEXT NOT NULL,
  "telegramUserId" TEXT NOT NULL,
  "telegramChatId" TEXT NOT NULL,
  "status"         "TelegramConnectionStatus" NOT NULL DEFAULT 'CONNECTED',
  "connectedAt"    TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "disconnectedAt" TIMESTAMP(3),
  "createdAt"      TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt"      TIMESTAMP(3) NOT NULL,
  CONSTRAINT "TelegramConnection_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX IF NOT EXISTS "TelegramConnection_userId_key"
  ON "TelegramConnection"("userId");
CREATE INDEX IF NOT EXISTS "TelegramConnection_telegramUserId_idx"
  ON "TelegramConnection"("telegramUserId");
CREATE INDEX IF NOT EXISTS "TelegramConnection_status_idx"
  ON "TelegramConnection"("status");
CREATE INDEX IF NOT EXISTS "TelegramConnection_telegramChatId_idx"
  ON "TelegramConnection"("telegramChatId");

-- Enforce that one Telegram numeric user ID can be actively linked to at most
-- one Z-Salon User at a time, while preserving disconnected audit records.
CREATE UNIQUE INDEX IF NOT EXISTS "TelegramConnection_active_telegramUserId_key"
  ON "TelegramConnection"("telegramUserId")
  WHERE "status" = 'CONNECTED';

DO $$ BEGIN
  ALTER TABLE "TelegramConnection"
    ADD CONSTRAINT "TelegramConnection_userId_fkey"
    FOREIGN KEY ("userId") REFERENCES "User"("id")
    ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN null; END $$;

-- ---------------------------------------------------------------------------
-- TelegramConnectionToken
-- ---------------------------------------------------------------------------

CREATE TABLE IF NOT EXISTS "TelegramConnectionToken" (
  "id"        TEXT NOT NULL,
  "userId"    TEXT NOT NULL,
  "tokenHash" TEXT NOT NULL,
  "expiresAt" TIMESTAMP(3) NOT NULL,
  "usedAt"    TIMESTAMP(3),
  "revokedAt" TIMESTAMP(3),
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "TelegramConnectionToken_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX IF NOT EXISTS "TelegramConnectionToken_tokenHash_key"
  ON "TelegramConnectionToken"("tokenHash");
CREATE INDEX IF NOT EXISTS "TelegramConnectionToken_userId_createdAt_idx"
  ON "TelegramConnectionToken"("userId", "createdAt");
CREATE INDEX IF NOT EXISTS "TelegramConnectionToken_userId_usedAt_revokedAt_idx"
  ON "TelegramConnectionToken"("userId", "usedAt", "revokedAt");
CREATE INDEX IF NOT EXISTS "TelegramConnectionToken_expiresAt_idx"
  ON "TelegramConnectionToken"("expiresAt");

DO $$ BEGIN
  ALTER TABLE "TelegramConnectionToken"
    ADD CONSTRAINT "TelegramConnectionToken_userId_fkey"
    FOREIGN KEY ("userId") REFERENCES "User"("id")
    ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN null; END $$;
