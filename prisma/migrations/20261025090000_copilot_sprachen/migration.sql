-- Copilot-Antwortentwurf und Mehrsprachigkeit (Deutsch/Englisch) der Kundenkommunikation.

-- CreateEnum
CREATE TYPE "Language" AS ENUM ('DE', 'EN');

-- AlterEnum
-- Neue Zwecke für die Kostenübersicht. Die Werte werden in dieser Migration nicht verwendet (ADD VALUE ist in
-- einer Transaktion erlaubt, der neue Wert aber erst nach dem COMMIT nutzbar).
ALTER TYPE "AiPurpose" ADD VALUE 'COPILOT_DRAFT';
ALTER TYPE "AiPurpose" ADD VALUE 'COPILOT_REWRITE';

-- AlterTable
ALTER TABLE "Organization" ADD COLUMN     "defaultLanguage" "Language" NOT NULL DEFAULT 'DE';

-- AlterTable
ALTER TABLE "Contact" ADD COLUMN     "language" "Language";

-- AlterTable
ALTER TABLE "Mailbox" ADD COLUMN     "acknowledgementHtmlEn" TEXT,
ADD COLUMN     "signatureHtmlEn" TEXT;

-- AlterTable
ALTER TABLE "ReplyTemplate" ADD COLUMN     "bodyHtmlEn" TEXT;

-- AlterTable
ALTER TABLE "AiFeedback" ADD COLUMN     "draftId" TEXT,
ALTER COLUMN "analysisId" DROP NOT NULL;

-- AlterTable
ALTER TABLE "SurveySettings" ADD COLUMN     "bodyHtmlEn" TEXT;

-- CreateTable
CREATE TABLE "AiDraft" (
    "id" TEXT NOT NULL,
    "ticketId" TEXT NOT NULL,
    "organizationId" TEXT NOT NULL,
    "userId" TEXT,
    "tone" TEXT NOT NULL,
    "language" "Language" NOT NULL,
    "withInstruction" BOOLEAN NOT NULL DEFAULT false,
    "provider" "AiProvider",
    "model" TEXT,
    "aiCallId" TEXT,
    "sources" JSONB NOT NULL DEFAULT '[]',
    "confidence" DOUBLE PRECISION NOT NULL,
    "openQuestions" INTEGER NOT NULL DEFAULT 0,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "AiDraft_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "AiDraft_ticketId_createdAt_idx" ON "AiDraft"("ticketId", "createdAt");

-- CreateIndex
CREATE INDEX "AiDraft_createdAt_idx" ON "AiDraft"("createdAt");

-- CreateIndex
CREATE UNIQUE INDEX "AiFeedback_draftId_userId_key" ON "AiFeedback"("draftId", "userId");

-- AddForeignKey
ALTER TABLE "AiFeedback" ADD CONSTRAINT "AiFeedback_draftId_fkey" FOREIGN KEY ("draftId") REFERENCES "AiDraft"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AiDraft" ADD CONSTRAINT "AiDraft_ticketId_organizationId_fkey" FOREIGN KEY ("ticketId", "organizationId") REFERENCES "Ticket"("id", "organizationId") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AiDraft" ADD CONSTRAINT "AiDraft_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;


-- Rückmeldung gehört entweder zu einer Analyse oder zu einem Copilot-Entwurf – nie zu beidem, nie zu keinem.
ALTER TABLE "AiFeedback" ADD CONSTRAINT "AiFeedback_target_check" CHECK (("analysisId" IS NULL) <> ("draftId" IS NULL));

-- Sicherheit des Entwurfs zwischen 0 und 1, Ton aus der festen Liste.
ALTER TABLE "AiDraft" ADD CONSTRAINT "AiDraft_confidence_check" CHECK ("confidence" >= 0 AND "confidence" <= 1);
ALTER TABLE "AiDraft" ADD CONSTRAINT "AiDraft_tone_check" CHECK ("tone" IN ('FACTUAL', 'FRIENDLY', 'SHORT'));
