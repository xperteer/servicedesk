-- Lösung eines Tickets (Lösungsart, Beschreibung), Lösungsmeldung an den Kunden und verzögerte Zufriedenheitsumfrage.

-- AlterEnum
ALTER TYPE "AiPurpose" ADD VALUE 'RESOLUTION_SUGGEST';

-- CreateEnum
CREATE TYPE "ResolutionRequirement" AS ENUM ('OFF', 'CODE', 'BOTH');

-- CreateTable
CREATE TABLE "ResolutionCode" (
    "id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "sortOrder" INTEGER NOT NULL DEFAULT 0,
    "isActive" BOOLEAN NOT NULL DEFAULT true,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ResolutionCode_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "ResolutionCode_name_key" ON "ResolutionCode"("name");

-- Vorschlag für die Lösungsarten (in der Verwaltung änder- und abschaltbar)
INSERT INTO "ResolutionCode" ("id", "name", "sortOrder", "updatedAt") VALUES
    ('resolution_bedienung', 'Bedienung/Schulung', 10, CURRENT_TIMESTAMP),
    ('resolution_konfiguration', 'Konfiguration angepasst', 20, CURRENT_TIMESTAMP),
    ('resolution_fehler', 'Fehler behoben', 30, CURRENT_TIMESTAMP),
    ('resolution_sap_hinweis', 'SAP-Hinweis/Patch', 40, CURRENT_TIMESTAMP),
    ('resolution_workaround', 'Workaround', 50, CURRENT_TIMESTAMP),
    ('resolution_daten', 'Datenkorrektur', 60, CURRENT_TIMESTAMP),
    ('resolution_kein_fehler', 'Kein Fehler', 70, CURRENT_TIMESTAMP),
    ('resolution_erledigt_kunde', 'Durch Kunden erledigt', 80, CURRENT_TIMESTAMP),
    ('resolution_duplikat', 'Duplikat', 90, CURRENT_TIMESTAMP);

-- AlterTable
ALTER TABLE "Ticket" ADD COLUMN "resolutionCodeId" TEXT,
ADD COLUMN "resolution" TEXT,
ADD COLUMN "surveyDueAt" TIMESTAMP(3);
CREATE INDEX "Ticket_surveyDueAt_idx" ON "Ticket"("surveyDueAt");
CREATE INDEX "Ticket_resolutionCodeId_idx" ON "Ticket"("resolutionCodeId");
ALTER TABLE "Ticket" ADD CONSTRAINT "Ticket_resolutionCodeId_fkey" FOREIGN KEY ("resolutionCodeId") REFERENCES "ResolutionCode"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AlterTable
ALTER TABLE "TicketSettings" ADD COLUMN "resolutionRequirement" "ResolutionRequirement" NOT NULL DEFAULT 'OFF',
ADD COLUMN "solvedNoticeEnabled" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN "solvedNoticeIncludeResolution" BOOLEAN NOT NULL DEFAULT true,
ADD COLUMN "solvedNoticeHtml" TEXT,
ADD COLUMN "solvedNoticeHtmlEn" TEXT;

-- AlterTable
ALTER TABLE "SurveySettings" ADD COLUMN "delayHours" INTEGER NOT NULL DEFAULT 0;
