import { ValidationError } from "@/lib/errors";
import { escapeHtml, isEmptyHtml, sanitizeRichText } from "@/lib/html";
import type { Lang } from "@/lib/language";

/**
 * Lösungsmeldung (docs/LOESUNG.md) als reine Funktionen: Text mit Platzhaltern, Einsetzen der Werte und wann die
 * Meldung entfällt. Die Meldung geht sofort beim Lösen hinaus; die Zufriedenheitsumfrage folgt je nach Einstellung
 * später (SurveySettings.delayHours), damit der Kunde nicht zwei E-Mails auf einmal erhält.
 */

export const SOLVED_NOTICE_PLACEHOLDERS = ["{{ticket.number}}", "{{ticket.subject}}", "{{contact.name}}", "{{ticket.resolution}}"] as const;
const KNOWN = new Set(["ticket.number", "ticket.subject", "contact.name", "ticket.resolution"]);
const PLACEHOLDER = /\{\{\s*([a-zA-Z0-9_.]+)\s*\}\}/g;

/** Wer eben selbst öffentlich geantwortet hat („Senden als Gelöst“), hat den Kunden schon informiert. */
export const RECENT_REPLY_MINUTES = 10;

export const DEFAULT_SOLVED_NOTICE_HTML =
  "<p>Guten Tag {{contact.name}},</p>" +
  "<p>wir haben Ihr Anliegen „{{ticket.subject}}“ (<strong>{{ticket.number}}</strong>) gelöst.</p>" +
  "<p>{{ticket.resolution}}</p>" +
  "<p>Sollte das Problem weiterhin bestehen oder erneut auftreten, antworten Sie einfach auf diese E-Mail – dann kümmern wir uns sofort weiter darum.</p>";

export const DEFAULT_SOLVED_NOTICE_HTML_EN =
  "<p>Hello {{contact.name}},</p>" +
  "<p>we have solved your request “{{ticket.subject}}” (<strong>{{ticket.number}}</strong>).</p>" +
  "<p>{{ticket.resolution}}</p>" +
  "<p>If the problem persists or occurs again, simply reply to this email and we will continue to take care of it right away.</p>";

export function unknownSolvedNoticePlaceholders(html: string): string[] {
  const unknown = new Set<string>();
  for (const match of html.matchAll(PLACEHOLDER)) if (!KNOWN.has(match[1]!)) unknown.add(`{{${match[1]}}}`);
  return [...unknown];
}

/** Bereinigt den Text; `null`, wenn er leer ist. Unbekannte Platzhalter werden abgelehnt. */
export function cleanSolvedNoticeHtml(html: string | null): string | null {
  if (html === null) return null;
  const clean = sanitizeRichText(html);
  if (isEmptyHtml(clean)) return null;
  const unknown = unknownSolvedNoticePlaceholders(clean);
  if (unknown.length) throw new ValidationError(`Unbekannter Platzhalter ${unknown.join(", ")}. Möglich sind ${SOLVED_NOTICE_PLACEHOLDERS.join(", ")}.`);
  return clean;
}

/** Die Lösung als Text im Absatz: „Lösung: …“ mit Zeilenumbrüchen; leer, wenn sie fehlt oder nicht mitgesendet wird. */
export function resolutionHtml(resolution: string | null, language: Lang = "DE"): string {
  const text = resolution?.trim();
  if (!text) return "";
  return `<strong>${language === "EN" ? "Solution" : "Lösung"}:</strong> ${escapeHtml(text).replace(/\r?\n/g, "<br>")}`;
}

export type SolvedNoticeValues = { ticketReference: string; ticketSubject: string; contactName: string | null; resolution: string | null };

/** Text der Lösungsmeldung mit maskierten Werten; Absätze, die nur aus einem leeren Platzhalter bestanden, entfallen. */
export function renderSolvedNoticeHtml(template: string, values: SolvedNoticeValues, language: Lang = "DE"): string {
  const map: Record<string, string> = {
    "ticket.number": escapeHtml(values.ticketReference),
    "ticket.subject": escapeHtml(values.ticketSubject),
    "contact.name": escapeHtml(values.contactName ?? ""),
    "ticket.resolution": resolutionHtml(values.resolution, language),
  };
  const filled = template.replace(PLACEHOLDER, (match, key: string) => map[key] ?? match).replace(/<p>\s*<\/p>/g, "");
  return sanitizeRichText(filled);
}

export type SolvedNoticeFacts = {
  status: string;
  channel: string;
  deletedAt: Date | null;
  mergedIntoId: string | null;
  lastCustomerMessageAt: Date | null;
  lastAgentReplyAt: Date | null;
  organization: { isActive: boolean };
  contact: { isActive: boolean; email: string | null } | null;
};

export type SolvedNoticeSkipReason =
  | "disabled"
  | "not_solved"
  | "trash"
  | "merged"
  | "channel"
  | "internal_only"
  | "solved_by_contact"
  | "replied_just_now"
  | "no_contact"
  | "no_email"
  | "organization_inactive"
  | "already_sent";

export const SOLVED_NOTICE_SKIP_LABEL: Record<SolvedNoticeSkipReason, string> = {
  disabled: "Lösungsmeldung ausgeschaltet",
  not_solved: "Ticket ist nicht mehr gelöst",
  trash: "Ticket im Papierkorb",
  merged: "Ticket wurde zusammengeführt",
  channel: "Kanal ohne Lösungsmeldung (Monitoring)",
  internal_only: "Rein internes Ticket (kein Austausch mit dem Kunden)",
  solved_by_contact: "Der Kunde hat das Ticket selbst als gelöst markiert",
  replied_just_now: "Der Bearbeiter hat eben selbst geantwortet",
  no_contact: "Kein aktiver Ansprechpartner",
  no_email: "Ansprechpartner ohne E-Mail-Adresse",
  organization_inactive: "Kunde ist inaktiv",
  already_sent: "Lösungsmeldung zu dieser Lösung bereits gesendet",
};

export function solvedNoticeSkipReason(input: { enabled: boolean; ticket: SolvedNoticeFacts; byContact: boolean; alreadySent: boolean }, now: Date): SolvedNoticeSkipReason | null {
  const t = input.ticket;
  if (!input.enabled) return "disabled";
  if (t.deletedAt) return "trash";
  if (t.mergedIntoId) return "merged";
  if (t.status !== "SOLVED") return "not_solved";
  if (t.channel === "MONITORING") return "channel";
  if (input.byContact) return "solved_by_contact";
  if (input.alreadySent) return "already_sent";
  if (!t.lastCustomerMessageAt && !t.lastAgentReplyAt) return "internal_only";
  if (t.lastAgentReplyAt && now.getTime() - t.lastAgentReplyAt.getTime() < RECENT_REPLY_MINUTES * 60_000) return "replied_just_now";
  if (!t.organization.isActive) return "organization_inactive";
  if (!t.contact || !t.contact.isActive) return "no_contact";
  if (!t.contact.email) return "no_email";
  return null;
}

/** Fälligkeit der verzögerten Umfrage; null bei 0 Stunden (sofort). */
export function surveyDueAt(solvedAt: Date, delayHours: number): Date | null {
  return delayHours > 0 ? new Date(solvedAt.getTime() + delayHours * 3_600_000) : null;
}
