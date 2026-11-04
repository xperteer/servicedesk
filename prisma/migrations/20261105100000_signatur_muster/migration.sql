-- AlterEnum
ALTER TYPE "AiPurpose" ADD VALUE 'SIGNATURE_LEARN';

-- AlterTable
ALTER TABLE "Organization" ADD COLUMN "signatureMarker" TEXT,
ADD COLUMN "signatureMarkerAt" TIMESTAMP(3);
