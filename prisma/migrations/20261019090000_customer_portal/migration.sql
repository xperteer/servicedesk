-- Kundenportal (docs/PORTAL.md): Zugang für Ansprechpartner, eigene Sitzungen, Kanal „Kundenportal“,
-- Ansprechpartner als Handelnde im Audit-Log, Dringlichkeit laut Kunde.
--
-- Hinweis zu den Aufzählungstypen: Neue Werte bestehender Typen (ALTER TYPE … ADD VALUE) dürfen in derselben
-- Transaktion noch nicht verwendet werden. Die Prüfung weiter unten vergleicht „actorType“ deshalb als Text.

-- AlterEnum
ALTER TYPE "TicketChannel" ADD VALUE 'PORTAL';

-- AlterEnum
ALTER TYPE "ActorType" ADD VALUE 'CONTACT';

-- AlterEnum
ALTER TYPE "NotificationType" ADD VALUE 'TICKET_CREATED_BY_PORTAL';
ALTER TYPE "NotificationType" ADD VALUE 'TICKET_SOLVED_BY_CUSTOMER';

-- AlterTable
ALTER TABLE "Contact" ADD COLUMN     "portalAccess" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN     "portalEntraObjectId" TEXT,
ADD COLUMN     "portalEntraTenantId" TEXT,
ADD COLUMN     "portalLastLoginAt" TIMESTAMP(3),
ADD COLUMN     "portalLinkedAt" TIMESTAMP(3),
ADD COLUMN     "portalSeesAllCompanyTickets" BOOLEAN NOT NULL DEFAULT false;

-- AlterTable
ALTER TABLE "Ticket" ADD COLUMN     "requestedPriority" "TicketPriority";

-- AlterTable
ALTER TABLE "AuditLog" ADD COLUMN     "actorContactId" TEXT;

-- CreateTable
CREATE TABLE "PortalSession" (
    "id" TEXT NOT NULL,
    "tokenHash" TEXT NOT NULL,
    "contactId" TEXT NOT NULL,
    "authMethod" "AuthMethod" NOT NULL,
    "ip" TEXT,
    "userAgent" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "lastSeenAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "expiresAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "PortalSession_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "PortalSession_tokenHash_key" ON "PortalSession"("tokenHash");

-- CreateIndex
CREATE INDEX "PortalSession_contactId_idx" ON "PortalSession"("contactId");

-- CreateIndex
CREATE INDEX "PortalSession_expiresAt_idx" ON "PortalSession"("expiresAt");

-- CreateIndex
CREATE UNIQUE INDEX "Contact_portalEntraTenantId_portalEntraObjectId_key" ON "Contact"("portalEntraTenantId", "portalEntraObjectId");

-- CreateIndex
CREATE INDEX "AuditLog_actorContactId_at_idx" ON "AuditLog"("actorContactId", "at");

-- AddForeignKey
ALTER TABLE "PortalSession" ADD CONSTRAINT "PortalSession_contactId_fkey" FOREIGN KEY ("contactId") REFERENCES "Contact"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AuditLog" ADD CONSTRAINT "AuditLog_actorContactId_fkey" FOREIGN KEY ("actorContactId") REFERENCES "Contact"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- ─────────────────────────── Handgeschriebene Ergänzungen ───────────────────────────

-- Mandant und Objekt-ID des Microsoft-Kontos gibt es nur gemeinsam.
ALTER TABLE "Contact"
  ADD CONSTRAINT "Contact_portal_identity_complete" CHECK (("portalEntraTenantId" IS NULL) = ("portalEntraObjectId" IS NULL));

-- Ein Eintrag mit Handelndem „Ansprechpartner“ nennt genau diesen – und nur ein solcher Eintrag nennt einen
-- Ansprechpartner (kein Eintrag gibt sich als Kunde aus, keiner verschweigt ihn).
ALTER TABLE "AuditLog"
  ADD CONSTRAINT "AuditLog_contact_actor" CHECK (("actorType"::text = 'CONTACT') = ("actorContactId" IS NOT NULL) AND ("actorType"::text <> 'CONTACT' OR "actorUserId" IS NULL));
