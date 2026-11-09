import type {
  BillingStatus,
  ContractStatus,
  LinkType,
  MailDirection,
  MailStatus,
  NotificationType,
  QuotaPeriod,
  RoundingMode,
  SatisfactionRating,
  TicketChannel,
  TicketPriority,
  TicketStatus,
  TimeEntryStatus,
  UserRole,
} from "@/generated/prisma/enums";

/** Deutsche Bezeichnungen für alle fachlichen Aufzählungen (Server und Client). */

export const STATUS_LABEL: Record<TicketStatus, string> = {
  NEW: "Neu",
  OPEN: "Offen",
  PENDING: "Wartet auf Kunde",
  WAITING_THIRD_PARTY: "Wartet auf Dritte",
  ON_HOLD: "Zurückgestellt",
  SOLVED: "Gelöst",
  CLOSED: "Geschlossen",
};
export const STATUS_ORDER: TicketStatus[] = ["NEW", "OPEN", "PENDING", "WAITING_THIRD_PARTY", "ON_HOLD", "SOLVED", "CLOSED"];
export const ACTIVE_STATUSES: TicketStatus[] = ["NEW", "OPEN", "PENDING", "WAITING_THIRD_PARTY", "ON_HOLD"];
/** In diesen Status ruht die Lösungsfrist (es wird auf den Kunden oder auf Dritte gewartet bzw. das Ticket ist zurückgestellt). */
export const SLA_PAUSING_STATUSES: TicketStatus[] = ["PENDING", "WAITING_THIRD_PARTY", "ON_HOLD"];

export const PRIORITY_LABEL: Record<TicketPriority, string> = {
  LOW: "Niedrig",
  NORMAL: "Normal",
  HIGH: "Hoch",
  URGENT: "Dringend",
};
export const PRIORITY_ORDER: TicketPriority[] = ["LOW", "NORMAL", "HIGH", "URGENT"];

export const CHANNEL_LABEL: Record<TicketChannel, string> = {
  MANUAL: "Manuell erfasst",
  PHONE: "Telefon",
  EMAIL: "E-Mail",
  API: "API",
  PORTAL: "Kundenportal",
  MONITORING: "Monitoring",
};

export const BILLING_LABEL: Record<BillingStatus, string> = {
  NO_TIME: "Keine Zeiten",
  NOT_BILLABLE: "Nicht abrechenbar",
  OPEN: "Offen",
  APPROVED: "Freigegeben",
  EXPORTED: "Exportiert",
};

export const LINK_LABEL: Record<LinkType, string> = {
  RELATES_TO: "Verwandt mit",
  DUPLICATE_OF: "Duplikat von",
  BLOCKS: "Blockiert",
  CAUSED_BY: "Verursacht durch",
  FOLLOW_UP_OF: "Folgeticket zu",
};
/** Bezeichnung aus Sicht des Zieltickets. */
export const LINK_LABEL_INVERSE: Record<LinkType, string> = {
  RELATES_TO: "Verwandt mit",
  DUPLICATE_OF: "Hat Duplikat",
  BLOCKS: "Blockiert durch",
  CAUSED_BY: "Verursacht",
  FOLLOW_UP_OF: "Hat Folgeticket",
};

export const TIME_STATUS_LABEL: Record<TimeEntryStatus, string> = {
  DRAFT: "Entwurf",
  APPROVED: "Freigegeben",
  EXPORTED: "Exportiert",
};

export const ROLE_LABEL: Record<UserRole, string> = { ADMIN: "Administrator", AGENT: "Agent" };

export const CONTRACT_STATUS_LABEL: Record<ContractStatus, string> = { ACTIVE: "Aktiv", ENDED: "Beendet" };

export const QUOTA_PERIOD_LABEL: Record<QuotaPeriod, string> = {
  NONE: "Kein Kontingent",
  MONTH: "pro Monat",
  QUARTER: "pro Quartal",
  YEAR: "pro Jahr",
  TOTAL: "gesamt",
};

export const ROUNDING_LABEL: Record<RoundingMode, string> = {
  NONE: "Keine Rundung",
  UP: "Aufrunden",
  NEAREST: "Kaufmännisch runden",
};

