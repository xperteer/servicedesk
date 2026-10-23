-- Auswertung, Zufriedenheitsumfrage, Kontingent-Warnung und Antwortzeit-Versprechen (docs/AUSWERTUNG.md)
--
-- Teil 1 ist aus dem Prisma-Schema erzeugt, Teil 2 handgeschrieben (Regeln, die sich im Schema nicht ausdrücken lassen,
-- Teilindizes und das Nachtragen der Wiederöffnungen aus dem Audit-Log).

-- CreateEnum
CREATE TYPE "SatisfactionRating" AS ENUM ('SATISFIED', 'NEUTRAL', 'UNSATISFIED');

-- CreateEnum
CREATE TYPE "SurveyChannel" AS ENUM ('EMAIL', 'PORTAL');

-- AlterEnum (die neuen Werte werden in dieser Migration nicht verwendet – zulässig in derselben Transaktion)
ALTER TYPE "NotificationType" ADD VALUE 'SURVEY_UNSATISFIED';
ALTER TYPE "NotificationType" ADD VALUE 'QUOTA_WARNING';

-- AlterTable
ALTER TABLE "Organization" ADD COLUMN     "surveyOptOut" BOOLEAN NOT NULL DEFAULT false;

-- AlterTable
ALTER TABLE "Ticket" ADD COLUMN     "firstResponseBusinessMinutes" INTEGER,
ADD COLUMN     "reopenCount" INTEGER NOT NULL DEFAULT 0,
ADD COLUMN     "resolutionBusinessMinutes" INTEGER;

-- AlterTable
ALTER TABLE "Notification" ADD COLUMN     "organizationId" TEXT;

-- AlterTable
ALTER TABLE "MailMessage" ADD COLUMN     "isSurvey" BOOLEAN NOT NULL DEFAULT false;

