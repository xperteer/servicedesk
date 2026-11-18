import { formatBytes, formatDate, formatDateTime, formatMinutes, formatMoney } from "@/lib/format";
import {
  AI_PROCESSING_LABEL,
  AUDIT_FIELD_LABEL,
  KNOWLEDGE_STATUS_LABEL,
  CHANNEL_LABEL,
  CONTRACT_STATUS_LABEL,
  LINK_LABEL,
  LINK_LABEL_INVERSE,
  PRIORITY_LABEL,
  QUOTA_PERIOD_LABEL,
  ROLE_LABEL,
  ROUNDING_LABEL,
  SATISFACTION_LABEL,
  STATUS_LABEL,
} from "@/lib/labels";
import type { SatisfactionRating } from "@/generated/prisma/enums";

/**
 * Lesbare Darstellung von Audit-Einträgen für das Audit-Log der Verwaltung.
 * Im Protokoll selbst stehen stabile technische Werte (Aktionscodes, Aufzählungen, Cent, Minuten);
 * hier werden sie für die Anzeige übersetzt. Unbekannte Aktionen und Felder bleiben sichtbar,
 * statt zu verschwinden – ein Audit-Log darf nichts verschweigen.
 */

export type AuditEntryLike = {
  action: string;
  changes?: Record<string, { from: unknown; to: unknown }> | null;
  metadata?: Record<string, unknown> | null;
};

