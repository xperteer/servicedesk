-- Weiterleitung von Tickets an Dritte (z. B. Hersteller-Support) und Status „Wartet auf Dritte“.
--
-- Hinweis zu den Aufzählungstypen: Neue Werte bestehender Typen (ALTER TYPE … ADD VALUE) dürfen in derselben
-- Transaktion noch nicht verwendet werden. Die Prüfungen weiter unten vergleichen „authorType“ deshalb als Text;
-- die Triggerfunktionen werten ihre Vergleiche erst zur Laufzeit aus.

-- CreateEnum
CREATE TYPE "CommentForward" AS ENUM ('FORWARD', 'FORWARD_REPLY');

-- AlterEnum (Reihenfolge wie im Schema: „Wartet auf Dritte“ folgt auf „Wartet auf Kunde“ – wichtig für die Sortierung nach Status)
ALTER TYPE "TicketStatus" ADD VALUE 'WAITING_THIRD_PARTY' AFTER 'PENDING';

-- AlterEnum
ALTER TYPE "AuthorType" ADD VALUE 'THIRD_PARTY';

-- AlterEnum
ALTER TYPE "NotificationType" ADD VALUE 'FORWARD_REPLY';

-- AlterTable
ALTER TABLE "Comment" ADD COLUMN     "forward" "CommentForward";

-- AlterTable
ALTER TABLE "MailMessage" ADD COLUMN     "forwardAttachmentIds" TEXT[] DEFAULT ARRAY[]::TEXT[],
ADD COLUMN     "isForward" BOOLEAN NOT NULL DEFAULT false;

