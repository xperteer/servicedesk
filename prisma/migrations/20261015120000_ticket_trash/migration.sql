-- Papierkorb für Tickets: gelöschte Tickets (deletedAt) und Kennungen von E-Mails endgültig gelöschter Tickets (purgedAt).
-- Am Ende handgeschriebene CHECK-Constraints, die sich im Prisma-Schema nicht ausdrücken lassen.

-- AlterTable
ALTER TABLE "Ticket" ADD COLUMN     "deletedAt" TIMESTAMP(3),
ADD COLUMN     "deletedById" TEXT;

-- AlterTable
ALTER TABLE "MailMessage" ADD COLUMN     "purgedAt" TIMESTAMP(3);

-- CreateIndex
CREATE INDEX "Ticket_deletedAt_idx" ON "Ticket"("deletedAt");

-- AddForeignKey
ALTER TABLE "Ticket" ADD CONSTRAINT "Ticket_deletedById_fkey" FOREIGN KEY ("deletedById") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- ─── Fachliche CHECK-Constraints ───
-- Wer gelöscht hat, steht nur an gelöschten Tickets.
ALTER TABLE "Ticket"
  ADD CONSTRAINT "Ticket_deleted_by_requires_deleted_at" CHECK ("deletedById" IS NULL OR "deletedAt" IS NOT NULL);
-- Von einer E-Mail eines endgültig gelöschten Tickets bleiben nur die Kennungen: kein Ticket, keine Nachricht, kein Kunde.
ALTER TABLE "MailMessage"
  ADD CONSTRAINT "MailMessage_purged_has_no_ticket" CHECK ("purgedAt" IS NULL OR ("ticketId" IS NULL AND "commentId" IS NULL AND "organizationId" IS NULL));
