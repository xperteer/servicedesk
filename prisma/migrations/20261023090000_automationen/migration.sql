-- Regeln und Makros (docs/AUTOMATIONEN.md): Regeln mit Auslöser, Bedingungen und Aktionen samt Ausführungsprotokoll,
-- Makros (persönlich oder geteilt), VIP-Kennzeichen am Kunden, Zeitpunkt des letzten Statuswechsels am Ticket und die
-- Kennzeichnung von Nachrichten, die eine Regel geschrieben hat.
--
-- Hinweis zu den Aufzählungstypen: Der neue Wert „RULE_NOTIFICATION“ (ALTER TYPE … ADD VALUE) wird in dieser
-- Migration nicht verwendet – das wäre in derselben Transaktion nicht zulässig.

-- CreateEnum
CREATE TYPE "AutomationTrigger" AS ENUM ('TICKET_CREATED', 'TICKET_UPDATED', 'CUSTOMER_MESSAGE', 'TIME_ELAPSED');

-- CreateEnum
CREATE TYPE "AutomationExecutionStatus" AS ENUM ('APPLIED', 'SKIPPED', 'FAILED');

-- AlterEnum
ALTER TYPE "NotificationType" ADD VALUE 'RULE_NOTIFICATION';

-- AlterTable
ALTER TABLE "Organization" ADD COLUMN     "isVip" BOOLEAN NOT NULL DEFAULT false;

-- AlterTable
ALTER TABLE "Ticket" ADD COLUMN     "statusChangedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP;

-- AlterTable
ALTER TABLE "Comment" ADD COLUMN     "ruleId" TEXT,
ADD COLUMN     "ruleName" TEXT;

