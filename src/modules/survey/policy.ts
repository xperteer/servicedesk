import type { SatisfactionRating, TicketChannel, TicketStatus } from "@/generated/prisma/enums";

/**
 * Regeln der Zufriedenheitsumfrage als reine Funktionen (docs/AUSWERTUNG.md, Abschnitt „Zufriedenheitsumfrage“):
 * wer eine Umfrage erhält, wie lange der Link gilt und wie lange sich eine Bewertung ändern lässt.
 */

/** So lange nach dem Versand nimmt der Link eine Bewertung an. */
export const SURVEY_VALID_DAYS = 30;
/** So lange nach der ersten Bewertung lässt sie sich noch ändern (höchstens bis zum Ablauf des Links). */
export const SURVEY_CHANGE_DAYS = 7;
/** Vorgabe: höchstens eine Umfrage per E-Mail je Ansprechpartner in so vielen Tagen. */
export const DEFAULT_SURVEY_INTERVAL_DAYS = 14;
export const SURVEY_FEEDBACK_MAX = 2000;

const DAY_MS = 86_400_000;

/**
 * Kanäle, deren Tickets nie eine Umfrage erhalten. „MONITORING“ (automatisch aus der Überwachung angelegte Tickets) gibt
 * es in diesem Stand nicht als Kanal; der Vergleich als Text hält die Regel gültig, sobald er hinzukommt.
 */
const EXCLUDED_CHANNELS: ReadonlySet<string> = new Set(["MONITORING"]);

/** Bewertung aus dem Link der E-Mail (`?bewertung=zufrieden`). Unbekanntes ergibt keine Vorauswahl. */
export const RATING_PARAM: Record<string, SatisfactionRating> = { zufrieden: "SATISFIED", neutral: "NEUTRAL", unzufrieden: "UNSATISFIED" };
export const RATING_PARAM_OF: Record<SatisfactionRating, string> = { SATISFIED: "zufrieden", NEUTRAL: "neutral", UNSATISFIED: "unzufrieden" };

export function ratingFromParam(value: string | string[] | undefined | null): SatisfactionRating | null {
  const text = Array.isArray(value) ? value[0] : value;
  return text ? (RATING_PARAM[text.trim().toLowerCase()] ?? null) : null;
}

export function surveyExpiry(sentAt: Date): Date {
  return new Date(sentAt.getTime() + SURVEY_VALID_DAYS * DAY_MS);
}

export type SurveyWindow =
  /** Noch keine Bewertung, Link gültig. */
  | { state: "open" }
  /** Bewertet; Änderung bis `until` möglich. */
  | { state: "changeable"; until: Date }
  /** Bewertet; Änderungsfrist vorbei. */
  | { state: "final" }
  /** Ohne Bewertung abgelaufen. */
  | { state: "expired" };

/** Zustand einer Umfrage zum Zeitpunkt `now`. */
export function surveyWindow(survey: { expiresAt: Date; firstRespondedAt: Date | null }, now: Date): SurveyWindow {
  if (!survey.firstRespondedAt) return now < survey.expiresAt ? { state: "open" } : { state: "expired" };
  const until = new Date(Math.min(survey.firstRespondedAt.getTime() + SURVEY_CHANGE_DAYS * DAY_MS, survey.expiresAt.getTime()));
  return now < until ? { state: "changeable", until } : { state: "final" };
}

export type SurveyTicketFacts = {
  status: TicketStatus;
  channel: TicketChannel | string;
  deletedAt: Date | null;
  mergedIntoId: string | null;
  /** Kundennachricht bzw. öffentliche Antwort je erfasst? Ohne beides war das Ticket rein intern. */
  lastCustomerMessageAt: Date | null;
  lastAgentReplyAt: Date | null;
  organization: { isActive: boolean; surveyOptOut: boolean };
  contact: { isActive: boolean; email: string | null } | null;
};

export type SurveySkipReason =
  | "disabled"
  | "not_solved"
  | "trash"
  | "merged"
  | "channel"
  | "internal_only"
  | "no_contact"
  | "no_email"
  | "organization_excluded"
  | "already_surveyed"
  | "recently_surveyed";

/** Lesbare Gründe – für Protokoll und Tests. */
export const SURVEY_SKIP_LABEL: Record<SurveySkipReason, string> = {
  disabled: "Zufriedenheitsumfrage ausgeschaltet",
  not_solved: "Ticket ist nicht mehr gelöst",
  trash: "Ticket im Papierkorb",
  merged: "Ticket wurde zusammengeführt",
  channel: "Kanal ohne Umfrage",
  internal_only: "Rein internes Ticket (kein Austausch mit dem Kunden)",
  no_contact: "Kein aktiver Ansprechpartner",
  no_email: "Ansprechpartner ohne E-Mail-Adresse",
  organization_excluded: "Kunde von Umfragen ausgenommen",
  already_surveyed: "Zu diesem Ticket gab es bereits eine Umfrage",
  recently_surveyed: "Ansprechpartner hat kürzlich bereits eine Umfrage erhalten",
};

/**
 * Darf zu diesem Ticket eine Umfrage gehen? `channel`: EMAIL verlangt eine E-Mail-Adresse und beachtet den Abstand je
 * Ansprechpartner; PORTAL (der Kunde hat selbst „Problem gelöst“ gewählt) nicht.
 */
export function surveySkipReason(
  input: { enabled: boolean; ticket: SurveyTicketFacts; hasSurvey: boolean; recentEmailSurvey: boolean; acceptClosed?: boolean },
  channel: "EMAIL" | "PORTAL",
): SurveySkipReason | null {
  const t = input.ticket;
  if (!input.enabled) return "disabled";
  if (t.deletedAt) return "trash";
  if (t.mergedIntoId) return "merged";
  // Verzögerte Umfrage: Ein inzwischen automatisch geschlossenes Ticket war gelöst – die Umfrage gilt weiter.
  if (t.status !== "SOLVED" && !(input.acceptClosed && t.status === "CLOSED")) return "not_solved";
  if (EXCLUDED_CHANNELS.has(String(t.channel))) return "channel";
  if (input.hasSurvey) return "already_surveyed";
  if (!t.organization.isActive || t.organization.surveyOptOut) return "organization_excluded";
  if (!t.contact || !t.contact.isActive) return "no_contact";
  if (channel === "EMAIL") {
    if (!t.lastCustomerMessageAt && !t.lastAgentReplyAt) return "internal_only";
    if (!t.contact.email) return "no_email";
    if (input.recentEmailSurvey) return "recently_surveyed";
  }
  return null;
}

/** Beginn des Zeitfensters, in dem eine frühere Umfrage per E-Mail eine neue verhindert. */
export function throttleSince(now: Date, intervalDays: number): Date {
  return new Date(now.getTime() - intervalDays * DAY_MS);
}

/** Kommentar des Kunden: reiner Text, Steuerzeichen entfernt, gekürzt; leer → null. */
export function cleanFeedback(text: string | null | undefined): string | null {
  if (!text) return null;
  const clean = text.replace(/\r\n?/g, "\n").replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, "").trim();
  return clean ? clean.slice(0, SURVEY_FEEDBACK_MAX) : null;
}
