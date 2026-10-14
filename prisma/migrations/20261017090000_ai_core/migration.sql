-- Phase 3: KI-Kern – KI-Gateway (Einstellungen, Preise, Aufrufprotokoll), Ticket-Analyse, Rückmeldungen,
-- Wissensartikel, Datenschutzregel je Kunde und Embeddings im Suchindex (pgvector).

-- Handgeschrieben: pgvector. Die Erweiterung anzulegen erfordert einen Superuser. Auf dem Host legt sie
-- infra/host/install.sh als Benutzer „postgres“ vor dem Migrationslauf an; dann ist diese Zeile wirkungslos
-- (IF NOT EXISTS prüft vor den Rechten). Im Docker-Image ist der Datenbankbenutzer selbst Superuser.
CREATE EXTENSION IF NOT EXISTS vector;

-- CreateEnum
CREATE TYPE "AiProcessingPolicy" AS ENUM ('ALLOWED', 'DISABLED');

-- CreateEnum
CREATE TYPE "AiProvider" AS ENUM ('BEDROCK', 'ANTHROPIC', 'AZURE_OPENAI');

-- CreateEnum
CREATE TYPE "AiPurpose" AS ENUM ('TICKET_ANALYSIS', 'KNOWLEDGE_DRAFT', 'EMBEDDING_INDEX', 'EMBEDDING_QUERY', 'CONNECTION_TEST');

-- CreateEnum
CREATE TYPE "AiCallStatus" AS ENUM ('SUCCESS', 'ERROR');

-- CreateEnum
CREATE TYPE "TicketAnalysisStatus" AS ENUM ('PENDING', 'SUCCEEDED', 'FAILED');

-- CreateEnum
CREATE TYPE "AiTrigger" AS ENUM ('AUTO', 'MANUAL');

-- CreateEnum
CREATE TYPE "AiFeedbackRating" AS ENUM ('UP', 'DOWN');

-- CreateEnum
CREATE TYPE "KnowledgeArticleStatus" AS ENUM ('DRAFT', 'RELEASED', 'OUTDATED');

-- AlterEnum
ALTER TYPE "SearchSourceType" ADD VALUE 'KNOWLEDGE_ARTICLE';

-- AlterTable
ALTER TABLE "Organization" ADD COLUMN     "aiProcessing" "AiProcessingPolicy" NOT NULL DEFAULT 'ALLOWED',
ADD COLUMN     "aiProcessingChangedAt" TIMESTAMP(3);

-- AlterTable
ALTER TABLE "SearchDocument" ADD COLUMN     "embeddedAt" TIMESTAMP(3),
ADD COLUMN     "embedding" vector(1536),
ADD COLUMN     "embeddingDirty" BOOLEAN NOT NULL DEFAULT true,
ADD COLUMN     "embeddingHash" TEXT,
ADD COLUMN     "embeddingModel" TEXT;

