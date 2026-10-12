-- Handgeschriebene Ergänzungen, die sich im Prisma-Schema nicht ausdrücken lassen:
-- Startwert der Ticketnummern, CHECK-Constraints, partielle Unique-Indizes,
-- Trigger für Unveränderlichkeit und den Volltext-Suchindex.

-- ─── Ticketnummern beginnen bei 1000 ───
ALTER SEQUENCE "Ticket_number_seq" RESTART WITH 1000;

-- ─── Fachliche CHECK-Constraints ───
ALTER TABLE "Comment"
  ADD CONSTRAINT "Comment_contact_messages_are_public"
  CHECK ("authorType" <> 'CONTACT' OR "visibility" = 'PUBLIC');

ALTER TABLE "TicketLink"
  ADD CONSTRAINT "TicketLink_no_self_link" CHECK ("sourceId" <> "targetId");

ALTER TABLE "Ticket"
  ADD CONSTRAINT "Ticket_no_self_merge" CHECK ("mergedIntoId" IS NULL OR "mergedIntoId" <> "id");

ALTER TABLE "TimeEntry"
  ADD CONSTRAINT "TimeEntry_duration_positive" CHECK ("durationMinutes" > 0),
  ADD CONSTRAINT "TimeEntry_billable_minutes_consistent"
    CHECK ("billableMinutes" >= 0 AND ("billable" OR "billableMinutes" = 0)),
  ADD CONSTRAINT "TimeEntry_amounts_non_negative" CHECK ("hourlyRateCents" >= 0 AND "amountCents" >= 0),
  ADD CONSTRAINT "TimeEntry_export_requires_batch"
    CHECK (("status" = 'EXPORTED') = ("exportBatchId" IS NOT NULL));

ALTER TABLE "SupportContract"
  ADD CONSTRAINT "SupportContract_rounding_valid"
    CHECK ("roundingIncrementMinutes" BETWEEN 1 AND 240 AND "minimumMinutes" >= 0),
  ADD CONSTRAINT "SupportContract_validity_range" CHECK ("validTo" IS NULL OR "validTo" >= "validFrom");

ALTER TABLE "SlaPolicy"
  ADD CONSTRAINT "SlaPolicy_business_hours_valid"
    CHECK ("dayStartMinutes" >= 0 AND "dayEndMinutes" <= 1440 AND "dayStartMinutes" < "dayEndMinutes");

-- ─── Partielle Unique-Indizes ───
-- Höchstens ein Standardvertrag je Kunde.
CREATE UNIQUE INDEX "SupportContract_one_default_per_org"
  ON "SupportContract" ("organizationId") WHERE "isDefault";
-- Höchstens eine Standard-SLA-Richtlinie.
CREATE UNIQUE INDEX "SlaPolicy_one_default" ON "SlaPolicy" ("isDefault") WHERE "isDefault";
-- Höchstens ein laufender Timer je Benutzer.
CREATE UNIQUE INDEX "Timer_one_running_per_user" ON "Timer" ("userId") WHERE "state" = 'RUNNING';

-- ─── Sichtbarkeit von Nachrichten ist unveränderlich ───
-- Eine interne Notiz kann niemals nachträglich zu einer öffentlichen Antwort werden (und umgekehrt).
CREATE FUNCTION sd_comment_guard() RETURNS trigger AS $$
BEGIN
  IF NEW."visibility" IS DISTINCT FROM OLD."visibility" THEN
    RAISE EXCEPTION 'Die Sichtbarkeit einer Nachricht kann nicht geändert werden (Comment %)', OLD."id"
      USING ERRCODE = 'check_violation';
  END IF;
  IF NEW."organizationId" IS DISTINCT FROM OLD."organizationId" THEN
    RAISE EXCEPTION 'Eine Nachricht kann nicht zu einem anderen Kunden verschoben werden (Comment %)', OLD."id"
      USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER "Comment_guard" BEFORE UPDATE ON "Comment"
  FOR EACH ROW EXECUTE FUNCTION sd_comment_guard();

-- ─── Tickets wechseln nie den Kunden ───
CREATE FUNCTION sd_ticket_guard() RETURNS trigger AS $$
BEGIN
  IF NEW."organizationId" IS DISTINCT FROM OLD."organizationId" THEN
    RAISE EXCEPTION 'Ein Ticket kann nicht zu einem anderen Kunden verschoben werden (Ticket %)', OLD."id"
      USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER "Ticket_guard" BEFORE UPDATE ON "Ticket"
  FOR EACH ROW EXECUTE FUNCTION sd_ticket_guard();

