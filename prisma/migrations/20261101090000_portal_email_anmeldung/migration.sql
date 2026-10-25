-- AlterEnum
ALTER TYPE "AuthMethod" ADD VALUE 'EMAIL';

-- CreateTable
CREATE TABLE "PortalLoginCode" (
    "id" TEXT NOT NULL,
    "contactId" TEXT NOT NULL,
    "tokenHash" TEXT NOT NULL,
    "codeHash" TEXT NOT NULL,
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "usedAt" TIMESTAMP(3),
    "ip" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "PortalLoginCode_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "PortalLoginCode_tokenHash_key" ON "PortalLoginCode"("tokenHash");

-- CreateIndex
CREATE INDEX "PortalLoginCode_contactId_createdAt_idx" ON "PortalLoginCode"("contactId", "createdAt");

-- CreateIndex
CREATE INDEX "PortalLoginCode_expiresAt_idx" ON "PortalLoginCode"("expiresAt");

-- AddForeignKey
ALTER TABLE "PortalLoginCode" ADD CONSTRAINT "PortalLoginCode_contactId_fkey" FOREIGN KEY ("contactId") REFERENCES "Contact"("id") ON DELETE CASCADE ON UPDATE CASCADE;