export const AUDIT_ACTION_LABEL: Record<string, string> = {
  "auth.login": "Anmeldung",
  "auth.login_denied": "Anmeldung abgelehnt",
  "auth.logout": "Abmeldung",
  "portal.login": "Anmeldung im Kundenportal",
  "portal.login_code": "Anmelde-E-Mail für das Kundenportal gesendet",
  "portal.login_denied": "Anmeldung im Kundenportal abgelehnt",
  "portal.logout": "Abmeldung im Kundenportal",
  "contact.portal_link": "Kundenportal: Microsoft-Konto verknüpft",
  "contact.portal_invite": "Einladung zum Kundenportal gesendet",
  "user.invite": "Einladung an Mitarbeiter gesendet",
  "ticket.create": "Ticket angelegt",
  "ticket.update": "Ticket geändert",
  "ticket.merge": "Tickets zusammengeführt",
  "ticket.link": "Tickets verknüpft",
  "ticket.unlink": "Verknüpfung entfernt",
  "ticket.followup_due": "Wiedervorlage fällig",
  "ticket.auto_close": "Ticket automatisch geschlossen",
  "ticket.delete": "Ticket in den Papierkorb verschoben",
  "ticket.restore": "Ticket wiederhergestellt",
  "ticket.purge": "Ticket endgültig gelöscht",
  "comment.create": "Nachricht geschrieben",
  "attachment.upload": "Anhang hochgeladen",
  "attachment.delete": "Anhang entfernt",
  "time_entry.create": "Zeit gebucht",
  "time_entry.update": "Zeitbuchung geändert",
  "time_entry.delete": "Zeitbuchung gelöscht",
  "time_entry.approve": "Zeitbuchung freigegeben",
  "time_entry.unapprove": "Freigabe zurückgenommen",
  "export.create": "Abrechnungsexport erstellt",
  "export.download": "Abrechnungsexport abgerufen",
  "organization.create": "Kunde angelegt",
  "organization.update": "Kunde geändert",
  "organization.logo_fetch": "Kundenlogo gesucht",
  "organization.logo_upload": "Kundenlogo hochgeladen",
  "organization.logo_remove": "Kundenlogo entfernt",
  "contact.create": "Ansprechpartner angelegt",
  "contact.update": "Ansprechpartner geändert",
  "contract.create": "Supportvertrag angelegt",
  "contract.update": "Supportvertrag geändert",
  "category.create": "Kategorie angelegt",
  "category.update": "Kategorie geändert",
  "service_type.create": "Leistungsart angelegt",
  "service_type.update": "Leistungsart geändert",
  "sla_policy.create": "SLA-Richtlinie angelegt",
  "sla_policy.update": "SLA-Richtlinie geändert",
  "sla_policy.delete": "SLA-Richtlinie gelöscht",
  "user.create": "Benutzer angelegt",
  "user.update": "Benutzer geändert",
  "view.create": "Ansicht gespeichert",
  "view.update": "Ansicht geändert",
  "view.delete": "Ansicht gelöscht",
  "mail.receive": "E-Mail übernommen",
  "mail.assign": "E-Mail zugeordnet",
  "mail.forward_import": "Weiterleitung eines Mitarbeiters übernommen",
  "mail.ignore": "E-Mail aussortiert",
  "mail.reprocess": "E-Mail erneut verarbeitet",
  "mail.refresh": "E-Mail-Darstellung neu geladen",
  "mail.retry": "E-Mail erneut in den Versand gestellt",
  "mail.acknowledge": "Eingangsbestätigung vorgemerkt",
  "mail.delivery_failed": "E-Mail nicht zugestellt",
  "mail.settings_update": "Postfach-Einstellungen geändert",
  "mail.test": "Verbindungstest des Postfachs",
  "reply_template.create": "Antwortvorlage angelegt",
  "reply_template.update": "Antwortvorlage geändert",
  "reply_template.delete": "Antwortvorlage gelöscht",
  "lexware.settings_update": "Lexware-Einstellungen geändert",
  "lexware.test": "Verbindungstest Lexware Office",
  "lexware.sync": "Kundenabgleich mit Lexware Office",
  "teamviewer.settings_update": "TeamViewer-Einstellungen geändert",
  "teamviewer.test": "Verbindungstest TeamViewer",
  "teams.settings_update": "Teams-Einstellungen geändert",
  "ticket.settings_update": "Ticket-Einstellungen geändert",
  "ticket.resolution_suggest": "Lösungsvorschlag mit KI erstellt",
  "task.add": "Aufgaben hinzugefügt",
  "task.update": "Aufgabe geändert",
  "task.done": "Aufgabe erledigt",
  "task.reopen": "Aufgabe wieder offen",
  "task.delete": "Aufgabe gelöscht",
  "task.suggest": "Aufgaben mit KI vorgeschlagen",
  "ticket.solved_notice": "Lösungsmeldung an den Kunden gesendet",
  "resolution_code.create": "Lösungsart angelegt",
  "resolution_code.update": "Lösungsart geändert",
  "teams.test": "Testnachricht an Teams gesendet",
  "attachment.ocr": "Text in einem Bild erkannt (KI)",
  "portal.preview": "Kundenportal-Vorschau geöffnet",
  "releasenote.create": "Versionshinweis angelegt",
  "releasenote.update": "Versionshinweis geändert",
  "releasenote.publish": "Versionshinweis veröffentlicht",
  "releasenote.delete": "Versionshinweis gelöscht",
  "apitoken.create": "MCP-Token angelegt",
  "apitoken.revoke": "MCP-Token widerrufen",
  "mcp.read": "Abfrage über den MCP-Zugang",
  "remote.create": "Fernwartung angelegt (TeamViewer)",
  "remote.close": "Fernwartung beendet (TeamViewer)",
  "remote.portal": "Fernwartungslink im Kundenportal geändert",
  "remote.connected": "Fernwartung: Kunde verbunden",
  "remote.ended": "Fernwartung: Verbindung beendet",
  "remote.direct_assign": "Direktverbindung (TeamViewer) einem Kunden zugeordnet",
  "remote.direct_ignore": "Direktverbindung (TeamViewer) verworfen",
  "remote.direct_reopen": "Direktverbindung (TeamViewer) wieder offen",
  "organization.ai_policy": "KI-Verarbeitung des Kunden geändert",
  "ai.settings_update": "KI-Einstellungen geändert",
  "ai.test": "Verbindungstest KI-Anbieter",
  "ai.prices_update": "KI-Preise geändert",
  "ai.reindex": "KI-Suchindex neu aufgebaut",
  "ai.analysis_request": "KI-Analyse angefordert",
  "knowledge.create": "Wissensartikel angelegt",
  "knowledge.update": "Wissensartikel geändert",
  "knowledge.delete": "Wissensartikel gelöscht",
  "rule.create": "Regel angelegt",
  "rule.update": "Regel geändert",
  "rule.delete": "Regel gelöscht",
  "rule.reorder": "Reihenfolge der Regeln geändert",
  "rule.notify": "Benachrichtigung durch Regel",
  "mail.rule_reminder": "Erinnerung durch Regel vorgemerkt",
  "macro.create": "Makro angelegt",
  "macro.update": "Makro geändert",
  "macro.delete": "Makro gelöscht",
  "macro.apply": "Makro angewendet",
  "holiday.settings": "Feiertage geändert",
  "holiday.create": "Freier Tag eingetragen",
  "holiday.delete": "Freier Tag entfernt",
  "sla.recompute": "SLA-Fristen neu berechnet",
  "notification.settings_update": "Benachrichtigungseinstellungen geändert",
  "notification.test": "Testbenachrichtigung angefordert",
  "push.subscribe": "Gerät für Push-Benachrichtigungen registriert",
  "push.unsubscribe": "Gerät für Push-Benachrichtigungen entfernt",
  "scheduled_reply.create": "Antwort geplant",
  "scheduled_reply.cancel": "Geplante Antwort abgebrochen",
  "scheduled_reply.send_now": "Geplante Antwort sofort gesendet",
  "scheduled_reply.paused": "Geplante Antwort pausiert",
  "scheduled_reply.failed": "Geplante Antwort nicht gesendet",
  "survey.send": "Zufriedenheitsumfrage vorgemerkt",
  "survey.respond": "Zufriedenheitsumfrage beantwortet",
  "survey.settings_update": "Einstellungen der Zufriedenheitsumfrage geändert",
  "report.export": "Auswertung exportiert",
  "contract.quota_alert": "Kontingent-Warnung",
  "monitoring.settings_update": "Monitoring-Vorgaben geändert",
  "monitoring.agent_create": "Monitoring-Agent angelegt",
  "monitoring.agent_update": "Monitoring-Agent geändert",
  "monitoring.agent_disable": "Monitoring-Agent gesperrt",
  "monitoring.agent_delete": "Monitoring-Agent entfernt",
  "monitoring.agent_enroll_code": "Einrichtungscode erzeugt",
  "monitoring.agent_enroll": "Monitoring-Agent eingerichtet",
  "monitoring.agent_offline": "Monitoring-Agent offline",
  "monitoring.enroll_key_create": "Einrichtungsschlüssel erzeugt",
  "monitoring.enroll_key_revoke": "Einrichtungsschlüssel widerrufen",
  "monitoring.check_create": "Prüfung angelegt",
  "monitoring.check_update": "Prüfung geändert",
  "monitoring.check_delete": "Prüfung gelöscht",
  "monitoring.maintenance_create": "Wartungsfenster angelegt",
  "monitoring.maintenance_delete": "Wartungsfenster gelöscht",
  "monitoring.incident_open": "Monitoring: Störung",
  "monitoring.incident_close": "Monitoring: Störung beendet",
  "monitoring.diagnosis_request": "Systemdiagnose angefordert",
  "vault_link.create": "Keeper-Verweis angelegt",
  "vault_link.update": "Keeper-Verweis geändert",
  "vault_link.delete": "Keeper-Verweis entfernt",
  "vault_link.open": "Zugangsdaten in Keeper geöffnet",
};