-- ─── Audit-Log ist unveränderlich ───
CREATE FUNCTION sd_audit_immutable() RETURNS trigger AS $$
BEGIN
  RAISE EXCEPTION 'Einträge im Audit-Log können weder geändert noch gelöscht werden' USING ERRCODE = 'check_violation';
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER "AuditLog_immutable" BEFORE UPDATE OR DELETE ON "AuditLog"
  FOR EACH ROW EXECUTE FUNCTION sd_audit_immutable();

-- ─── Abrechnungsexporte sind unveränderlich ───
-- Der Stapel wird leer angelegt und genau einmal mit CSV und Prüfsumme befüllt; danach ist er gesperrt.
CREATE FUNCTION sd_export_batch_guard() RETURNS trigger AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'Abrechnungsexporte können nicht gelöscht werden (ExportBatch %)', OLD."id"
      USING ERRCODE = 'check_violation';
  END IF;
  IF OLD."csvSha256" <> '' THEN
    RAISE EXCEPTION 'Abrechnungsexporte können nicht geändert werden (ExportBatch %)', OLD."id"
      USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER "ExportBatch_guard" BEFORE UPDATE OR DELETE ON "ExportBatch"
  FOR EACH ROW EXECUTE FUNCTION sd_export_batch_guard();

-- ─── Exportierte Zeitbuchungen sind unveränderlich ───
-- Erlaubt bleibt nur das Umhängen auf ein anderes Ticket desselben Kunden (Zusammenführung).
CREATE FUNCTION sd_time_entry_guard() RETURNS trigger AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    IF OLD."status" = 'EXPORTED' THEN
      RAISE EXCEPTION 'Exportierte Zeitbuchungen können nicht gelöscht werden (TimeEntry %)', OLD."id"
        USING ERRCODE = 'check_violation';
    END IF;
    RETURN OLD;
  END IF;
  IF OLD."status" = 'EXPORTED' AND (
       NEW."status" IS DISTINCT FROM OLD."status"
    OR NEW."exportBatchId" IS DISTINCT FROM OLD."exportBatchId"
    OR NEW."organizationId" IS DISTINCT FROM OLD."organizationId"
    OR NEW."userId" IS DISTINCT FROM OLD."userId"
    OR NEW."serviceTypeId" IS DISTINCT FROM OLD."serviceTypeId"
    OR NEW."workDate" IS DISTINCT FROM OLD."workDate"
    OR NEW."durationMinutes" IS DISTINCT FROM OLD."durationMinutes"
    OR NEW."billableMinutes" IS DISTINCT FROM OLD."billableMinutes"
    OR NEW."billable" IS DISTINCT FROM OLD."billable"
    OR NEW."hourlyRateCents" IS DISTINCT FROM OLD."hourlyRateCents"
    OR NEW."amountCents" IS DISTINCT FROM OLD."amountCents"
    OR NEW."description" IS DISTINCT FROM OLD."description"
  ) THEN
    RAISE EXCEPTION 'Exportierte Zeitbuchungen können nicht geändert werden (TimeEntry %)', OLD."id"
      USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER "TimeEntry_guard" BEFORE UPDATE OR DELETE ON "TimeEntry"
  FOR EACH ROW EXECUTE FUNCTION sd_time_entry_guard();

-- ─── Volltext-Suchindex ───
-- Deutsche Wortstämme plus unveränderte Token ("simple"), damit technische Begriffe,
-- Fehlercodes und englische Wörter gefunden werden.
CREATE FUNCTION sd_search_document_tsv() RETURNS trigger AS $$
BEGIN
  NEW."tsv" :=
       setweight(to_tsvector('german', coalesce(NEW."title", '')), 'A')
    || setweight(to_tsvector('simple', coalesce(NEW."title", '')), 'A')
    || setweight(to_tsvector('german', coalesce(NEW."content", '')), 'B')
    || setweight(to_tsvector('simple', coalesce(NEW."content", '')), 'B');
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER "SearchDocument_tsv" BEFORE INSERT OR UPDATE OF "title", "content" ON "SearchDocument"
  FOR EACH ROW EXECUTE FUNCTION sd_search_document_tsv();
