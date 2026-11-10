-- Monitoring-Agent: Einrichtungsschlüssel je Kunde (mehrere Rechner mit einem Schlüssel) und automatische Aktualisierung.

-- AlterTable
ALTER TABLE "MonitorSettings" ADD COLUMN "agentAutoUpdate" BOOLEAN NOT NULL DEFAULT true;

-- CreateTable
CREATE TABLE "MonitorEnrollKey" (
    "id" TEXT NOT NULL,
    "organizationId" TEXT NOT NULL,
    "keyHash" TEXT NOT NULL,
    "hint" TEXT NOT NULL,
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "maxAgents" INTEGER NOT NULL DEFAULT 25,
    "useCount" INTEGER NOT NULL DEFAULT 0,
    "lastUsedAt" TIMESTAMP(3),
    "revokedAt" TIMESTAMP(3),
    "createdByName" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "MonitorEnrollKey_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "MonitorEnrollKey_keyHash_key" ON "MonitorEnrollKey"("keyHash");
CREATE INDEX "MonitorEnrollKey_organizationId_idx" ON "MonitorEnrollKey"("organizationId");
ALTER TABLE "MonitorEnrollKey" ADD CONSTRAINT "MonitorEnrollKey_organizationId_fkey" FOREIGN KEY ("organizationId") REFERENCES "Organization"("id") ON DELETE CASCADE ON UPDATE CASCADE;
