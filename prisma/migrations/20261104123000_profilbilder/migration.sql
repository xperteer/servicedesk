-- AlterTable: Profilbild je Benutzer (Datei in der Ablage, Prüfsumme und Zeitpunkt wie bei Kundenlogos)
ALTER TABLE "User" ADD COLUMN "avatarStorageKey" TEXT,
ADD COLUMN "avatarMimeType" TEXT,
ADD COLUMN "avatarSha256" TEXT,
ADD COLUMN "avatarUpdatedAt" TIMESTAMP(3);
