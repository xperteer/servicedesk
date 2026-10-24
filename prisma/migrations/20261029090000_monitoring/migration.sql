-- Monitoring interner Applikationen beim Kunden: Agenten, Prüfungen, Ergebnisse, Tagesverfügbarkeit, Ausfälle,
-- Wartungsfenster und Vorgaben (docs/MONITORING.md).
--
-- Hinweis zu den Aufzählungstypen: Die neuen Werte von "TicketChannel" und "NotificationType" (ALTER TYPE … ADD VALUE)
-- werden in dieser Migration nicht verwendet – in derselben Transaktion wären sie noch nicht nutzbar.

-- CreateEnum
CREATE TYPE "MonitorCheckType" AS ENUM ('TCP', 'HTTP', 'WINDOWS_SERVICE', 'PING', 'DISK');

-- CreateEnum
CREATE TYPE "MonitorState" AS ENUM ('UP', 'DOWN', 'UNKNOWN', 'PAUSED');

-- CreateEnum
CREATE TYPE "MonitorResultStatus" AS ENUM ('OK', 'FAIL', 'UNKNOWN');

-- CreateEnum
CREATE TYPE "MonitorIncidentKind" AS ENUM ('CHECK', 'AGENT_OFFLINE');

-- AlterEnum
ALTER TYPE "TicketChannel" ADD VALUE 'MONITORING';

-- AlterEnum

ALTER TYPE "NotificationType" ADD VALUE 'MONITOR_DOWN';
ALTER TYPE "NotificationType" ADD VALUE 'MONITOR_UP';

