-- AlterTable: Signatur-Anker je Kunde (Firmen-Zeile, wenn keine Grußzeile vorhanden ist)
ALTER TABLE "Organization" ADD COLUMN "signatureAnchor" TEXT;
