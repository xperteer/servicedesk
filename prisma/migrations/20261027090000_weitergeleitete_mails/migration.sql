-- Von Mitarbeitern weitergeleitete E-Mails: Zuordnung zum ursprünglichen Absender (docs/MAIL.md, Abschnitt 6.11).
-- Eingangsbestätigung für solche Tickets nur auf ausdrücklichen Wunsch (Standard: aus); an der eingegangenen E-Mail
-- die erkannte Weiterleitung und ob sie dem ursprünglichen Absender zugeordnet wurde.

-- AlterTable
ALTER TABLE "Mailbox" ADD COLUMN     "acknowledgeStaffForwards" BOOLEAN NOT NULL DEFAULT false;

-- AlterTable
ALTER TABLE "MailMessage" ADD COLUMN     "forwardOrigin" JSONB,
ADD COLUMN     "staffForward" BOOLEAN NOT NULL DEFAULT false;
