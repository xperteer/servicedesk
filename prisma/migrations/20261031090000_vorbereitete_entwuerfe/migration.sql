-- AlterTable
ALTER TABLE "AiSettings" ADD COLUMN     "prepareDrafts" BOOLEAN NOT NULL DEFAULT false;

-- AlterTable
ALTER TABLE "AiDraft" ADD COLUMN     "consumedAt" TIMESTAMP(3),
ADD COLUMN     "draftHtml" TEXT,
ADD COLUMN     "forCommentId" TEXT,
ADD COLUMN     "openQuestionsText" TEXT[] DEFAULT ARRAY[]::TEXT[],
ADD COLUMN     "prepared" BOOLEAN NOT NULL DEFAULT false;

-- CreateIndex
CREATE UNIQUE INDEX "AiDraft_forCommentId_key" ON "AiDraft"("forCommentId");