export function auditActionLabel(action: string): string {
  return AUDIT_ACTION_LABEL[action] ?? action;
}

const LOGIN_METHOD_LABEL: Record<string, string> = { ENTRA: "über Microsoft Entra ID", DEV: "über die Entwicklungs-Anmeldung", EMAIL: "mit Link bzw. Code per E-Mail" };

const LOGIN_DENIED_LABEL: Record<string, string> = {
  not_provisioned: "kein Zugang eingerichtet",
  inactive: "Benutzer deaktiviert",
  foreign_tenant: "Konto aus fremdem Mandanten",
  linked_elsewhere: "Benutzer ist mit einem anderen Entra-Konto verknüpft",
  no_identity: "Konto liefert keinen Anmeldenamen",
};

const PORTAL_DENIED_LABEL: Record<string, string> = {
  personal_account: "privates Microsoft-Konto",
  invalid_token: "ungültige Anmeldung",
  no_identity: "Konto liefert keine E-Mail-Adresse",
  no_contact: "kein Ansprechpartner mit dieser Adresse",
  email_unknown: "Anmelde-E-Mail angefordert – Adresse nicht (eindeutig) freigeschaltet, nichts gesendet",
  not_enabled: "kein Zugang zum Kundenportal",
  inactive: "Ansprechpartner oder Kunde deaktiviert",
  ambiguous: "Adresse bei mehreren Kunden freigeschaltet",
  linked_elsewhere: "Ansprechpartner ist mit einem anderen Microsoft-Konto verknüpft",
};

const COMMENT_KIND_LABEL: Record<string, string> = { PUBLIC_REPLY: "Öffentliche Antwort", INTERNAL_NOTE: "Interne Notiz", CUSTOMER_MESSAGE: "Kundennachricht" };

/** Aufzählungswerte je Feld. „status“ kommt bei Tickets, Verträgen und Wissensartikeln vor – die Werte überschneiden sich nicht. */
const ENUM_LABELS: Record<string, Record<string, string>> = {
  status: { ...STATUS_LABEL, ...CONTRACT_STATUS_LABEL, ...KNOWLEDGE_STATUS_LABEL },
  priority: PRIORITY_LABEL,
  ticketPriority: PRIORITY_LABEL,
  channel: CHANNEL_LABEL,
  role: ROLE_LABEL,
  quotaPeriod: QUOTA_PERIOD_LABEL,
  roundingMode: ROUNDING_LABEL,
  aiProcessing: AI_PROCESSING_LABEL,
  requestedPriority: PRIORITY_LABEL,
};

const MONEY_FIELDS = new Set(["defaultHourlyRateCents", "hourlyRateCents", "totalAmountCents"]);
const DURATION_FIELDS = new Set(["durationMinutes", "billableMinutes", "includedMinutes", "totalBillableMinutes"]);
const MINUTE_FIELDS = new Set(["roundingIncrementMinutes", "minimumMinutes"]);
const DATETIME_FIELDS = new Set(["dueAt", "followUpAt"]);
const DAY_FIELDS = new Set(["validFrom", "validTo"]);
/** Verweise, zu denen das Protokoll nur die interne Kennung enthält – angezeigt wird, dass sie sich geändert haben. */
const OPAQUE_REFERENCE_FIELDS = new Set(["slaPolicyId"]);

