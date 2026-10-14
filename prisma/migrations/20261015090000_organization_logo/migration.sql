-- CreateEnum
CREATE TYPE "OrganizationLogoSource" AS ENUM ('FETCHED', 'UPLOADED');

-- AlterTable
ALTER TABLE "Organization" ADD COLUMN     "logoAutoFetch" BOOLEAN NOT NULL DEFAULT true,
ADD COLUMN     "logoCheckedAt" TIMESTAMP(3),
ADD COLUMN     "logoDomain" TEXT,
ADD COLUMN     "logoError" TEXT,
ADD COLUMN     "logoFetchRequestedAt" TIMESTAMP(3),
ADD COLUMN     "logoMimeType" TEXT,
ADD COLUMN     "logoSha256" TEXT,
ADD COLUMN     "logoSizeBytes" INTEGER,
ADD COLUMN     "logoSource" "OrganizationLogoSource",
ADD COLUMN     "logoSourceUrl" TEXT,
ADD COLUMN     "logoStorageKey" TEXT,
ADD COLUMN     "logoUpdatedAt" TIMESTAMP(3);

-- CreateIndex
CREATE UNIQUE INDEX "Organization_logoStorageKey_key" ON "Organization"("logoStorageKey");
