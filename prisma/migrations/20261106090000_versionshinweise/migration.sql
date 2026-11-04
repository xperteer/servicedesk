-- CreateEnum
CREATE TYPE "ReleaseNoteStatus" AS ENUM ('DRAFT', 'PUBLISHED');

-- CreateEnum
CREATE TYPE "ReleaseNoteAudience" AS ENUM ('ALL', 'SELECTED');

-- CreateTable
CREATE TABLE "ReleaseNote" (
    "id" TEXT NOT NULL,
    "product" TEXT NOT NULL,
    "version" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "summary" TEXT,
    "sections" JSONB NOT NULL,
    "status" "ReleaseNoteStatus" NOT NULL DEFAULT 'DRAFT',
    "audience" "ReleaseNoteAudience" NOT NULL DEFAULT 'ALL',
    "publishedAt" TIMESTAMP(3),
    "createdById" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ReleaseNote_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ReleaseNoteOrganization" (
    "noteId" TEXT NOT NULL,
    "organizationId" TEXT NOT NULL,

    CONSTRAINT "ReleaseNoteOrganization_pkey" PRIMARY KEY ("noteId", "organizationId")
);

-- CreateIndex
CREATE INDEX "ReleaseNote_status_publishedAt_idx" ON "ReleaseNote"("status", "publishedAt");

-- CreateIndex
CREATE INDEX "ReleaseNoteOrganization_organizationId_idx" ON "ReleaseNoteOrganization"("organizationId");

-- AddForeignKey
ALTER TABLE "ReleaseNoteOrganization" ADD CONSTRAINT "ReleaseNoteOrganization_noteId_fkey" FOREIGN KEY ("noteId") REFERENCES "ReleaseNote"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ReleaseNoteOrganization" ADD CONSTRAINT "ReleaseNoteOrganization_organizationId_fkey" FOREIGN KEY ("organizationId") REFERENCES "Organization"("id") ON DELETE CASCADE ON UPDATE CASCADE;
