-- Signatur: Angaben je Mitarbeiter (Position, Telefon, Mobil) für die Platzhalter der E-Mail-Signatur.
ALTER TABLE "User" ADD COLUMN "jobTitle" TEXT;
ALTER TABLE "User" ADD COLUMN "phone" TEXT;
ALTER TABLE "User" ADD COLUMN "mobile" TEXT;
