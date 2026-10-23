-- Benachrichtigungen außerhalb der Anwendung (Web Push, E-Mail an Mitarbeiter), persönliche Einstellungen,
-- @Erwähnungen, Feiertage in der SLA-Berechnung und „Später senden“ (docs/BENACHRICHTIGUNGEN.md).
-- Anwesenheit im Ticket („… sieht sich das Ticket an“) liegt nur kurzlebig in Redis und braucht keine Tabelle.

-- CreateEnum
CREATE TYPE "NotificationDelivery" AS ENUM ('PENDING', 'SENT', 'SKIPPED', 'FAILED');

-- CreateEnum
CREATE TYPE "ScheduledReplyStatus" AS ENUM ('SCHEDULED', 'SENDING', 'PAUSED', 'SENT', 'CANCELED', 'FAILED');

-- AlterEnum
-- Neue Benachrichtigungsarten. PostgreSQL 16 erlaubt ADD VALUE in einer Transaktion; die neuen Werte werden in dieser
-- Migration bewusst nirgends verwendet (das wäre erst nach dem Abschluss der Transaktion zulässig).
ALTER TYPE "NotificationType" ADD VALUE 'MENTION';
ALTER TYPE "NotificationType" ADD VALUE 'SCHEDULED_REPLY_PAUSED';
ALTER TYPE "NotificationType" ADD VALUE 'SCHEDULED_REPLY_FAILED';
ALTER TYPE "NotificationType" ADD VALUE 'TEST';

-- AlterTable
ALTER TABLE "SlaPolicy" ADD COLUMN     "observeHolidays" BOOLEAN NOT NULL DEFAULT true;

-- AlterTable
ALTER TABLE "Notification" ADD COLUMN     "deliverAfter" TIMESTAMP(3),
ADD COLUMN     "deliveredAt" TIMESTAMP(3),
ADD COLUMN     "deliveryNote" TEXT,
ADD COLUMN     "emailStatus" "NotificationDelivery",
ADD COLUMN     "inApp" BOOLEAN NOT NULL DEFAULT true,
ADD COLUMN     "pushStatus" "NotificationDelivery";

-- CreateTable
CREATE TABLE "UserNotificationSettings" (
    "userId" TEXT NOT NULL,
    "channels" JSONB NOT NULL DEFAULT '{}',
    "quietHoursEnabled" BOOLEAN NOT NULL DEFAULT false,
    "quietStartMinutes" INTEGER NOT NULL DEFAULT 1200,
    "quietEndMinutes" INTEGER NOT NULL DEFAULT 420,
    "quietWeekends" BOOLEAN NOT NULL DEFAULT false,
    "urgentBypassesQuiet" BOOLEAN NOT NULL DEFAULT true,
    "timezone" TEXT NOT NULL DEFAULT 'Europe/Berlin',
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "UserNotificationSettings_pkey" PRIMARY KEY ("userId")
);