-- CreateTable
CREATE TABLE "SatisfactionSurvey" (
    "id" TEXT NOT NULL,
    "ticketId" TEXT NOT NULL,
    "organizationId" TEXT NOT NULL,
    "contactId" TEXT NOT NULL,
    "channel" "SurveyChannel" NOT NULL,
    "commentId" TEXT,
    "sentAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "rating" "SatisfactionRating",
    "feedback" TEXT,
    "firstRespondedAt" TIMESTAMP(3),
    "respondedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "SatisfactionSurvey_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "SurveySettings" (
    "id" TEXT NOT NULL DEFAULT 'default',
    "enabled" BOOLEAN NOT NULL DEFAULT false,
    "intervalDays" INTEGER NOT NULL DEFAULT 14,
    "bodyHtml" TEXT,
    "tokenSecret" TEXT NOT NULL,
    "updatedById" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "SurveySettings_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "QuotaAlert" (
    "id" TEXT NOT NULL,
    "contractId" TEXT NOT NULL,
    "organizationId" TEXT NOT NULL,
    "periodStart" DATE NOT NULL,
    "threshold" INTEGER NOT NULL,
    "usedMinutes" INTEGER NOT NULL,
    "includedMinutes" INTEGER NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "QuotaAlert_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "SatisfactionSurvey_ticketId_key" ON "SatisfactionSurvey"("ticketId");

-- CreateIndex
CREATE UNIQUE INDEX "SatisfactionSurvey_commentId_key" ON "SatisfactionSurvey"("commentId");

-- CreateIndex
CREATE INDEX "SatisfactionSurvey_contactId_sentAt_idx" ON "SatisfactionSurvey"("contactId", "sentAt");

-- CreateIndex
CREATE INDEX "SatisfactionSurvey_respondedAt_idx" ON "SatisfactionSurvey"("respondedAt");

-- CreateIndex
CREATE INDEX "SatisfactionSurvey_organizationId_respondedAt_idx" ON "SatisfactionSurvey"("organizationId", "respondedAt");

-- CreateIndex
CREATE UNIQUE INDEX "SatisfactionSurvey_ticketId_organizationId_key" ON "SatisfactionSurvey"("ticketId", "organizationId");

-- CreateIndex
CREATE UNIQUE INDEX "QuotaAlert_contractId_periodStart_threshold_key" ON "QuotaAlert"("contractId", "periodStart", "threshold");

-- CreateIndex
CREATE INDEX "Ticket_organizationId_createdAt_idx" ON "Ticket"("organizationId", "createdAt");

-- CreateIndex
CREATE INDEX "Ticket_solvedAt_idx" ON "Ticket"("solvedAt");

-- CreateIndex
CREATE INDEX "Ticket_firstRespondedAt_idx" ON "Ticket"("firstRespondedAt");

-- AddForeignKey
ALTER TABLE "Notification" ADD CONSTRAINT "Notification_organizationId_fkey" FOREIGN KEY ("organizationId") REFERENCES "Organization"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "SatisfactionSurvey" ADD CONSTRAINT "SatisfactionSurvey_ticketId_organizationId_fkey" FOREIGN KEY ("ticketId", "organizationId") REFERENCES "Ticket"("id", "organizationId") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "SatisfactionSurvey" ADD CONSTRAINT "SatisfactionSurvey_organizationId_fkey" FOREIGN KEY ("organizationId") REFERENCES "Organization"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "SatisfactionSurvey" ADD CONSTRAINT "SatisfactionSurvey_contactId_organizationId_fkey" FOREIGN KEY ("contactId", "organizationId") REFERENCES "Contact"("id", "organizationId") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "SatisfactionSurvey" ADD CONSTRAINT "SatisfactionSurvey_commentId_fkey" FOREIGN KEY ("commentId") REFERENCES "Comment"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "QuotaAlert" ADD CONSTRAINT "QuotaAlert_contractId_fkey" FOREIGN KEY ("contractId") REFERENCES "SupportContract"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "QuotaAlert" ADD CONSTRAINT "QuotaAlert_organizationId_fkey" FOREIGN KEY ("organizationId") REFERENCES "Organization"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- ───────────────────────────── Teil 2: handgeschrieben ─────────────────────────────

-- Eine Umfrage ist entweder offen (ohne Bewertung) oder beantwortet (Bewertung, erste und letzte Antwort);
-- ein Kommentar gibt es nur zu einer Bewertung, höchstens 2000 Zeichen.
ALTER TABLE "SatisfactionSurvey"
  ADD CONSTRAINT "SatisfactionSurvey_response_complete" CHECK (
    ("rating" IS NULL AND "respondedAt" IS NULL AND "firstRespondedAt" IS NULL AND "feedback" IS NULL)
    OR ("rating" IS NOT NULL AND "respondedAt" IS NOT NULL AND "firstRespondedAt" IS NOT NULL AND "firstRespondedAt" <= "respondedAt")
  ),
  ADD CONSTRAINT "SatisfactionSurvey_feedback_length" CHECK ("feedback" IS NULL OR char_length("feedback") <= 2000),
  ADD CONSTRAINT "SatisfactionSurvey_expiry_after_send" CHECK ("expiresAt" > "sentAt"),
  -- Nur Umfragen per E-Mail haben eine Nachricht im Verlauf.
  ADD CONSTRAINT "SatisfactionSurvey_comment_only_email" CHECK ("commentId" IS NULL OR "channel" = 'EMAIL');

ALTER TABLE "SurveySettings"
  ADD CONSTRAINT "SurveySettings_singleton" CHECK ("id" = 'default'),
  ADD CONSTRAINT "SurveySettings_interval" CHECK ("intervalDays" BETWEEN 1 AND 365),
  ADD CONSTRAINT "SurveySettings_secret" CHECK (char_length("tokenSecret") >= 32);

ALTER TABLE "QuotaAlert"
  ADD CONSTRAINT "QuotaAlert_threshold" CHECK ("threshold" IN (80, 100));

-- Eine Umfrage-E-Mail ist eine ausgehende E-Mail eigener Art – weder Eingangsbestätigung noch Weiterleitung.
ALTER TABLE "MailMessage"
  ADD CONSTRAINT "MailMessage_survey_is_outbound" CHECK (NOT "isSurvey" OR ("direction" = 'OUTBOUND' AND NOT "isAcknowledgement" AND NOT "isForward"));

ALTER TABLE "Ticket"
  ADD CONSTRAINT "Ticket_metrics_non_negative" CHECK (
    "reopenCount" >= 0 AND COALESCE("firstResponseBusinessMinutes", 0) >= 0 AND COALESCE("resolutionBusinessMinutes", 0) >= 0
  );

-- Job `reports.metrics`: Tickets, deren Geschäftsminuten noch fehlen (klein, weil fast immer leer).
CREATE INDEX "Ticket_metrics_pending_idx" ON "Ticket" ("id")
  WHERE ("firstRespondedAt" IS NOT NULL AND "firstResponseBusinessMinutes" IS NULL)
     OR ("solvedAt" IS NOT NULL AND "resolutionBusinessMinutes" IS NULL);

-- Benachrichtigungen zu einem Kunden ohne Ticket (Kontingent-Warnung).
CREATE INDEX "Notification_organizationId_idx" ON "Notification" ("organizationId") WHERE "organizationId" IS NOT NULL;

-- Wiederöffnungen bisheriger Tickets aus dem Audit-Log nachtragen: Statuswechsel aus „Gelöst“ in einen offenen Status.
UPDATE "Ticket" t
   SET "reopenCount" = r.n
  FROM (
    SELECT a."ticketId", count(*)::int AS n
      FROM "AuditLog" a
     WHERE a."action" = 'ticket.update'
       AND a."ticketId" IS NOT NULL
       AND a."changes" -> 'status' ->> 'from' = 'SOLVED'
       AND a."changes" -> 'status' ->> 'to' NOT IN ('SOLVED', 'CLOSED')
     GROUP BY a."ticketId"
  ) r
 WHERE r."ticketId" = t."id";