const MAX_TEXT = 90;
const shorten = (text: string) => (text.length > MAX_TEXT ? `${text.slice(0, MAX_TEXT - 1).trimEnd()}…` : text);
const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;
const minutes = (value: unknown) => formatMinutes(Number(value));

/** Kalendertag aus einem ISO-Wert – ohne Zeitzonenumrechnung, damit der Tag nicht verrutscht. */
function dayText(value: string): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(value);
  return m ? `${m[3]}.${m[2]}.${m[1]}` : value;
}

/** Übersetzt einen einzelnen protokollierten Wert in lesbaren Text. */
export function auditValue(field: string, value: unknown): string {
  if (value === null || value === undefined || value === "") return "–";
  if (typeof value === "boolean") return value ? "ja" : "nein";
  if (Array.isArray(value)) return value.length ? shorten(value.map(String).join(", ")) : "–";
  if (typeof value === "object") return "geändert";
  const labels = ENUM_LABELS[field];
  if (labels && typeof value === "string" && labels[value]) return labels[value];
  if (MONEY_FIELDS.has(field)) return formatMoney(Number(value));
  if (DURATION_FIELDS.has(field)) return minutes(value);
  if (MINUTE_FIELDS.has(field)) return `${String(value)} Min.`;
  if (DATETIME_FIELDS.has(field)) return formatDateTime(String(value));
  if (DAY_FIELDS.has(field)) return dayText(String(value));
  return shorten(String(value));
}

/** Dasselbe Feld heißt je nach Gegenstand anders: „description“ ist bei Zeitbuchungen die Tätigkeit, sonst eine Beschreibung. */
function fieldLabel(field: string, action: string): string {
  if (field === "description" && !action.startsWith("time_entry.")) return "Beschreibung";
  return AUDIT_FIELD_LABEL[field] ?? field;
}

function describeChanges(entry: AuditEntryLike): string[] {
  return Object.entries(entry.changes ?? {}).map(([field, change]) => {
    const label = fieldLabel(field, entry.action);
    return OPAQUE_REFERENCE_FIELDS.has(field) ? `${label}: geändert` : `${label}: ${auditValue(field, change.from)} → ${auditValue(field, change.to)}`;
  });
}

/** Angaben des Lexware-Abgleichs, die eine eigene Formulierung haben (siehe `describeLexwareSource`). */
const LEXWARE_METADATA = new Set(["source", "linked", "archived", "lexwareCustomerNumber"]);

/** Angaben zur Übernahme eines KI-Vorschlags (siehe `describeAiSource`). */
const AI_SUGGESTION_METADATA = new Set(["source", "analysisVersion"]);

/** Angaben zu Regeln und Makros (siehe `describeAutomationSource`). */
const AUTOMATION_METADATA = new Set(["source", "ruleName", "macroName"]);

/** Metadaten ohne eigene Formulierung: beschriftete Werte, interne Kennungen ausgeblendet. */
function describePlainMetadata(entry: AuditEntryLike): string[] {
  const lexware = entry.metadata?.source === "lexware";
  const ai = entry.metadata?.source === "ai_suggestion";
  const automation = entry.metadata?.source === "rule" || entry.metadata?.source === "macro";
  return Object.entries(entry.metadata ?? {})
    .filter(
      ([key, value]) =>
        value !== null && value !== undefined && typeof value !== "object" && !/Ids?$/.test(key) && !(lexware && LEXWARE_METADATA.has(key)) && !(ai && AI_SUGGESTION_METADATA.has(key)) && !(automation && AUTOMATION_METADATA.has(key)),
    )
    .map(([key, value]) => `${fieldLabel(key, entry.action)}: ${auditValue(key, value)}`);
}

/** Änderungen durch den Abgleich mit Lexware Office an Kunden und Ansprechpartnern. */
function describeLexwareSource(m: Record<string, unknown>): string[] {
  if (m.source !== "lexware") return [];
  const parts = ["aus Lexware Office"];
  if (m.linked) parts.push(m.lexwareCustomerNumber ? `mit Lexware-Kunde ${String(m.lexwareCustomerNumber)} verknüpft` : "mit Lexware verknüpft");
  if (m.archived) parts.push("in Lexware archiviert – deaktiviert");
  return parts;
}

const LEXWARE_KEY_CHANGE: Record<string, string> = { set: "API-Schlüssel hinterlegt", replaced: "API-Schlüssel ersetzt", removed: "API-Schlüssel entfernt" };

/** Übernahme eines Vorschlags der KI-Analyse durch einen Mitarbeiter. */
function describeAiSource(m: Record<string, unknown>): string[] {
  if (m.source !== "ai_suggestion") return [];
  return [`aus KI-Vorschlag übernommen${m.analysisVersion ? ` (Analyse ${String(m.analysisVersion)})` : ""}`];
}

/** Änderung durch eine Regel („durch Regel „…““) bzw. ein Makro („mit Makro „…““). */
function describeAutomationSource(m: Record<string, unknown>): string[] {
  if (m.source === "rule") return [`durch Regel „${String(m.ruleName ?? "?")}“`];
  if (m.source === "macro") return [`mit Makro „${String(m.macroName ?? "?")}“`];
  return [];
}

