-- Phase 2 – E-Mail über Microsoft Graph.
-- Teil 1 entspricht den Änderungen am Prisma-Schema; Teil 2 (ab „Handgeschriebene Ergänzungen“)
-- enthält CHECK-Constraints und den Trigger, die sich im Schema nicht ausdrücken lassen.
--
-- Hinweis zu den neuen Werten von "NotificationType": Ein per ALTER TYPE … ADD VALUE ergänzter Wert
-- darf in derselben Transaktion nicht verwendet werden. Diese Migration verwendet die neuen Werte
-- deshalb an keiner Stelle (keine Daten, keine Standardwerte, keine Constraints).

-- CreateEnum
CREATE TYPE "MailDirection" AS ENUM ('INBOUND', 'OUTBOUND');

-- CreateEnum
CREATE TYPE "MailStatus" AS ENUM ('PROCESSED', 'UNASSIGNED', 'IGNORED', 'FAILED', 'QUEUED', 'SENDING', 'SENT');

-- AlterEnum
-- This migration adds more than one value to an enum.
-- With PostgreSQL versions 11 and earlier, this is not possible
-- in a single migration. This can be worked around by creating
-- multiple migrations, each migration adding only one value to
-- the enum.


ALTER TYPE "NotificationType" ADD VALUE 'TICKET_CREATED_BY_EMAIL';
ALTER TYPE "NotificationType" ADD VALUE 'CUSTOMER_REPLY';
ALTER TYPE "NotificationType" ADD VALUE 'MAIL_UNASSIGNED';
ALTER TYPE "NotificationType" ADD VALUE 'MAIL_DELIVERY_FAILED';

-- AlterTable
ALTER TABLE "Notification" ADD COLUMN     "mailMessageId" TEXT;

-- AlterTable
ALTER TABLE "Ticket" ADD COLUMN     "ccEmails" TEXT[] DEFAULT ARRAY[]::TEXT[];