export const NOTIFICATION_TYPE_LABEL: Record<NotificationType, string> = {
  TICKET_ASSIGNED: "Ticket zugewiesen",
  FOLLOW_UP_DUE: "Wiedervorlage fällig",
  DUE_DATE_REACHED: "Fälligkeit erreicht",
  SLA_AT_RISK: "SLA gefährdet",
  SLA_BREACHED: "SLA verletzt",
  TICKET_CREATED_BY_EMAIL: "Neues Ticket per E-Mail",
  CUSTOMER_REPLY: "Kundenantwort",
  MAIL_UNASSIGNED: "E-Mail ohne Kundenzuordnung",
  MAIL_DELIVERY_FAILED: "E-Mail nicht zugestellt",
  FORWARD_REPLY: "Antwort auf Weiterleitung",
  TICKET_CREATED_BY_PORTAL: "Neues Ticket im Kundenportal",
  TICKET_SOLVED_BY_CUSTOMER: "Vom Kunden als gelöst markiert",
  RULE_NOTIFICATION: "Benachrichtigung durch Regel",
  MENTION: "Erwähnung in einer Notiz",
  SCHEDULED_REPLY_PAUSED: "Geplante Antwort pausiert",
  SCHEDULED_REPLY_FAILED: "Geplante Antwort nicht gesendet",
  TEST: "Testbenachrichtigung",
  SURVEY_UNSATISFIED: "Kunde unzufrieden",
  QUOTA_WARNING: "Kontingent fast verbraucht",
  MONITOR_DOWN: "Monitoring: Störung",
  MONITOR_UP: "Monitoring: wieder erreichbar",
};

/** Bewertungen der Zufriedenheitsumfrage (Arbeitsbereich, Umfrageseite, Kundenportal). */
export const SATISFACTION_LABEL: Record<SatisfactionRating, string> = { SATISFIED: "Zufrieden", NEUTRAL: "Neutral", UNSATISFIED: "Unzufrieden" };
export const SATISFACTION_EMOJI: Record<SatisfactionRating, string> = { SATISFIED: "😊", NEUTRAL: "😐", UNSATISFIED: "☹️" };
export const SATISFACTION_ORDER: SatisfactionRating[] = ["SATISFIED", "NEUTRAL", "UNSATISFIED"];

/**
 * Status aus Sicht des Kunden (Kundenportal). Interne Unterschiede – etwa „Wartet auf Dritte“ nach einer Weiterleitung
 * oder „Zurückgestellt“ – bleiben verborgen: Für den Kunden ist das Ticket dann „In Bearbeitung“.
 */
export type PortalStatus = "received" | "in_progress" | "waiting_for_you" | "solved" | "closed";
export function portalStatus(status: TicketStatus): PortalStatus {
  switch (status) {
    case "NEW":
      return "received";
    case "PENDING":
      return "waiting_for_you";
    case "SOLVED":
      return "solved";
    case "CLOSED":
      return "closed";
    default:
      return "in_progress";
  }
}
export const PORTAL_STATUS_LABEL: Record<PortalStatus, string> = {
  received: "Eingegangen",
  in_progress: "In Bearbeitung",
  waiting_for_you: "Wartet auf Ihre Rückmeldung",
  solved: "Gelöst",
  closed: "Abgeschlossen",
};
/** Dringlichkeit aus Sicht des Kunden (Auswahl beim Eröffnen eines Tickets). */
export const PORTAL_PRIORITY_LABEL: Record<TicketPriority, string> = {
  LOW: "Kann warten",
  NORMAL: "Normal",
  HIGH: "Beeinträchtigt unsere Arbeit",
  URGENT: "Betrieb steht still",
};

/**
 * Ziel einer Benachrichtigung in der Oberfläche: das Ticket – oder, bei E-Mails ohne Kundenzuordnung,
 * die E-Mail in der Zuordnungsliste. `null`: kein Ziel.
 */
export function notificationTarget(n: {
  ticketNumber: number | null;
  mailMessageId?: string | null;
  organizationId?: string | null;
  type?: NotificationType;
}): { kind: "ticket"; ticketNumber: number } | { kind: "mail"; mailMessageId: string } | { kind: "customer"; organizationId: string } | { kind: "monitoring" } | null {
  if (n.ticketNumber !== null) return { kind: "ticket", ticketNumber: n.ticketNumber };
  if (n.mailMessageId) return { kind: "mail", mailMessageId: n.mailMessageId };
  // Monitoring ohne Ticket (z. B. Kunde deaktiviert oder Ticket gelöscht): zur Übersicht.
  if (n.type === "MONITOR_DOWN" || n.type === "MONITOR_UP") return { kind: "monitoring" };
  if (n.organizationId) return { kind: "customer", organizationId: n.organizationId };
  return null;
}

/** Status einer E-Mail. FAILED gibt es für Eingang (Verarbeitung) und Ausgang (Versand/Zustellung). */
export const MAIL_STATUS_LABEL: Record<MailStatus, string> = {
  PROCESSED: "Zugeordnet",
  UNASSIGNED: "Nicht zugeordnet",
  IGNORED: "Aussortiert",
  FAILED: "Fehlgeschlagen",
  QUEUED: "Wartet auf Versand",
  SENDING: "Wird gesendet",
  SENT: "Gesendet",
};

export const MAIL_DIRECTION_LABEL: Record<MailDirection, string> = { INBOUND: "Eingegangen", OUTBOUND: "Gesendet" };