-- CreateTable
CREATE TABLE "AiSettings" (
    "id" TEXT NOT NULL DEFAULT 'default',
    "enabled" BOOLEAN NOT NULL DEFAULT false,
    "autoAnalysis" BOOLEAN NOT NULL DEFAULT true,
    "llmProvider" "AiProvider",
    "bedrockRegion" TEXT NOT NULL DEFAULT 'eu-central-1',
    "bedrockModelId" TEXT,
    "bedrockAccessKeyIdEncrypted" TEXT,
    "bedrockAccessKeyIdLast4" TEXT,
    "bedrockSecretKeyEncrypted" TEXT,
    "bedrockKeysUpdatedAt" TIMESTAMP(3),
    "anthropicModelId" TEXT,
    "anthropicApiKeyEncrypted" TEXT,
    "anthropicApiKeyLast4" TEXT,
    "anthropicApiKeyUpdatedAt" TIMESTAMP(3),
    "embeddingEndpoint" TEXT,
    "embeddingDeployment" TEXT,
    "embeddingApiVersion" TEXT,
    "embeddingApiKeyEncrypted" TEXT,
    "embeddingApiKeyLast4" TEXT,
    "embeddingApiKeyUpdatedAt" TIMESTAMP(3),
    "currency" TEXT NOT NULL DEFAULT 'EUR',
    "monthlyBudgetCents" INTEGER,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "AiSettings_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "AiModelPrice" (
    "id" TEXT NOT NULL,
    "provider" "AiProvider" NOT NULL,
    "model" TEXT NOT NULL,
    "inputPer1M" INTEGER NOT NULL,
    "outputPer1M" INTEGER NOT NULL DEFAULT 0,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "AiModelPrice_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "AiCall" (
    "id" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "provider" "AiProvider" NOT NULL,
    "model" TEXT NOT NULL,
    "purpose" "AiPurpose" NOT NULL,
    "status" "AiCallStatus" NOT NULL,
    "organizationId" TEXT,
    "ticketId" TEXT,
    "userId" TEXT,
    "inputTokens" INTEGER NOT NULL DEFAULT 0,
    "outputTokens" INTEGER NOT NULL DEFAULT 0,
    "durationMs" INTEGER NOT NULL DEFAULT 0,
    "costMicros" INTEGER,
    "currency" TEXT,
    "errorMessage" TEXT,

    CONSTRAINT "AiCall_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "TicketAnalysis" (
    "id" TEXT NOT NULL,
    "ticketId" TEXT NOT NULL,
    "organizationId" TEXT NOT NULL,
    "version" INTEGER NOT NULL,
    "status" "TicketAnalysisStatus" NOT NULL DEFAULT 'PENDING',
    "trigger" "AiTrigger" NOT NULL,
    "requestedById" TEXT,
    "provider" "AiProvider",
    "model" TEXT,
    "aiCallId" TEXT,
    "result" JSONB,
    "sources" JSONB NOT NULL DEFAULT '[]',
    "error" TEXT,
    "appliedFields" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "startedAt" TIMESTAMP(3),
    "finishedAt" TIMESTAMP(3),

    CONSTRAINT "TicketAnalysis_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "AiFeedback" (
    "id" TEXT NOT NULL,
    "analysisId" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "rating" "AiFeedbackRating" NOT NULL,
    "comment" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "AiFeedback_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "KnowledgeArticle" (
    "id" TEXT NOT NULL,
    "number" SERIAL NOT NULL,
    "title" TEXT NOT NULL,
    "bodyHtml" TEXT NOT NULL,
    "bodyText" TEXT NOT NULL,
    "status" "KnowledgeArticleStatus" NOT NULL DEFAULT 'DRAFT',
    "organizationId" TEXT,
    "tags" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "authorId" TEXT,
    "updatedById" TEXT,
    "sourceTicketId" TEXT,
    "aiGenerated" BOOLEAN NOT NULL DEFAULT false,
    "releasedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "KnowledgeArticle_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "AiModelPrice_provider_model_key" ON "AiModelPrice"("provider", "model");

-- CreateIndex
CREATE INDEX "AiCall_createdAt_idx" ON "AiCall"("createdAt");

-- CreateIndex
CREATE INDEX "AiCall_organizationId_createdAt_idx" ON "AiCall"("organizationId", "createdAt");

-- CreateIndex
CREATE INDEX "TicketAnalysis_status_createdAt_idx" ON "TicketAnalysis"("status", "createdAt");

-- CreateIndex
CREATE UNIQUE INDEX "TicketAnalysis_ticketId_version_key" ON "TicketAnalysis"("ticketId", "version");

-- CreateIndex
CREATE UNIQUE INDEX "AiFeedback_analysisId_userId_key" ON "AiFeedback"("analysisId", "userId");

-- CreateIndex
CREATE UNIQUE INDEX "KnowledgeArticle_number_key" ON "KnowledgeArticle"("number");

-- CreateIndex
CREATE INDEX "KnowledgeArticle_status_updatedAt_idx" ON "KnowledgeArticle"("status", "updatedAt");

-- CreateIndex
CREATE INDEX "KnowledgeArticle_organizationId_idx" ON "KnowledgeArticle"("organizationId");

-- AddForeignKey
ALTER TABLE "TicketAnalysis" ADD CONSTRAINT "TicketAnalysis_ticketId_organizationId_fkey" FOREIGN KEY ("ticketId", "organizationId") REFERENCES "Ticket"("id", "organizationId") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "TicketAnalysis" ADD CONSTRAINT "TicketAnalysis_requestedById_fkey" FOREIGN KEY ("requestedById") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AiFeedback" ADD CONSTRAINT "AiFeedback_analysisId_fkey" FOREIGN KEY ("analysisId") REFERENCES "TicketAnalysis"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AiFeedback" ADD CONSTRAINT "AiFeedback_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "KnowledgeArticle" ADD CONSTRAINT "KnowledgeArticle_organizationId_fkey" FOREIGN KEY ("organizationId") REFERENCES "Organization"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "KnowledgeArticle" ADD CONSTRAINT "KnowledgeArticle_authorId_fkey" FOREIGN KEY ("authorId") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "KnowledgeArticle" ADD CONSTRAINT "KnowledgeArticle_updatedById_fkey" FOREIGN KEY ("updatedById") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "KnowledgeArticle" ADD CONSTRAINT "KnowledgeArticle_sourceTicketId_fkey" FOREIGN KEY ("sourceTicketId") REFERENCES "Ticket"("id") ON DELETE SET NULL ON UPDATE CASCADE;


-- ───────────── Handgeschrieben (im Prisma-Schema nicht ausdrückbar) ─────────────

-- Die KI-Einstellungen gibt es genau einmal.
ALTER TABLE "AiSettings" ADD CONSTRAINT "AiSettings_singleton" CHECK ("id" = 'default');
ALTER TABLE "AiSettings" ADD CONSTRAINT "AiSettings_currency" CHECK ("currency" IN ('EUR', 'USD'));
ALTER TABLE "AiSettings" ADD CONSTRAINT "AiSettings_budget_positive" CHECK ("monthlyBudgetCents" IS NULL OR "monthlyBudgetCents" > 0);
ALTER TABLE "AiSettings" ADD CONSTRAINT "AiSettings_llm_provider" CHECK ("llmProvider" IS NULL OR "llmProvider" IN ('BEDROCK', 'ANTHROPIC'));
ALTER TABLE "AiModelPrice" ADD CONSTRAINT "AiModelPrice_not_negative" CHECK ("inputPer1M" >= 0 AND "outputPer1M" >= 0);
ALTER TABLE "AiCall" ADD CONSTRAINT "AiCall_tokens_not_negative" CHECK ("inputTokens" >= 0 AND "outputTokens" >= 0 AND "durationMs" >= 0);
ALTER TABLE "TicketAnalysis" ADD CONSTRAINT "TicketAnalysis_result_when_succeeded" CHECK ("status" <> 'SUCCEEDED' OR "result" IS NOT NULL);

-- Nachrichten erhalten kein Embedding – nur Tickets (als Ganzes) und Wissensartikel.
ALTER TABLE "SearchDocument" ADD CONSTRAINT "SearchDocument_embedding_source" CHECK ("embedding" IS NULL OR "sourceType" <> 'COMMENT');

-- Vektorsuche (Kosinus-Abstand) und die Warteschlange des Worker-Jobs „ai.embeddings“.
CREATE INDEX "SearchDocument_embedding_hnsw_idx" ON "SearchDocument" USING hnsw ("embedding" vector_cosine_ops);
CREATE INDEX "SearchDocument_embedding_dirty_idx" ON "SearchDocument" ("updatedAt") WHERE "embeddingDirty" AND "sourceType" <> 'COMMENT';

-- Datenschutz je Kunde, als letzte Instanz in der Datenbank (Service: modules/ai/policy.ts):
--  1. Für Kunden mit aiProcessing = DISABLED gibt es kein Embedding – ein Schreibversuch scheitert.
--  2. Wechselt ein Kunde auf DISABLED, werden seine Embeddings sofort entfernt; zurück auf ALLOWED werden sie
--     zur Neuberechnung vorgemerkt.
CREATE OR REPLACE FUNCTION sd_search_document_embedding_guard() RETURNS trigger AS $$
BEGIN
  IF NEW."embedding" IS NOT NULL AND NEW."organizationId" IS NOT NULL AND EXISTS (
    SELECT 1 FROM "Organization" o WHERE o."id" = NEW."organizationId" AND o."aiProcessing" = 'DISABLED'
  ) THEN
    RAISE EXCEPTION 'Für diesen Kunden ist die KI-Verarbeitung ausgeschaltet – kein Embedding zulässig.'
      USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER "SearchDocument_embedding_guard" BEFORE INSERT OR UPDATE OF "embedding", "organizationId" ON "SearchDocument"
  FOR EACH ROW EXECUTE FUNCTION sd_search_document_embedding_guard();

CREATE OR REPLACE FUNCTION sd_organization_ai_policy() RETURNS trigger AS $$
BEGIN
  IF NEW."aiProcessing" = 'DISABLED' THEN
    UPDATE "SearchDocument"
      SET "embedding" = NULL, "embeddingModel" = NULL, "embeddingHash" = NULL, "embeddedAt" = NULL, "embeddingDirty" = false
      WHERE "organizationId" = NEW."id" AND ("embedding" IS NOT NULL OR "embeddingDirty");
  ELSE
    UPDATE "SearchDocument" SET "embeddingDirty" = true
      WHERE "organizationId" = NEW."id" AND "sourceType" <> 'COMMENT' AND "embedding" IS NULL;
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER "Organization_ai_policy" AFTER UPDATE OF "aiProcessing" ON "Organization"
  FOR EACH ROW WHEN (OLD."aiProcessing" IS DISTINCT FROM NEW."aiProcessing") EXECUTE FUNCTION sd_organization_ai_policy();
