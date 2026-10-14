-- AlterTable
ALTER TABLE "Mailbox" ADD COLUMN     "acknowledgementEnabled" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN     "acknowledgementHtml" TEXT;

-- AlterTable
ALTER TABLE "MailMessage" ADD COLUMN     "isAcknowledgement" BOOLEAN NOT NULL DEFAULT false;

-- CreateIndex
CREATE INDEX "MailMessage_isAcknowledgement_createdAt_idx" ON "MailMessage"("isAcknowledgement", "createdAt");