-- CreateTable
CREATE TABLE "PushSubscription" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "endpoint" TEXT NOT NULL,
    "p256dh" TEXT NOT NULL,
    "auth" TEXT NOT NULL,
    "label" TEXT NOT NULL,
    "userAgent" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "lastSuccessAt" TIMESTAMP(3),
    "lastFailureAt" TIMESTAMP(3),
    "failures" INTEGER NOT NULL DEFAULT 0,
    "lastError" TEXT,

    CONSTRAINT "PushSubscription_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "HolidaySettings" (
    "id" TEXT NOT NULL DEFAULT 'default',
    "statutoryEnabled" BOOLEAN NOT NULL DEFAULT true,
    "state" TEXT,
    "recomputeRequestedAt" TIMESTAMP(3),
    "lastRecomputeAt" TIMESTAMP(3),
    "lastRecomputeCount" INTEGER,
    "updatedById" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "HolidaySettings_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "CustomHoliday" (
    "id" TEXT NOT NULL,
    "date" DATE NOT NULL,
    "name" TEXT NOT NULL,
    "recurring" BOOLEAN NOT NULL DEFAULT false,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "CustomHoliday_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ScheduledReply" (
    "id" TEXT NOT NULL,
    "ticketId" TEXT NOT NULL,
    "organizationId" TEXT NOT NULL,
    "authorUserId" TEXT NOT NULL,
    "bodyHtml" TEXT NOT NULL,
    "attachmentIds" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "sendEmail" BOOLEAN NOT NULL DEFAULT false,
    "emailTo" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "emailCc" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "setStatus" "TicketStatus",
    "sendAt" TIMESTAMP(3) NOT NULL,
    "status" "ScheduledReplyStatus" NOT NULL DEFAULT 'SCHEDULED',
    "statusReason" TEXT,
    "plannedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "commentId" TEXT,
    "sentAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ScheduledReply_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "PushSubscription_endpoint_key" ON "PushSubscription"("endpoint");

-- CreateIndex
CREATE INDEX "PushSubscription_userId_idx" ON "PushSubscription"("userId");

-- CreateIndex
CREATE INDEX "CustomHoliday_date_idx" ON "CustomHoliday"("date");

-- CreateIndex
CREATE UNIQUE INDEX "ScheduledReply_commentId_key" ON "ScheduledReply"("commentId");

-- CreateIndex
CREATE INDEX "ScheduledReply_status_sendAt_idx" ON "ScheduledReply"("status", "sendAt");

-- CreateIndex
CREATE INDEX "ScheduledReply_ticketId_status_idx" ON "ScheduledReply"("ticketId", "status");

-- CreateIndex
CREATE INDEX "Notification_deliverAfter_idx" ON "Notification"("deliverAfter");

-- AddForeignKey
ALTER TABLE "UserNotificationSettings" ADD CONSTRAINT "UserNotificationSettings_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PushSubscription" ADD CONSTRAINT "PushSubscription_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ScheduledReply" ADD CONSTRAINT "ScheduledReply_ticketId_organizationId_fkey" FOREIGN KEY ("ticketId", "organizationId") REFERENCES "Ticket"("id", "organizationId") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ScheduledReply" ADD CONSTRAINT "ScheduledReply_authorUserId_fkey" FOREIGN KEY ("authorUserId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ScheduledReply" ADD CONSTRAINT "ScheduledReply_commentId_fkey" FOREIGN KEY ("commentId") REFERENCES "Comment"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- ─── Handgeschrieben: Regeln, die sich im Prisma-Schema nicht ausdrücken lassen ───

-- Feiertagskalender: genau eine Zeile.
ALTER TABLE "HolidaySettings" ADD CONSTRAINT "HolidaySettings_singleton" CHECK ("id" = 'default');
-- Bundesland als Kürzel (ISO 3166-2 ohne „DE-“).
ALTER TABLE "HolidaySettings" ADD CONSTRAINT "HolidaySettings_state" CHECK ("state" IS NULL OR "state" IN ('BW','BY','BE','BB','HB','HH','HE','MV','NI','NW','RP','SL','SN','ST','SH','TH'));
-- Vorgabe: bundesweite gesetzliche Feiertage. Die Fristen offener Tickets berechnet der Worker einmal neu
-- (Job `sla.recompute`), damit sie dieselben Regeln wie neue Tickets verwenden.
INSERT INTO "HolidaySettings" ("id", "statutoryEnabled", "recomputeRequestedAt", "updatedAt") VALUES ('default', true, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP);
-- Durchgehende Richtlinien (7 Tage, 00:00–24:00) kennen keine Feiertage.
UPDATE "SlaPolicy" SET "observeHolidays" = false WHERE "dayStartMinutes" = 0 AND "dayEndMinutes" = 1440 AND cardinality("workdays") = 7;

-- Ruhezeiten: Minuten eines Tages.
ALTER TABLE "UserNotificationSettings" ADD CONSTRAINT "UserNotificationSettings_quiet_minutes" CHECK ("quietStartMinutes" BETWEEN 0 AND 1439 AND "quietEndMinutes" BETWEEN 0 AND 1439);

-- Push-Abonnements nur mit http(s)-Adresse (die Anwendung verlangt in Produktion https und bekannte Push-Dienste).
ALTER TABLE "PushSubscription" ADD CONSTRAINT "PushSubscription_endpoint_http" CHECK ("endpoint" ~ '^https?://');

-- Geplante Antworten: nie „Neu“ oder „Geschlossen“ als Folgestatus; gesendet heißt mit Sendezeitpunkt.
ALTER TABLE "ScheduledReply" ADD CONSTRAINT "ScheduledReply_set_status" CHECK ("setStatus" IS NULL OR "setStatus" NOT IN ('NEW', 'CLOSED'));
ALTER TABLE "ScheduledReply" ADD CONSTRAINT "ScheduledReply_sent_at" CHECK ("status" <> 'SENT' OR "sentAt" IS NOT NULL);
-- E-Mail-Versand nur mit mindestens einem Empfänger.
ALTER TABLE "ScheduledReply" ADD CONSTRAINT "ScheduledReply_email_recipients" CHECK (NOT "sendEmail" OR cardinality("emailTo") > 0);