export const AUDIT_FIELD_LABEL: Record<string, string> = {
  subject: "Betreff",
  status: "Status",
  priority: "Priorität",
  assigneeId: "Bearbeiter",
  contactId: "Ansprechpartner",
  categoryId: "Kategorie",
  contractId: "Supportvertrag",
  dueAt: "Fälligkeit",
  followUpAt: "Wiedervorlage",
  followUpNote: "Wiedervorlage-Notiz",
  tags: "Tags",
  category: "Kategorie",
  channel: "Kanal",
  ccEmails: "CC-Empfänger",
  resolutionCodeId: "Lösungsart",
  salutation: "Anrede",
  replyGreeting: "Anrede in Antworten",
  resolution: "Lösung",
  resolutionRequirement: "Pflicht beim Lösen",
  // Kunden und Ansprechpartner
  name: "Name",
  customerNumber: "Kundennummer",
  domains: "E-Mail-Domains",
  website: "Website",
  phone: "Telefon",
  address: "Anschrift",
  notes: "Notizen",
  technicalNotes: "Systemlandschaft",
  defaultHourlyRateCents: "Standard-Stundensatz",
  isActive: "Aktiv",
  isVip: "VIP-Kunde",
  surveyOptOut: "Keine Zufriedenheitsumfragen",
  firstName: "Vorname",
  lastName: "Nachname",
  email: "E-Mail",
  mobile: "Mobil",
  position: "Funktion",
  isPrimary: "Hauptansprechpartner",
  // Supportverträge
  contractNumber: "Vertragsnummer",
  validFrom: "Gültig ab",
  validTo: "Gültig bis",
  slaPolicyId: "SLA-Richtlinie",
  hourlyRateCents: "Stundensatz",
  includedMinutes: "Kontingent",
  quotaPeriod: "Kontingentperiode",
  roundingMode: "Rundung",
  roundingIncrementMinutes: "Takt",
  minimumMinutes: "Mindestdauer",
  isDefault: "Standard",
  // Zeitbuchungen
  durationMinutes: "Dauer",
  billable: "Abrechenbar",
  description: "Tätigkeit",
  // Benutzer und Stammdaten
  role: "Rolle",
  restrictedToOrganizations: "Auf einzelne Kunden beschränkt",
  color: "Farbe",
  code: "Code",
  billableByDefault: "Standardmäßig abrechenbar",
  sortOrder: "Reihenfolge",
  // Feiertage (SLA)
  statutoryEnabled: "Gesetzliche Feiertage",
  state: "Bundesland",
  // E-Mail
  from: "Absender",
  recipients: "Empfänger",
  reason: "Grund",
  result: "Ergebnis",
  report: "Zustellbericht",
  displayName: "Anzeigename",
  signatureChanged: "Signatur geändert",
  textChanged: "Text geändert",
  domainAdded: "Domain hinterlegt",
  source: "Quelle",
  // KI und Wissen (Phase 3)
  aiProcessing: "KI-Verarbeitung",
  // Kundenportal
  portalAccess: "Zugang zum Kundenportal",
  portalSeesAllCompanyTickets: "Sieht alle Tickets der Firma",
  title: "Titel",
  organizationId: "Kunde",
  // Monitoring
  params: "Parameter",
  intervalSeconds: "Intervall (Sekunden)",
  failureThreshold: "Fehlschläge bis Störung",
  enabled: "Eingeschaltet",
  ticketPriority: "Ticketpriorität",
};

export const AI_PROCESSING_LABEL = { ALLOWED: "erlaubt", DISABLED: "ausgeschaltet" } as const;

export const KNOWLEDGE_STATUS_LABEL = { DRAFT: "Entwurf", RELEASED: "Freigegeben", OUTDATED: "Veraltet" } as const;

export const AI_PURPOSE_LABEL: Record<string, string> = {
  TICKET_ANALYSIS: "Ticket-Analyse",
  KNOWLEDGE_DRAFT: "Wissensartikel-Entwurf",
  EMBEDDING_INDEX: "Suchindex (Embeddings)",
  EMBEDDING_QUERY: "Semantische Suche",
  CONNECTION_TEST: "Verbindungstest",
  COPILOT_DRAFT: "Copilot: Antwortentwurf",
  COPILOT_REWRITE: "Copilot: Umschreiben",
  SIGNATURE_LEARN: "Signatur lernen",
  ATTACHMENT_OCR: "Texterkennung (Bild)",
  RESOLUTION_SUGGEST: "Lösungsvorschlag",
  TASKS_SUGGEST: "Aufgabenvorschlag",
};

export const AI_PROVIDER_LABEL: Record<string, string> = { BEDROCK: "Amazon Bedrock", ANTHROPIC: "Anthropic API", AZURE_OPENAI: "Azure OpenAI" };
