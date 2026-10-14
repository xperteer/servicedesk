-- AlterTable
ALTER TABLE "Organization" ADD COLUMN     "lexwareArchived" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN     "lexwareCustomerNumber" TEXT,
ADD COLUMN     "lexwareId" TEXT,
ADD COLUMN     "lexwareSyncedAt" TIMESTAMP(3),
ADD COLUMN     "lexwareVersion" INTEGER;

-- AlterTable
ALTER TABLE "Contact" ADD COLUMN     "lexwareSyncedAt" TIMESTAMP(3);

-- CreateTable
CREATE TABLE "LexwareSettings" (
    "id" TEXT NOT NULL DEFAULT 'default',
    "enabled" BOOLEAN NOT NULL DEFAULT false,
    "apiKeyEncrypted" TEXT,
    "apiKeyLast4" TEXT,
    "apiKeyUpdatedAt" TIMESTAMP(3),
    "lastRunStartedAt" TIMESTAMP(3),
    "lastRunFinishedAt" TIMESTAMP(3),
    "lastRunTrigger" TEXT,
    "lastRunResult" JSONB,
    "lastRunError" TEXT,
    "lastSuccessAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "LexwareSettings_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "Organization_lexwareId_key" ON "Organization"("lexwareId");

-- Handgeschrieben: Die Einstellungen des Lexware-Abgleichs gibt es genau einmal.
ALTER TABLE "LexwareSettings" ADD CONSTRAINT "LexwareSettings_singleton" CHECK ("id" = 'default');