-- CreateTable
CREATE TABLE "Mailbox" (
    "id" TEXT NOT NULL,
    "address" TEXT NOT NULL,
    "displayName" TEXT,
    "isActive" BOOLEAN NOT NULL DEFAULT true,
    "syncFromAt" TIMESTAMP(3) NOT NULL,
    "signatureHtml" TEXT,
    "lastSyncAt" TIMESTAMP(3),
    "lastSyncError" TEXT,
    "lastSyncErrorAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "Mailbox_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "MailSyncState" (
    "mailboxId" TEXT NOT NULL,
    "folder" TEXT NOT NULL,
    "deltaLink" TEXT NOT NULL,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "MailSyncState_pkey" PRIMARY KEY ("mailboxId","folder")
);

-- CreateTable
CREATE TABLE "MailMessage" (
    "id" TEXT NOT NULL,
    "mailboxId" TEXT NOT NULL,
    "direction" "MailDirection" NOT NULL,
    "status" "MailStatus" NOT NULL,
    "statusReason" TEXT,
    "graphId" TEXT,
    "internetMessageId" TEXT,
    "conversationId" TEXT,
    "inReplyTo" TEXT,
    "references" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "fromAddress" TEXT NOT NULL,
    "fromName" TEXT,
    "toRecipients" JSONB NOT NULL DEFAULT '[]',
    "ccRecipients" JSONB NOT NULL DEFAULT '[]',
    "replyToAddress" TEXT,
    "subject" TEXT NOT NULL,
    "bodyHtml" TEXT NOT NULL,
    "bodyText" TEXT NOT NULL,
    "headers" JSONB,
    "receivedAt" TIMESTAMP(3),
    "sentAt" TIMESTAMP(3),
    "hasAttachments" BOOLEAN NOT NULL DEFAULT false,
    "organizationId" TEXT,
    "ticketId" TEXT,
    "commentId" TEXT,
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "lastError" TEXT,
    "nextAttemptAt" TIMESTAMP(3),
    "sendRequestedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "MailMessage_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ReplyTemplate" (
    "id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "bodyHtml" TEXT NOT NULL,
    "isActive" BOOLEAN NOT NULL DEFAULT true,
    "sortOrder" INTEGER NOT NULL DEFAULT 0,
    "createdById" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ReplyTemplate_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "Mailbox_address_key" ON "Mailbox"("address");

-- CreateIndex
CREATE UNIQUE INDEX "MailMessage_commentId_key" ON "MailMessage"("commentId");

-- CreateIndex
CREATE INDEX "MailMessage_direction_status_nextAttemptAt_idx" ON "MailMessage"("direction", "status", "nextAttemptAt");

-- CreateIndex
CREATE INDEX "MailMessage_ticketId_idx" ON "MailMessage"("ticketId");

-- CreateIndex
CREATE INDEX "MailMessage_conversationId_idx" ON "MailMessage"("conversationId");

-- CreateIndex
CREATE INDEX "MailMessage_internetMessageId_idx" ON "MailMessage"("internetMessageId");

-- CreateIndex
CREATE INDEX "MailMessage_receivedAt_idx" ON "MailMessage"("receivedAt");

-- CreateIndex
CREATE UNIQUE INDEX "MailMessage_mailboxId_graphId_key" ON "MailMessage"("mailboxId", "graphId");

-- CreateIndex
CREATE UNIQUE INDEX "MailMessage_mailboxId_internetMessageId_key" ON "MailMessage"("mailboxId", "internetMessageId");

-- CreateIndex
CREATE UNIQUE INDEX "ReplyTemplate_name_key" ON "ReplyTemplate"("name");

-- AddForeignKey
ALTER TABLE "Notification" ADD CONSTRAINT "Notification_mailMessageId_fkey" FOREIGN KEY ("mailMessageId") REFERENCES "MailMessage"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "MailSyncState" ADD CONSTRAINT "MailSyncState_mailboxId_fkey" FOREIGN KEY ("mailboxId") REFERENCES "Mailbox"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "MailMessage" ADD CONSTRAINT "MailMessage_mailboxId_fkey" FOREIGN KEY ("mailboxId") REFERENCES "Mailbox"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "MailMessage" ADD CONSTRAINT "MailMessage_organizationId_fkey" FOREIGN KEY ("organizationId") REFERENCES "Organization"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "MailMessage" ADD CONSTRAINT "MailMessage_ticketId_organizationId_fkey" FOREIGN KEY ("ticketId", "organizationId") REFERENCES "Ticket"("id", "organizationId") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "MailMessage" ADD CONSTRAINT "MailMessage_commentId_ticketId_fkey" FOREIGN KEY ("commentId", "ticketId") REFERENCES "Comment"("id", "ticketId") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ReplyTemplate" ADD CONSTRAINT "ReplyTemplate_createdById_fkey" FOREIGN KEY ("createdById") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- ─────────────────────────── Handgeschriebene Ergänzungen ───────────────────────────

-- ─── Fachliche CHECK-Constraints ───
ALTER TABLE "Mailbox"
  ADD CONSTRAINT "Mailbox_address_lowercase" CHECK ("address" = lower("address"));

ALTER TABLE "MailMessage"
  -- Eingang und Ausgang haben getrennte Statuswerte (FAILED gibt es in beiden Richtungen).
  ADD CONSTRAINT "MailMessage_status_matches_direction" CHECK (
       ("direction" = 'INBOUND' AND "status" IN ('PROCESSED', 'UNASSIGNED', 'IGNORED', 'FAILED'))
    OR ("direction" = 'OUTBOUND' AND "status" IN ('QUEUED', 'SENDING', 'SENT', 'FAILED'))
  ),
  -- Zusammengesetzte Fremdschlüssel greifen nur, wenn alle Spalten gesetzt sind: Ein Ticket ohne Kunde
  -- bzw. eine Nachricht ohne Ticket würde die Kundentrennung umgehen.
  ADD CONSTRAINT "MailMessage_ticket_requires_organization" CHECK ("ticketId" IS NULL OR "organizationId" IS NOT NULL),
  ADD CONSTRAINT "MailMessage_comment_requires_ticket" CHECK ("commentId" IS NULL OR "ticketId" IS NOT NULL),
  ADD CONSTRAINT "MailMessage_attempts_non_negative" CHECK ("attempts" >= 0);

-- ─── Interne Notizen können niemals per E-Mail versendet werden ───
-- Eine ausgehende E-Mail gehört zwingend zu einer öffentlichen Antwort desselben Tickets. Da die
-- Sichtbarkeit einer Nachricht unveränderlich ist ("Comment_guard"), kann aus einer einmal zulässigen
-- Zuordnung nachträglich keine unzulässige werden. Die Richtung einer E-Mail ist ebenfalls unveränderlich.
CREATE FUNCTION sd_mail_message_guard() RETURNS trigger AS $$
DECLARE
  comment_visibility "CommentVisibility";
  comment_ticket TEXT;
BEGIN
  IF TG_OP = 'UPDATE' AND NEW."direction" IS DISTINCT FROM OLD."direction" THEN
    RAISE EXCEPTION 'Die Richtung einer E-Mail kann nicht geändert werden (MailMessage %)', OLD."id"
      USING ERRCODE = 'check_violation';
  END IF;
  IF NEW."direction" = 'OUTBOUND' THEN
    IF NEW."commentId" IS NULL OR NEW."ticketId" IS NULL THEN
      RAISE EXCEPTION 'Eine ausgehende E-Mail muss zu einer öffentlichen Antwort eines Tickets gehören (MailMessage %)', NEW."id"
        USING ERRCODE = 'check_violation';
    END IF;
    SELECT c."visibility", c."ticketId" INTO comment_visibility, comment_ticket
      FROM "Comment" c WHERE c."id" = NEW."commentId";
    IF NOT FOUND THEN
      RAISE EXCEPTION 'Die Nachricht zur ausgehenden E-Mail existiert nicht (MailMessage %)', NEW."id"
        USING ERRCODE = 'foreign_key_violation';
    END IF;
    IF comment_visibility <> 'PUBLIC' THEN
      RAISE EXCEPTION 'Interne Notizen können nicht per E-Mail versendet werden (MailMessage %, Comment %)', NEW."id", NEW."commentId"
        USING ERRCODE = 'check_violation';
    END IF;
    IF comment_ticket IS DISTINCT FROM NEW."ticketId" THEN
      RAISE EXCEPTION 'Eine ausgehende E-Mail muss zum Ticket ihrer Nachricht gehören (MailMessage %)', NEW."id"
        USING ERRCODE = 'check_violation';
    END IF;
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER "MailMessage_guard" BEFORE INSERT OR UPDATE ON "MailMessage"
  FOR EACH ROW EXECUTE FUNCTION sd_mail_message_guard();
