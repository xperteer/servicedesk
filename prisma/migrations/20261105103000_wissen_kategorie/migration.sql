-- AlterTable: Kategorie der Wissensartikel (gliedert das Wissen im Kundenportal)
ALTER TABLE "KnowledgeArticle" ADD COLUMN "category" TEXT;
CREATE INDEX "KnowledgeArticle_category_idx" ON "KnowledgeArticle"("category");