-- CreateTable
CREATE TABLE "AutomationRule" (
    "id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "description" TEXT,
    "isActive" BOOLEAN NOT NULL DEFAULT false,
    "position" INTEGER NOT NULL DEFAULT 0,
    "trigger" "AutomationTrigger" NOT NULL,
    "triggerConfig" JSONB NOT NULL DEFAULT '{}',
    "conditions" JSONB NOT NULL DEFAULT '{"all":[],"any":[]}',
    "actions" JSONB NOT NULL DEFAULT '[]',
    "allowCustomerEmail" BOOLEAN NOT NULL DEFAULT false,
    "allowAutoSolve" BOOLEAN NOT NULL DEFAULT false,
    "roundRobinLastUserId" TEXT,
    "lastRunAt" TIMESTAMP(3),
    "createdById" TEXT,
    "updatedById" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "AutomationRule_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "AutomationRuleExecution" (
    "id" TEXT NOT NULL,
    "ruleId" TEXT NOT NULL,
    "ticketId" TEXT,
    "ticketNumber" INTEGER,
    "organizationId" TEXT,
    "dedupeKey" TEXT,
    "trigger" "AutomationTrigger" NOT NULL,
    "status" "AutomationExecutionStatus" NOT NULL,
    "summary" JSONB NOT NULL DEFAULT '[]',
    "error" TEXT,
    "at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "AutomationRuleExecution_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Macro" (
    "id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "description" TEXT,
    "ownerId" TEXT,
    "actions" JSONB NOT NULL DEFAULT '{}',
    "isActive" BOOLEAN NOT NULL DEFAULT true,
    "position" INTEGER NOT NULL DEFAULT 0,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "Macro_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "AutomationRule_trigger_isActive_position_idx" ON "AutomationRule"("trigger", "isActive", "position");

-- CreateIndex
CREATE UNIQUE INDEX "AutomationRuleExecution_dedupeKey_key" ON "AutomationRuleExecution"("dedupeKey");

-- CreateIndex
CREATE INDEX "AutomationRuleExecution_ruleId_at_idx" ON "AutomationRuleExecution"("ruleId", "at");

-- CreateIndex
CREATE INDEX "AutomationRuleExecution_ticketId_at_idx" ON "AutomationRuleExecution"("ticketId", "at");

-- CreateIndex
CREATE INDEX "Macro_ownerId_idx" ON "Macro"("ownerId");

-- AddForeignKey
ALTER TABLE "Comment" ADD CONSTRAINT "Comment_ruleId_fkey" FOREIGN KEY ("ruleId") REFERENCES "AutomationRule"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AutomationRuleExecution" ADD CONSTRAINT "AutomationRuleExecution_ruleId_fkey" FOREIGN KEY ("ruleId") REFERENCES "AutomationRule"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AutomationRuleExecution" ADD CONSTRAINT "AutomationRuleExecution_ticketId_fkey" FOREIGN KEY ("ticketId") REFERENCES "Ticket"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Macro" ADD CONSTRAINT "Macro_ownerId_fkey" FOREIGN KEY ("ownerId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- ─────────────────────────── Handgeschriebene Ergänzungen ───────────────────────────

-- Zeitpunkt des letzten Statuswechsels für bestehende Tickets: aus dem Audit-Log (letzte Änderung des Status), bei
-- zusammengeführten bzw. geschlossenen Tickets ohne solchen Eintrag der Abschluss, sonst die Anlage.
UPDATE "Ticket" t SET "statusChangedAt" = COALESCE(
  (SELECT max(a."at") FROM "AuditLog" a WHERE a."ticketId" = t."id" AND a."action" = 'ticket.update' AND a."changes" ? 'status'),
  CASE WHEN t."status" = 'CLOSED' THEN t."closedAt" END,
  t."createdAt"
);

-- Nur Nachrichten des Systems tragen eine Regel; ein Verweis auf eine Regel hat immer auch ihren Namen
-- (der Name bleibt, wenn die Regel gelöscht wird und der Verweis entfällt).
ALTER TABLE "Comment"
  ADD CONSTRAINT "Comment_rule_is_system" CHECK (("ruleName" IS NULL OR "authorType" = 'SYSTEM') AND ("ruleId" IS NULL OR "ruleName" IS NOT NULL));

-- Ausführungen haben je nach Ergebnis einen Fehlertext (nur FAILED).
ALTER TABLE "AutomationRuleExecution"
  ADD CONSTRAINT "AutomationRuleExecution_error_when_failed" CHECK (("status" = 'FAILED') = ("error" IS NOT NULL));

-- Vorschläge: drei sinnvolle Regeln, AUSGESCHALTET – nur wenn es noch keine Regeln gibt (einmalig mit dieser
-- Migration; ein späteres Löschen durch einen Administrator wird nicht rückgängig gemacht). Die Erinnerung an den
-- Kunden sendet erst, wenn ein Administrator die Regel einschaltet UND den E-Mail-Versand ausdrücklich freigibt.
DO $$
DECLARE
  tpl TEXT;
  ts TIMESTAMP(3) := (now() AT TIME ZONE 'UTC');
BEGIN
  IF NOT EXISTS (SELECT 1 FROM "AutomationRule") THEN
    INSERT INTO "ReplyTemplate" ("id", "name", "bodyHtml", "isActive", "sortOrder", "createdAt", "updatedAt")
    VALUES (
      'tpl_erinnerung_rueckmeldung',
      'Erinnerung: Rückmeldung ausstehend',
      '<p>Guten Tag,</p><p>wir warten noch auf Ihre Rückmeldung zu diesem Anliegen. Damit wir weiterhelfen können, antworten Sie bitte einfach auf diese E-Mail.</p><p>Hat sich die Angelegenheit inzwischen erledigt, geben Sie uns gern kurz Bescheid – dann schließen wir das Ticket.</p><p>Mit freundlichen Grüßen</p>',
      true, 900, ts, ts
    )
    ON CONFLICT ("name") DO NOTHING;
    SELECT "id" INTO tpl FROM "ReplyTemplate" WHERE "name" = 'Erinnerung: Rückmeldung ausstehend';

    INSERT INTO "AutomationRule" ("id", "name", "description", "isActive", "position", "trigger", "triggerConfig", "conditions", "actions", "allowCustomerEmail", "allowAutoSolve", "createdAt", "updatedAt")
    VALUES
      ('rule_vorschlag_stillstand', 'Dringend bei Systemstillstand',
       'Neue Tickets mit „System steht“, „Systemstillstand“ oder „Produktionsstillstand“ im Betreff erhalten die Priorität „Dringend“ und den Tag „stillstand“.',
       false, 10, 'TICKET_CREATED', '{}'::jsonb,
       '{"all":[{"field":"subject","op":"contains_any","values":["System steht","Systemstillstand","Produktionsstillstand"]}],"any":[]}'::jsonb,
       '[{"type":"SET_PRIORITY","priority":"URGENT"},{"type":"ADD_TAGS","tags":["stillstand"]}]'::jsonb,
       false, false, ts, ts),
      ('rule_vorschlag_verteilen', 'Neue Tickets gleichmäßig verteilen',
       'Neue Tickets ohne Bearbeiter gehen an den Mitarbeiter mit den wenigsten offenen Tickets.',
       false, 20, 'TICKET_CREATED', '{}'::jsonb,
       '{"all":[{"field":"assignee","op":"empty","values":[]}],"any":[]}'::jsonb,
       '[{"type":"ASSIGN","mode":"LEAST_OPEN","pool":[]}]'::jsonb,
       false, false, ts, ts),
      ('rule_vorschlag_erinnerung', 'Erinnerung nach 3 Werktagen „Wartet auf Kunde“',
       'Steht ein Ticket seit 3 Werktagen auf „Wartet auf Kunde“, erhält der Ansprechpartner einmalig eine Erinnerung (Vorlage „Erinnerung: Rückmeldung ausstehend“). Der Versand muss zusätzlich freigegeben werden.',
       false, 30, 'TIME_ELAPSED', '{"time":{"kind":"STATUS_SINCE","status":"PENDING","amount":3,"unit":"BUSINESS_DAYS"}}'::jsonb,
       '{"all":[],"any":[]}'::jsonb,
       CASE WHEN tpl IS NULL THEN '[{"type":"ADD_TAGS","tags":["erinnert"]}]'::jsonb
            ELSE jsonb_build_array(jsonb_build_object('type', 'EMAIL_CUSTOMER', 'templateId', tpl), '{"type":"ADD_TAGS","tags":["erinnert"]}'::jsonb) END,
       false, false, ts, ts);
  END IF;
END $$;
