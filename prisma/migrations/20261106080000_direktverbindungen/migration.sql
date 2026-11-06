-- Direktverbindungen aus den Verbindungsberichten von TeamViewer (Fernwartung ohne Servicefall).

-- CreateEnum
CREATE TYPE "RemoteConnectionStatus" AS ENUM ('OPEN', 'BOOKED', 'IGNORED');

-- AlterTable
ALTER TABLE "TeamViewerSettings" ADD COLUMN "directConnections" BOOLEAN NOT NULL DEFAULT true,
ADD COLUMN "directMinMinutes" INTEGER NOT NULL DEFAULT 2,
ADD COLUMN "connectionsSyncedAt" TIMESTAMP(3),
ADD COLUMN "connectionsError" TEXT,
ADD COLUMN "devicesAvailable" BOOLEAN,
ADD COLUMN "devicesSyncedAt" TIMESTAMP(3);

-- CreateTable
CREATE TABLE "RemoteConnection" (
    "id" TEXT NOT NULL,
    "externalId" TEXT NOT NULL,
    "teamViewerUserId" TEXT,
    "teamViewerUserName" TEXT,
    "userId" TEXT,
    "deviceId" TEXT,
    "deviceName" TEXT,
    "groupName" TEXT,
    "startedAt" TIMESTAMP(3) NOT NULL,
    "endedAt" TIMESTAMP(3) NOT NULL,
    "minutes" INTEGER NOT NULL,
    "notes" TEXT,
    "organizationId" TEXT,
    "matchedBy" TEXT,
    "suggestedTicketId" TEXT,
    "status" "RemoteConnectionStatus" NOT NULL DEFAULT 'OPEN',
    "timeEntryId" TEXT,
    "handledById" TEXT,
    "handledAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "RemoteConnection_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "RemoteConnection_externalId_key" ON "RemoteConnection"("externalId");
CREATE UNIQUE INDEX "RemoteConnection_timeEntryId_key" ON "RemoteConnection"("timeEntryId");
CREATE INDEX "RemoteConnection_status_startedAt_idx" ON "RemoteConnection"("status", "startedAt");
CREATE INDEX "RemoteConnection_organizationId_status_idx" ON "RemoteConnection"("organizationId", "status");
CREATE INDEX "RemoteConnection_userId_status_idx" ON "RemoteConnection"("userId", "status");
ALTER TABLE "RemoteConnection" ADD CONSTRAINT "RemoteConnection_organizationId_fkey" FOREIGN KEY ("organizationId") REFERENCES "Organization"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "RemoteConnection" ADD CONSTRAINT "RemoteConnection_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "RemoteConnection" ADD CONSTRAINT "RemoteConnection_handledById_fkey" FOREIGN KEY ("handledById") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "RemoteConnection" ADD CONSTRAINT "RemoteConnection_suggestedTicketId_fkey" FOREIGN KEY ("suggestedTicketId") REFERENCES "Ticket"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "RemoteConnection" ADD CONSTRAINT "RemoteConnection_timeEntryId_fkey" FOREIGN KEY ("timeEntryId") REFERENCES "TimeEntry"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- CreateTable
CREATE TABLE "TeamViewerDevice" (
    "key" TEXT NOT NULL,
    "remoteControlId" TEXT,
    "alias" TEXT,
    "organizationId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "TeamViewerDevice_pkey" PRIMARY KEY ("key")
);
CREATE INDEX "TeamViewerDevice_remoteControlId_idx" ON "TeamViewerDevice"("remoteControlId");
ALTER TABLE "TeamViewerDevice" ADD CONSTRAINT "TeamViewerDevice_organizationId_fkey" FOREIGN KEY ("organizationId") REFERENCES "Organization"("id") ON DELETE SET NULL ON UPDATE CASCADE;