-- CreateTable
CREATE TABLE "ForwardTarget" (
    "id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "address" TEXT NOT NULL,
    "description" TEXT,
    "isActive" BOOLEAN NOT NULL DEFAULT true,
    "sortOrder" INTEGER NOT NULL DEFAULT 0,
    "createdById" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ForwardTarget_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "ForwardTarget_name_key" ON "ForwardTarget"("name");

-- CreateIndex
CREATE INDEX "MailMessage_ticketId_isForward_idx" ON "MailMessage"("ticketId", "isForward");

-- AddForeignKey
ALTER TABLE "ForwardTarget" ADD CONSTRAINT "ForwardTarget_createdById_fkey" FOREIGN KEY ("createdById") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- ─────────────────────────── Handgeschriebene Ergänzungen ───────────────────────────

-- ─── Weiterleitungen und Antworten Dritter sind immer intern ───
ALTER TABLE "Comment"
  ADD CONSTRAINT "Comment_forward_is_internal" CHECK ("forward" IS NULL OR "visibility" = 'INTERNAL'),
  -- Eine Weiterleitung schreibt ein Mitarbeiter, eine Antwort darauf stammt von einem Dritten – und Dritte schreiben nur Antworten auf Weiterleitungen.
  ADD CONSTRAINT "Comment_forward_author" CHECK (
        ("forward" IS DISTINCT FROM 'FORWARD' OR "authorType"::text = 'AGENT')
    AND ("forward" IS DISTINCT FROM 'FORWARD_REPLY' OR "authorType"::text = 'THIRD_PARTY')
    AND ("authorType"::text <> 'THIRD_PARTY' OR "forward" = 'FORWARD_REPLY')
  );

ALTER TABLE "MailMessage"
  -- Mitgesendete Anhänge gibt es nur bei ausgehenden Weiterleitungen.
  ADD CONSTRAINT "MailMessage_forward_attachments_only_for_forward" CHECK (
    cardinality(COALESCE("forwardAttachmentIds", ARRAY[]::TEXT[])) = 0 OR ("isForward" AND "direction" = 'OUTBOUND')
  );

ALTER TABLE "ForwardTarget"
  ADD CONSTRAINT "ForwardTarget_address_lowercase" CHECK ("address" = lower("address"));

-- ─── Sichtbarkeit und Art einer Nachricht sind unveränderlich ───
-- Erweitert um „forward“: Aus einer internen Notiz kann nachträglich keine Weiterleitung werden (und umgekehrt).
CREATE OR REPLACE FUNCTION sd_comment_guard() RETURNS trigger AS $$
BEGIN
  IF NEW."visibility" IS DISTINCT FROM OLD."visibility" THEN
    RAISE EXCEPTION 'Die Sichtbarkeit einer Nachricht kann nicht geändert werden (Comment %)', OLD."id"
      USING ERRCODE = 'check_violation';
  END IF;
  IF NEW."forward" IS DISTINCT FROM OLD."forward" THEN
    RAISE EXCEPTION 'Die Art einer Nachricht (Weiterleitung) kann nicht geändert werden (Comment %)', OLD."id"
      USING ERRCODE = 'check_violation';
  END IF;
  IF NEW."organizationId" IS DISTINCT FROM OLD."organizationId" THEN
    RAISE EXCEPTION 'Eine Nachricht kann nicht zu einem anderen Kunden verschoben werden (Comment %)', OLD."id"
      USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

-- ─── Interne Notizen können niemals per E-Mail versendet werden ───
-- Eine ausgehende E-Mail gehört zwingend
--   (a) zu einer öffentlichen Antwort desselben Tickets – oder
--   (b) als Weiterleitung („isForward“) zu einer Nachricht der Art FORWARD desselben Tickets. Diese ist intern, ihre
--       E-Mail geht ausschließlich an Dritte: Kein Empfänger darf Ansprechpartner des Kunden sein oder zu einer
--       E-Mail-Domain des Kunden gehören.
-- Eine gewöhnliche interne Notiz (forward IS NULL) kann damit auf keinem Weg versendet werden. Weil Sichtbarkeit und
-- Art einer Nachricht unveränderlich sind ("Comment_guard") und Richtung und – bei ausgehenden – „isForward“ einer E-Mail ebenso, kann aus
-- einer zulässigen Zuordnung nachträglich keine unzulässige werden.
CREATE OR REPLACE FUNCTION sd_mail_message_guard() RETURNS trigger AS $$
DECLARE
  comment_visibility "CommentVisibility";
  comment_forward "CommentForward";
  comment_ticket TEXT;
  customer_address TEXT;
BEGIN
  IF TG_OP = 'UPDATE' AND NEW."direction" IS DISTINCT FROM OLD."direction" THEN
    RAISE EXCEPTION 'Die Richtung einer E-Mail kann nicht geändert werden (MailMessage %)', OLD."id"
      USING ERRCODE = 'check_violation';
  END IF;
  -- Bei eingegangenen E-Mails ist „isForward“ ein Ergebnis der Zuordnung (eine fehlgeschlagene E-Mail wird erneut
  -- verarbeitet); bei ausgehenden entscheidet es über die zulässigen Empfänger und ist deshalb unveränderlich.
  IF TG_OP = 'UPDATE' AND NEW."direction" = 'OUTBOUND' AND NEW."isForward" IS DISTINCT FROM OLD."isForward" THEN
    RAISE EXCEPTION 'Ob eine ausgehende E-Mail eine Weiterleitung ist, kann nicht geändert werden (MailMessage %)', OLD."id"
      USING ERRCODE = 'check_violation';
  END IF;
  IF NEW."direction" = 'OUTBOUND' THEN
    IF NEW."commentId" IS NULL OR NEW."ticketId" IS NULL THEN
      RAISE EXCEPTION 'Eine ausgehende E-Mail muss zu einer öffentlichen Antwort oder Weiterleitung eines Tickets gehören (MailMessage %)', NEW."id"
        USING ERRCODE = 'check_violation';
    END IF;
    SELECT c."visibility", c."forward", c."ticketId" INTO comment_visibility, comment_forward, comment_ticket
      FROM "Comment" c WHERE c."id" = NEW."commentId";
    IF NOT FOUND THEN
      RAISE EXCEPTION 'Die Nachricht zur ausgehenden E-Mail existiert nicht (MailMessage %)', NEW."id"
        USING ERRCODE = 'foreign_key_violation';
    END IF;
    IF comment_ticket IS DISTINCT FROM NEW."ticketId" THEN
      RAISE EXCEPTION 'Eine ausgehende E-Mail muss zum Ticket ihrer Nachricht gehören (MailMessage %)', NEW."id"
        USING ERRCODE = 'check_violation';
    END IF;
    IF NEW."isForward" THEN
      IF comment_forward IS DISTINCT FROM 'FORWARD' THEN
        RAISE EXCEPTION 'Eine Weiterleitung muss zu einer Weiterleitungsnachricht gehören – interne Notizen können nicht per E-Mail versendet werden (MailMessage %, Comment %)', NEW."id", NEW."commentId"
          USING ERRCODE = 'check_violation';
      END IF;
      IF TG_OP = 'INSERT'
         OR NEW."toRecipients" IS DISTINCT FROM OLD."toRecipients"
         OR NEW."ccRecipients" IS DISTINCT FROM OLD."ccRecipients" THEN
        SELECT a.address INTO customer_address
          FROM (
            SELECT lower(r->>'address') AS address
              FROM jsonb_array_elements(COALESCE(NEW."toRecipients", '[]'::jsonb) || COALESCE(NEW."ccRecipients", '[]'::jsonb)) AS r
          ) a
          WHERE EXISTS (SELECT 1 FROM "Contact" ct WHERE ct."organizationId" = NEW."organizationId" AND lower(ct."email") = a.address)
             OR EXISTS (SELECT 1 FROM "Organization" o WHERE o."id" = NEW."organizationId" AND split_part(a.address, '@', 2) = ANY (SELECT lower(d) FROM unnest(o."domains") AS d))
          LIMIT 1;
        IF FOUND THEN
          RAISE EXCEPTION 'Eine Weiterleitung kann nicht an den Kunden des Tickets gehen (MailMessage %, Empfänger %)', NEW."id", customer_address
            USING ERRCODE = 'check_violation';
        END IF;
      END IF;
    ELSIF comment_visibility <> 'PUBLIC' THEN
      RAISE EXCEPTION 'Interne Notizen können nicht per E-Mail versendet werden (MailMessage %, Comment %)', NEW."id", NEW."commentId"
        USING ERRCODE = 'check_violation';
    END IF;
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;