const AI_SECRET_LABEL: Record<string, string> = {
  bedrockAccessKeyId: "AWS-Zugriffsschlüssel-ID",
  bedrockSecretAccessKey: "geheimer AWS-Zugriffsschlüssel",
  anthropicApiKey: "Anthropic-API-Schlüssel",
  embeddingApiKey: "Azure-OpenAI-Schlüssel",
};
const SECRET_CHANGE: Record<string, string> = { set: "hinterlegt", replaced: "ersetzt", removed: "entfernt" };
const AI_SETTING_LABEL: Record<string, string> = {
  llmProvider: "Anbieter",
  bedrockRegion: "Bedrock-Region",
  bedrockModelId: "Bedrock-Modell",
  anthropicModelId: "Anthropic-Modell",
  embeddingEndpoint: "Azure-Endpunkt",
  azureChatDeployment: "Chat-Deployment (Azure OpenAI)",
  embeddingDeployment: "Embedding-Deployment",
  embeddingApiVersion: "API-Version",
  currency: "Währung",
};

function describeAiSettings(m: Record<string, unknown>): string[] {
  const parts: string[] = [];
  if (m.enabled !== undefined) parts.push(m.enabled ? "KI eingeschaltet" : "KI ausgeschaltet");
  if (m.autoAnalysis !== undefined) parts.push(m.autoAnalysis ? "automatische Analyse an" : "automatische Analyse aus");
  if (m.prepareDrafts !== undefined) parts.push(m.prepareDrafts ? "Antwortentwürfe vorab an" : "Antwortentwürfe vorab aus");
  for (const [key, label] of Object.entries(AI_SETTING_LABEL)) if (key in m) parts.push(`${label}: ${m[key] === null ? "–" : shorten(String(m[key]))}`);
  if ("monthlyBudgetCents" in m) parts.push(`Monatsbudget: ${m.monthlyBudgetCents === null ? "ohne Grenze" : formatMoney(Number(m.monthlyBudgetCents))}`);
  for (const [key, label] of Object.entries(AI_SECRET_LABEL)) if (typeof m[key] === "string") parts.push(`${label} ${SECRET_CHANGE[String(m[key])] ?? String(m[key])}`);
  if (m.indexReset) parts.push("Suchindex zurückgesetzt");
  return parts;
}

