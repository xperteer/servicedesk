-- AlterEnum
ALTER TYPE "AiPurpose" ADD VALUE 'ATTACHMENT_OCR';

-- AlterTable: erkannter Text eines Bildanhangs
ALTER TABLE "Attachment" ADD COLUMN "ocrText" TEXT,
ADD COLUMN "ocrAt" TIMESTAMP(3);