-- CreateTable
CREATE TABLE "MonitorAgent" (
    "id" TEXT NOT NULL,
    "organizationId" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "hostname" TEXT,
    "version" TEXT,
    "os" TEXT,
    "tokenHash" TEXT,
    "enrollCodeHash" TEXT,
    "enrollCodeExpiresAt" TIMESTAMP(3),
    "enrolledAt" TIMESTAMP(3),
    "lastSeenAt" TIMESTAMP(3),
    "lastIp" TEXT,
    "isActive" BOOLEAN NOT NULL DEFAULT true,
    "offlineSince" TIMESTAMP(3),
    "rateWindowStart" TIMESTAMP(3),
    "rateCount" INTEGER NOT NULL DEFAULT 0,
    "inventory" JSONB,
    "inventoryAt" TIMESTAMP(3),
    "inventoryRequestedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "MonitorAgent_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "MonitorCheck" (
    "id" TEXT NOT NULL,
    "organizationId" TEXT NOT NULL,
    "agentId" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "type" "MonitorCheckType" NOT NULL,
    "params" JSONB NOT NULL,
    "intervalSeconds" INTEGER NOT NULL DEFAULT 60,
    "failureThreshold" INTEGER,
    "enabled" BOOLEAN NOT NULL DEFAULT true,
    "state" "MonitorState" NOT NULL DEFAULT 'UNKNOWN',
    "stateSince" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "consecutiveFailures" INTEGER NOT NULL DEFAULT 0,
    "lastResultAt" TIMESTAMP(3),
    "lastStatus" "MonitorResultStatus",
    "lastMessage" TEXT,
    "lastLatencyMs" INTEGER,
    "lastWarning" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "MonitorCheck_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "MonitorResult" (
    "id" BIGSERIAL NOT NULL,
    "checkId" TEXT NOT NULL,
    "organizationId" TEXT NOT NULL,
    "at" TIMESTAMP(3) NOT NULL,
    "status" "MonitorResultStatus" NOT NULL,
    "latencyMs" INTEGER,
    "message" TEXT,
    "receivedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "MonitorResult_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "MonitorDaily" (
    "checkId" TEXT NOT NULL,
    "day" DATE NOT NULL,
    "organizationId" TEXT NOT NULL,
    "okCount" INTEGER NOT NULL DEFAULT 0,
    "failCount" INTEGER NOT NULL DEFAULT 0,
    "unknownCount" INTEGER NOT NULL DEFAULT 0,

    CONSTRAINT "MonitorDaily_pkey" PRIMARY KEY ("checkId","day")
);

-- CreateTable
CREATE TABLE "MonitorIncident" (
    "id" TEXT NOT NULL,
    "organizationId" TEXT NOT NULL,
    "kind" "MonitorIncidentKind" NOT NULL,
    "checkId" TEXT,
    "agentId" TEXT,
    "title" TEXT NOT NULL,
    "message" TEXT,
    "startedAt" TIMESTAMP(3) NOT NULL,
    "endedAt" TIMESTAMP(3),
    "notifiedAt" TIMESTAMP(3),
    "ticketId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "MonitorIncident_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "MonitorMaintenance" (
    "id" TEXT NOT NULL,
    "organizationId" TEXT NOT NULL,
    "checkId" TEXT,
    "startsAt" TIMESTAMP(3) NOT NULL,
    "endsAt" TIMESTAMP(3) NOT NULL,
    "reason" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "MonitorMaintenance_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "MonitorSettings" (
    "id" TEXT NOT NULL DEFAULT 'default',
    "ticketPriority" "TicketPriority" NOT NULL DEFAULT 'HIGH',
    "failureThreshold" INTEGER NOT NULL DEFAULT 3,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "MonitorSettings_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "MonitorAgent_enrollCodeHash_key" ON "MonitorAgent"("enrollCodeHash");

-- CreateIndex
CREATE INDEX "MonitorAgent_organizationId_idx" ON "MonitorAgent"("organizationId");

-- CreateIndex
CREATE UNIQUE INDEX "MonitorAgent_id_organizationId_key" ON "MonitorAgent"("id", "organizationId");

-- CreateIndex
CREATE INDEX "MonitorCheck_organizationId_idx" ON "MonitorCheck"("organizationId");

-- CreateIndex
CREATE INDEX "MonitorCheck_agentId_idx" ON "MonitorCheck"("agentId");

-- CreateIndex
CREATE INDEX "MonitorResult_checkId_at_idx" ON "MonitorResult"("checkId", "at");

-- CreateIndex
CREATE INDEX "MonitorResult_at_idx" ON "MonitorResult"("at");

-- CreateIndex
CREATE INDEX "MonitorDaily_organizationId_day_idx" ON "MonitorDaily"("organizationId", "day");

-- CreateIndex
CREATE INDEX "MonitorIncident_organizationId_startedAt_idx" ON "MonitorIncident"("organizationId", "startedAt");

-- CreateIndex
CREATE INDEX "MonitorIncident_checkId_endedAt_idx" ON "MonitorIncident"("checkId", "endedAt");

-- CreateIndex
CREATE INDEX "MonitorIncident_agentId_endedAt_idx" ON "MonitorIncident"("agentId", "endedAt");

-- CreateIndex
CREATE INDEX "MonitorIncident_ticketId_idx" ON "MonitorIncident"("ticketId");

-- CreateIndex
CREATE INDEX "MonitorMaintenance_organizationId_endsAt_idx" ON "MonitorMaintenance"("organizationId", "endsAt");

-- AddForeignKey
ALTER TABLE "MonitorAgent" ADD CONSTRAINT "MonitorAgent_organizationId_fkey" FOREIGN KEY ("organizationId") REFERENCES "Organization"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "MonitorCheck" ADD CONSTRAINT "MonitorCheck_organizationId_fkey" FOREIGN KEY ("organizationId") REFERENCES "Organization"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "MonitorCheck" ADD CONSTRAINT "MonitorCheck_agentId_organizationId_fkey" FOREIGN KEY ("agentId", "organizationId") REFERENCES "MonitorAgent"("id", "organizationId") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "MonitorResult" ADD CONSTRAINT "MonitorResult_checkId_fkey" FOREIGN KEY ("checkId") REFERENCES "MonitorCheck"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "MonitorDaily" ADD CONSTRAINT "MonitorDaily_checkId_fkey" FOREIGN KEY ("checkId") REFERENCES "MonitorCheck"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "MonitorIncident" ADD CONSTRAINT "MonitorIncident_organizationId_fkey" FOREIGN KEY ("organizationId") REFERENCES "Organization"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "MonitorIncident" ADD CONSTRAINT "MonitorIncident_checkId_fkey" FOREIGN KEY ("checkId") REFERENCES "MonitorCheck"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "MonitorIncident" ADD CONSTRAINT "MonitorIncident_agentId_fkey" FOREIGN KEY ("agentId") REFERENCES "MonitorAgent"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "MonitorIncident" ADD CONSTRAINT "MonitorIncident_ticketId_fkey" FOREIGN KEY ("ticketId") REFERENCES "Ticket"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "MonitorMaintenance" ADD CONSTRAINT "MonitorMaintenance_organizationId_fkey" FOREIGN KEY ("organizationId") REFERENCES "Organization"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "MonitorMaintenance" ADD CONSTRAINT "MonitorMaintenance_checkId_fkey" FOREIGN KEY ("checkId") REFERENCES "MonitorCheck"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- ───────────── Handgeschrieben: Regeln, die sich im Prisma-Schema nicht ausdrücken lassen ─────────────

-- Höchstens ein offener Ausfall je Prüfung und je Agent („Agent offline“) – damit entsteht nie ein zweites Ticket
-- für denselben Ausfall, auch nicht bei zwei gleichzeitigen Läufen.
CREATE UNIQUE INDEX "MonitorIncident_open_check_key" ON "MonitorIncident"("checkId") WHERE "endedAt" IS NULL AND "checkId" IS NOT NULL AND "kind" = 'CHECK';
CREATE UNIQUE INDEX "MonitorIncident_open_agent_key" ON "MonitorIncident"("agentId") WHERE "endedAt" IS NULL AND "agentId" IS NOT NULL AND "kind" = 'AGENT_OFFLINE';

-- Vorgaben: genau eine Zeile, Schwelle in einem sinnvollen Bereich.
ALTER TABLE "MonitorSettings" ADD CONSTRAINT "MonitorSettings_singleton" CHECK ("id" = 'default');
ALTER TABLE "MonitorSettings" ADD CONSTRAINT "MonitorSettings_threshold" CHECK ("failureThreshold" BETWEEN 1 AND 20);

-- Prüfungen: Intervall 30 s bis 1 h, Schwelle 1–20.
ALTER TABLE "MonitorCheck" ADD CONSTRAINT "MonitorCheck_interval" CHECK ("intervalSeconds" BETWEEN 30 AND 3600);
ALTER TABLE "MonitorCheck" ADD CONSTRAINT "MonitorCheck_threshold" CHECK ("failureThreshold" IS NULL OR "failureThreshold" BETWEEN 1 AND 20);

-- Wartungsfenster enden nach ihrem Beginn.
ALTER TABLE "MonitorMaintenance" ADD CONSTRAINT "MonitorMaintenance_range" CHECK ("endsAt" > "startsAt");

-- Ein Ausfall endet nicht vor seinem Beginn.
ALTER TABLE "MonitorIncident" ADD CONSTRAINT "MonitorIncident_range" CHECK ("endedAt" IS NULL OR "endedAt" >= "startedAt");