/** Lesbare Details eines Audit-Eintrags, z. B. „Status: Zurückgestellt → Offen“. */
export function describeAuditEntry(entry: AuditEntryLike): string {
  const m = entry.metadata ?? {};
  const text = (key: string) => (m[key] === null || m[key] === undefined ? "" : String(m[key]));
  const parts: string[] = [];

  switch (entry.action) {
    case "auth.login":
      parts.push(LOGIN_METHOD_LABEL[text("method")] ?? text("method"));
      break;
    case "auth.login_denied":
      parts.push(`${text("email") || "unbekanntes Konto"}: ${LOGIN_DENIED_LABEL[text("reason")] ?? text("reason")}`);
      break;
    case "portal.login":
      parts.push(LOGIN_METHOD_LABEL[text("method")] ?? text("method"));
      break;
    case "portal.login_denied":
      parts.push(`${text("email") || "unbekanntes Konto"}: ${PORTAL_DENIED_LABEL[text("reason")] ?? text("reason")}`);
      break;
    case "contact.portal_link":
      parts.push(`Mandant ${text("tenantId")}`);
      break;
    case "ticket.create":
      parts.push(`Eingang: ${auditValue("channel", m.channel)}`, `Priorität: ${auditValue("priority", m.priority)}`);
      break;
    case "ticket.merge":
      parts.push(m.role === "source" ? `in #${text("targetNumber")} zusammengeführt` : `#${text("sourceNumber")} in dieses Ticket zusammengeführt`);
      break;
    case "ticket.link": {
      const labels: Record<string, string> = m.direction === "in" ? LINK_LABEL_INVERSE : LINK_LABEL;
      parts.push(`${labels[text("type")] ?? text("type")} #${text("otherNumber")}`);
      break;
    }
    case "ticket.unlink":
      parts.push(`${(LINK_LABEL as Record<string, string>)[text("type")] ?? text("type")} #${text("otherNumber")}`);
      break;
    case "ticket.followup_due":
      if (m.followUpAt) parts.push(`geplant für ${formatDateTime(text("followUpAt"))}`);
      break;
    case "ticket.auto_close":
      parts.push(`${plural(Number(m.afterDays), "Tag", "Tage")} nach „Gelöst“`);
      break;
    case "ticket.delete":
      parts.push(`#${text("number")}`);
      if (m.purgeAt) parts.push(`endgültige Löschung am ${formatDate(text("purgeAt"))}`);
      break;
    case "ticket.restore":
      parts.push(`#${text("number")} aus dem Papierkorb`);
      if (m.unassigned) parts.push(`Zuweisung an ${text("unassigned")} aufgehoben (kein Zugriff mehr)`);
      break;
    case "ticket.purge": {
      parts.push(`#${text("number")}`, m.reason === "retention" ? "nach Ablauf der Aufbewahrungsfrist im Papierkorb" : "sofort aus dem Papierkorb");
      const attachments = Number(m.attachments ?? 0);
      const mails = Number(m.mails ?? 0);
      if (attachments > 0) parts.push(plural(attachments, "Anhang", "Anhänge"));
      if (mails > 0) parts.push(plural(mails, "E-Mail", "E-Mails"));
      break;
    }
    case "comment.create": {
      parts.push(COMMENT_KIND_LABEL[text("kind")] ?? text("kind"));
      parts.push(...describeAutomationSource(m));
      const attachments = Number(m.attachments ?? 0);
      if (attachments > 0) parts.push(plural(attachments, "Anhang", "Anhänge"));
      if (Array.isArray(m.mailTo) && m.mailTo.length > 0) {
        const cc = Array.isArray(m.mailCc) && m.mailCc.length > 0 ? `, CC: ${m.mailCc.map(String).join(", ")}` : "";
        parts.push(shorten(`per E-Mail an ${m.mailTo.map(String).join(", ")}${cc}`));
      }
      break;
    }
    case "mail.receive": {
      parts.push(`${text("result")} von ${text("from")}`);
      const attachments = Number(m.attachments ?? 0);
      if (attachments > 0) parts.push(plural(attachments, "Anhang", "Anhänge"));
      break;
    }
    case "mail.forward_import":
      parts.push(`${text("result")}: E-Mail von ${text("originalFrom")}, weitergeleitet von ${text("staff")}`);
      if (m.originalSentAt) parts.push(shorten(`ursprünglich gesendet ${text("originalSentAt")}`));
      break;
    case "mail.assign":
      parts.push(`${text("result")}: ${shorten(text("subject"))} (${text("from")})`);
      if (m.forwardedBy) parts.push(`weitergeleitet von ${text("forwardedBy")}`);
      if (m.domainAdded) parts.push(`Domain ${text("domainAdded")} beim Kunden hinterlegt`);
      break;
    case "mail.ignore":
      parts.push(`${shorten(text("subject"))} (${text("from")})`);
      if (m.reason) parts.push(`Grund: ${shorten(text("reason"))}`);
      break;
    case "mail.retry":
      parts.push(shorten(`an ${text("recipients")}`));
      break;
    case "mail.acknowledge":
      parts.push(shorten(`an ${text("to")}`));
      break;
    case "mail.settings_update": {
      const changes: string[] = [];
      if (m.displayName !== undefined) changes.push("Anzeigename");
      if (m.isActive !== undefined) changes.push(m.isActive ? "Anbindung fortgesetzt" : "Anbindung pausiert");
      if (m.signatureChanged) changes.push("Signatur");
      if (m.acknowledgementEnabled !== undefined) changes.push(m.acknowledgementEnabled ? "Eingangsbestätigung eingeschaltet" : "Eingangsbestätigung ausgeschaltet");
      if (m.acknowledgementTextChanged) changes.push("Text der Eingangsbestätigung");
      if (m.quoteHistory !== undefined) changes.push(m.quoteHistory ? "Verlauf in Antworten an" : "Verlauf in Antworten aus");
      if (m.acknowledgeStaffForwards !== undefined) changes.push(m.acknowledgeStaffForwards ? "Eingangsbestätigung auch bei Weiterleitungen von Mitarbeitern" : "keine Eingangsbestätigung bei Weiterleitungen von Mitarbeitern");
      if (changes.length) parts.push(changes.join(", "));
      break;
    }
    case "mail.delivery_failed":
      parts.push(shorten(text("reason") || text("report")));
      break;
    case "mail.test":
      parts.push(m.ok ? "erfolgreich" : `fehlgeschlagen im Schritt „${text("failedStep")}“`);
      break;
    case "lexware.settings_update": {
      if (m.apiKey) parts.push(LEXWARE_KEY_CHANGE[text("apiKey")] ?? text("apiKey"));
      if (m.enabled !== undefined) parts.push(m.enabled ? "Abgleich eingeschaltet" : "Abgleich ausgeschaltet");
      break;
    }
    case "lexware.test":
      parts.push(m.ok ? "erfolgreich" : `fehlgeschlagen im Schritt „${text("failedStep")}“`);
      break;
    case "ai.settings_update":
      parts.push(...describeAiSettings(m));
      break;
    case "ai.test":
      parts.push(m.target === "embeddings" ? "Azure OpenAI (Embeddings)" : "Sprachmodell", m.ok ? "erfolgreich" : `fehlgeschlagen im Schritt „${text("failedStep")}“`);
      break;
    case "ai.prices_update":
      parts.push(plural(Number(m.models ?? 0), "Modell", "Modelle"));
      break;
    case "ai.reindex":
      parts.push(`${plural(Number(m.documents ?? 0), "Eintrag", "Einträge")} vorgemerkt`);
      break;
    case "ai.analysis_request":
      parts.push(`Version ${text("version")}`);
      break;
    case "knowledge.create":
      parts.push(`#${text("number")} ${shorten(text("title"))}`, auditValue("status", m.status));
      if (m.source === "ai_draft") parts.push("Entwurf der KI");
      break;
    case "knowledge.update":
      parts.push(`#${text("number")}`, ...describeChanges(entry));
      if (m.bodyChanged) parts.push("Text geändert");
      break;
    case "knowledge.delete":
      parts.push(`#${text("number")} ${shorten(text("title"))}`);
      break;
    case "lexware.sync": {
      parts.push(m.trigger === "manual" ? "von Hand gestartet" : "stündlicher Lauf");
      const n = (key: string) => Number(m[key] ?? 0);
      parts.push(`Kunden: ${n("created")} neu, ${n("updated")} aktualisiert, ${n("skipped")} übersprungen, ${n("errors")} Fehler`);
      if (n("contactsCreated") + n("contactsUpdated") > 0) parts.push(`Ansprechpartner: ${n("contactsCreated")} neu, ${n("contactsUpdated")} aktualisiert`);
      if (n("archived") > 0) parts.push(`${plural(n("archived"), "Kunde", "Kunden")} archiviert`);
      if (n("conflicts") > 0) parts.push(plural(n("conflicts"), "Konflikt", "Konflikte"));
      if (!m.ok) parts.push(`abgebrochen: ${shorten(text("error"))}`);
      break;
    }
    case "monitoring.agent_create":
    case "monitoring.agent_delete":
    case "monitoring.agent_enroll_code":
    case "monitoring.agent_offline":
      parts.push(shorten(text("name")));
      break;
    case "monitoring.agent_enroll":
      parts.push(shorten(text("name")), text("hostname") ? `auf ${shorten(text("hostname"))}` : "", text("version") ? `Version ${shorten(text("version"))}` : "", m.reenrolled ? "neu eingerichtet" : "");
      break;
    case "monitoring.check_create":
    case "monitoring.check_delete":
      parts.push(shorten(text("name")), shorten(text("target")));
      break;
    case "monitoring.incident_open":
      parts.push(shorten(text("name")), shorten(text("message")));
      break;
    case "monitoring.incident_close":
      parts.push(shorten(text("name")), m.reason === "paused" ? "ausgeschaltet" : `wieder erreichbar nach ${Math.max(1, Math.round(Number(m.durationMs ?? 0) / 60_000))} Min.`);
      break;
    case "monitoring.maintenance_create":
      parts.push(`${formatDateTime(text("startsAt"))} bis ${formatDateTime(text("endsAt"))}`, shorten(text("reason")));
      break;
    case "organization.logo_fetch":
      if (m.found) parts.push(`gefunden auf ${text("domain")}`, shorten(text("sourceUrl")), [text("format"), m.width ? `${text("width")} × ${text("height")} px` : ""].filter(Boolean).join(", "));
      else parts.push(`kein Logo gefunden: ${shorten(text("reason"))}`);
      break;
    case "organization.logo_upload":
      parts.push(`${text("format")}, ${formatBytes(Number(m.sizeBytes))}${m.width ? `, ${text("width")} × ${text("height")} px` : ""}`);
      break;
    case "organization.logo_remove":
      parts.push(m.hadLogo ? "automatische Suche abgeschaltet" : "kein Logo vorhanden; automatische Suche abgeschaltet");
      break;
    case "attachment.upload":
      parts.push(`${shorten(text("fileName"))} (${formatBytes(Number(m.sizeBytes))})`);
      break;
    case "attachment.delete":
      parts.push(shorten(text("fileName")));
      break;
    case "time_entry.create":
      parts.push(`${minutes(m.durationMinutes)} ${text("serviceType")}`.trim(), m.billable ? `abrechenbar ${minutes(m.billableMinutes)}` : "nicht abrechenbar");
      if (m.source === "TIMER") parts.push("per Timer gemessen");
      break;
    case "time_entry.delete":
      parts.push(`${minutes(m.durationMinutes)}: ${shorten(text("description"))}`);
      break;
    case "time_entry.approve":
    case "time_entry.unapprove":
      parts.push(`${minutes(m.durationMinutes)} geleistet`, `${minutes(m.billableMinutes)} abrechenbar`);
      break;
    case "export.create":
      parts.push(`Export ${text("number")}`, plural(Number(m.entryCount), "Buchung", "Buchungen"), minutes(m.totalBillableMinutes), formatMoney(Number(m.totalAmountCents)));
      break;
    case "export.download":
      parts.push(`Export ${text("number")}`);
      break;
    case "user.create":
      parts.push(text("email"), auditValue("role", m.role));
      break;
    case "user.update":
      parts.push(...describeChanges(entry));
      if (Array.isArray(m.organizationIds)) parts.push(`Kundenzugriff: ${plural(m.organizationIds.length, "Kunde", "Kunden")}`);
      break;
    case "rule.create":
    case "rule.delete":
      parts.push(`„${text("name")}“`);
      if (m.duplicateOf) parts.push(`Kopie von „${text("duplicateOf")}“`);
      if (m.isActive !== undefined && entry.action === "rule.create") parts.push(m.isActive ? "eingeschaltet" : "ausgeschaltet");
      if (m.allowCustomerEmail) parts.push("E-Mails an Kunden freigegeben");
      if (m.allowAutoSolve) parts.push("„Gelöst“ freigegeben");
      break;
    case "rule.update":
      parts.push(`„${text("name")}“`);
      if (m.isActive !== undefined) parts.push(m.isActive ? "eingeschaltet" : "ausgeschaltet");
      if (m.allowCustomerEmail !== undefined) parts.push(m.allowCustomerEmail ? "E-Mails an Kunden freigegeben" : "Freigabe für E-Mails an Kunden entzogen");
      if (m.allowAutoSolve !== undefined) parts.push(m.allowAutoSolve ? "„Gelöst“ freigegeben" : "Freigabe für „Gelöst“ entzogen");
      break;
    case "rule.reorder":
      parts.push(plural(Number(m.count ?? 0), "Regel", "Regeln"));
      break;
    case "rule.notify":
      parts.push(...describeAutomationSource(m), plural(Number(m.recipients ?? 0), "Empfänger", "Empfänger"));
      break;
    case "mail.rule_reminder":
      parts.push(shorten(`an ${text("to")}`), `durch Regel „${text("ruleName")}“`);
      break;
    case "macro.create":
    case "macro.delete":
      parts.push(`„${text("name")}“${m.shared ? " (geteilt)" : ""}`);
      break;
    case "macro.update":
      parts.push(`„${text("name")}“`);
      break;
    case "macro.apply":
      parts.push(`„${text("macroName")}“ (nur Text)`);
      break;
    case "survey.send":
      parts.push(shorten(`an ${text("to")}`));
      break;
    case "survey.respond":
      parts.push(`${SATISFACTION_LABEL[m.rating as SatisfactionRating] ?? text("rating")}${m.previousRating ? ` (vorher ${SATISFACTION_LABEL[m.previousRating as SatisfactionRating] ?? text("previousRating")})` : ""}`, m.via === "portal" ? "im Kundenportal" : "über den Link der E-Mail");
      if (m.feedback) parts.push("mit Kommentar");
      break;
    case "survey.settings_update":
      if (m.enabled !== undefined) parts.push(m.enabled ? "eingeschaltet" : "ausgeschaltet");
      if (m.intervalDays !== undefined) parts.push(`Abstand ${text("intervalDays")} Tage`);
      if (m.textChanged) parts.push("Text geändert");
      break;
    case "report.export":
      parts.push(`Tabelle „${text("table")}“`, `${formatDate(text("from"))} – ${formatDate(text("to"))}`, plural(Number(m.rows ?? 0), "Zeile", "Zeilen"));
      break;
    case "contract.quota_alert":
      parts.push(`${(Array.isArray(m.thresholds) ? m.thresholds : []).map((t) => `${String(t)} %`).join(", ")} erreicht`, `${minutes(m.usedMinutes)} von ${minutes(m.includedMinutes)}`);
      break;
    case "view.create":
      parts.push(`${text("name")}${m.shared ? " (für alle sichtbar)" : ""}`);
      break;
    case "holiday.settings":
      parts.push(...describeChanges(entry));
      break;
    case "holiday.create":
    case "holiday.delete":
      parts.push(`${m.recurring ? `jährlich am ${text("date").slice(8, 10)}.${text("date").slice(5, 7)}.` : formatDate(text("date"))}: ${shorten(text("name"))}`);
      break;
    case "sla.recompute":
      parts.push(`${plural(Number(m.tickets ?? 0), "Ticket", "Tickets")} mit neuen Fristen`);
      break;
    case "push.subscribe":
    case "push.unsubscribe":
      parts.push(shorten(text("label")));
      if (m.reason === "gone") parts.push("vom Push-Dienst abgemeldet");
      break;
    case "scheduled_reply.create":
    case "scheduled_reply.send_now":
    case "scheduled_reply.cancel":
    case "scheduled_reply.paused":
    case "scheduled_reply.failed":
      if (m.sendAt) parts.push(`geplant für ${formatDateTime(text("sendAt"))}`);
      if (Array.isArray(m.mailTo) && m.mailTo.length) parts.push(`E-Mail an ${shorten(m.mailTo.join(", "))}`);
      if (m.reason) parts.push(shorten(text("reason")));
      break;
    default:
      // Änderungen an Tickets, Kunden, Verträgen, Zeitbuchungen …; sonst beschriftete Metadaten.
      parts.push(...describeChanges(entry), ...describePlainMetadata(entry), ...describeLexwareSource(m), ...describeAiSource(m), ...describeAutomationSource(m));
  }
  return parts.filter(Boolean).join("; ");
}
