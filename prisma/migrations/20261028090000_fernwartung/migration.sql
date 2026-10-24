-- CreateEnum
CREATE TYPE "RemoteSessionState" AS ENUM ('OPEN', 'CLOSED');

-- AlterTable
ALTER TABLE "User" ADD COLUMN     "teamViewerLookupAt" TIMESTAMP(3),
ADD COLUMN     "teamViewerUserId" TEXT;

-- CreateTable
CREATE TABLE "TeamViewerSettings" (
    "id" TEXT NOT NULL DEFAULT 'default',
    "enabled" BOOLEAN NOT NULL DEFAULT false,
    "tokenEncrypted" TEXT,
    "tokenLast4" TEXT,
    "tokenUpdatedAt" TIMESTAMP(3),
    "groupName" TEXT NOT NULL DEFAULT 'ServiceDesk',
    "reportsAvailable" BOOLEAN,
    "lastSyncAt" TIMESTAMP(3),
    "lastSyncError" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "TeamViewerSettings_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "RemoteSession" (
    "id" TEXT NOT NULL,
    "ticketId" TEXT NOT NULL,
    "organizationId" TEXT NOT NULL,
    "createdById" TEXT NOT NULL,
    "code" TEXT NOT NULL,
    "state" "RemoteSessionState" NOT NULL DEFAULT 'OPEN',
    "supporterLink" TEXT NOT NULL,
    "webSupporterLink" TEXT,
    "endCustomerLink" TEXT NOT NULL,
    "endCustomerName" TEXT,
    "endCustomerEmail" TEXT,
    "shownInPortal" BOOLEAN NOT NULL DEFAULT false,
    "validUntil" TIMESTAMP(3),
    "connectionStartedAt" TIMESTAMP(3),
    "connectionEndedAt" TIMESTAMP(3),
    "connectionMinutes" INTEGER,
    "connectionCount" INTEGER NOT NULL DEFAULT 0,
    "closedAt" TIMESTAMP(3),
    "closedById" TEXT,
    "lastSyncedAt" TIMESTAMP(3),
    "syncError" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "RemoteSession_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "RemoteSession_code_key" ON "RemoteSession"("code");

-- CreateIndex
CREATE INDEX "RemoteSession_ticketId_createdAt_idx" ON "RemoteSession"("ticketId", "createdAt");

-- CreateIndex
CREATE INDEX "RemoteSession_state_lastSyncedAt_idx" ON "RemoteSession"("state", "lastSyncedAt");

-- AddForeignKey
ALTER TABLE "RemoteSession" ADD CONSTRAINT "RemoteSession_ticketId_organizationId_fkey" FOREIGN KEY ("ticketId", "organizationId") REFERENCES "Ticket"("id", "organizationId") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "RemoteSession" ADD CONSTRAINT "RemoteSession_createdById_fkey" FOREIGN KEY ("createdById") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "RemoteSession" ADD CONSTRAINT "RemoteSession_closedById_fkey" FOREIGN KEY ("closedById") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;
