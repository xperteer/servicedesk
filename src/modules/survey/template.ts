import type { SatisfactionRating } from "@/generated/prisma/enums";
import { ValidationError } from "@/lib/errors";
import { escapeHtml, isEmptyHtml, replaceInlineImages, sanitizeRichText } from "@/lib/html";
import { SATISFACTION_EMOJI, SATISFACTION_LABEL, SATISFACTION_ORDER } from "@/lib/labels";
import type { Lang } from "@/lib/language";
import { RATING_PARAM_OF } from "./policy";

/** Bewertungen in Kundensprache (Links der E-Mail; die Seite selbst übersetzt das Kundenportal). */
export const SATISFACTION_LABEL_EN: Record<SatisfactionRating, string> = { SATISFIED: "Satisfied", NEUTRAL: "Neutral", UNSATISFIED: "Dissatisfied" };

/**
 * Text der Umfrage-E-Mail: ein bearbeitbarer Einleitungstext (Verwaltung → E-Mail → „Zufriedenheitsumfrage“) mit
 * Platzhaltern, darunter fest die drei Bewertungslinks und der Hinweis auf die automatische E-Mail.
 *
 * Die Links enthalten zunächst den Platzhalter `SURVEY_TOKEN_MARKER`; erst der Versand (`outbound.ts`) setzt das
 * signierte Token ein. Gespeichert (Nachricht im Verlauf, `MailMessage.bodyHtml`) ist also nie ein gültiger Link.
 */

export const SURVEY_PLACEHOLDERS = ["{{ticket.number}}", "{{ticket.subject}}", "{{contact.name}}"] as const;
const KNOWN = new Set(["ticket.number", "ticket.subject", "contact.name"]);
const PLACEHOLDER = /\{\{\s*([a-zA-Z0-9_.]+)\s*\}\}/g;

/** Platzhalter des Tokens in den gespeicherten Links (nur Buchstaben und Unterstriche – übersteht die Bereinigung). */
export const SURVEY_TOKEN_MARKER = "__UMFRAGE_TOKEN__";

export const DEFAULT_SURVEY_HTML =
  "<p>Guten Tag {{contact.name}},</p>" +
  "<p>wir haben Ihr Anliegen „{{ticket.subject}}“ (<strong>{{ticket.number}}</strong>) als gelöst markiert. Wie zufrieden sind Sie mit unserer Unterstützung? Ein Klick genügt – auf der folgenden Seite können Sie uns auf Wunsch noch ein paar Worte mitgeben.</p>";

/** Vorschlag für die englische Fassung (optional – ohne sie erhalten englischsprachige Ansprechpartner die deutsche). */
export const DEFAULT_SURVEY_HTML_EN =
  "<p>Hello {{contact.name}},</p>" +
  "<p>we have marked your request “{{ticket.subject}}” (<strong>{{ticket.number}}</strong>) as solved. How satisfied are you with our support? One click is enough – on the following page you can add a few words if you like.</p>";

export function unknownSurveyPlaceholders(html: string): string[] {
  const unknown = new Set<string>();
  for (const match of html.matchAll(PLACEHOLDER)) if (!KNOWN.has(match[1]!)) unknown.add(`{{${match[1]}}}`);
  return [...unknown];
}

/** Bereinigt den Einleitungstext; `null`, wenn er leer ist. Unbekannte Platzhalter werden abgelehnt. */
export function cleanSurveyHtml(html: string | null): string | null {
  if (html === null) return null;
  const clean = sanitizeRichText(html);
  if (isEmptyHtml(clean)) return null;
  const unknown = unknownSurveyPlaceholders(clean);
  if (unknown.length) throw new ValidationError(`Unbekannter Platzhalter ${unknown.join(", ")}. Möglich sind ${SURVEY_PLACEHOLDERS.join(", ")}.`);
  return clean;
}

/** Adresse der öffentlichen Umfrageseite – mit Platzhalter statt Token, wenn `token` fehlt. */
export function surveyPageUrl(base: string, token: string | null, rating?: SatisfactionRating): string {
  const url = `${base}/umfrage/${token ?? SURVEY_TOKEN_MARKER}`;
  return rating ? `${url}?bewertung=${RATING_PARAM_OF[rating]}` : url;
}

/**
 * Vollständiger Text der Umfrage (Nachricht im Verlauf und Inhalt der E-Mail, noch ohne Token): Einleitung mit
 * maskierten Werten, die drei Bewertungslinks und der Hinweis „automatisch gesendet“ – Links und Hinweis in der Sprache
 * der Einleitung (`language`).
 */
export function renderSurveyHtml(introHtml: string, values: { ticketReference: string; ticketSubject: string; contactName: string | null }, pageBase: string, language: Lang = "DE"): string {
  const map: Record<string, string> = {
    "ticket.number": escapeHtml(values.ticketReference),
    "ticket.subject": escapeHtml(values.ticketSubject),
    "contact.name": escapeHtml(values.contactName ?? ""),
  };
  const intro = introHtml.replace(PLACEHOLDER, (match, key: string) => map[key] ?? match);
  const labels = language === "EN" ? SATISFACTION_LABEL_EN : SATISFACTION_LABEL;
  const links = SATISFACTION_ORDER.map((r) => `<a href="${escapeHtml(surveyPageUrl(pageBase, null, r))}">${SATISFACTION_EMOJI[r]} ${labels[r]}</a>`).join(" &nbsp;·&nbsp; ");
  const footer =
    language === "EN"
      ? "<p><em>This email was sent automatically. Your rating is voluntary; you can still change it for 7 days after submitting. " +
        "Clicking a link does not save anything yet – only “Submit rating” on the page does.</em></p>"
      : "<p><em>Diese E-Mail wurde automatisch gesendet. Ihre Bewertung ist freiwillig; Sie können sie nach dem Absenden noch 7 Tage lang ändern. " +
        "Ein Klick auf einen Link speichert noch nichts – erst „Bewertung senden“ auf der Seite.</em></p>";
  return sanitizeRichText(replaceInlineImages(`${intro}<p>${links}</p>${footer}`));
}

/** Eine ruhige Form für alle drei Antworten (lib/mail-brand.ts): weiß, feiner Rand, Schrift im Dunkelblau des Logos. */
const NEUTRAL_LINK = "background:#ffffff;color:#2f3a81;border:1px solid #c9d0da";
const LINK_STYLE: Record<SatisfactionRating, string> = { SATISFIED: NEUTRAL_LINK, NEUTRAL: NEUTRAL_LINK, UNSATISFIED: NEUTRAL_LINK };

/**
 * Setzt beim Versand das Token in die gespeicherten Links ein und gestaltet sie als Schaltflächen (Inline-Stile, weil
 * E-Mail-Programme keine Stylesheets laden). Nur Links auf genau `pageBase/umfrage/<Platzhalter>` werden ersetzt.
 */
export function injectSurveyToken(storedHtml: string, pageBase: string, token: string): string {
  const prefix = escapeHtml(surveyPageUrl(pageBase, null));
  // Die Bereinigung ergänzt an jedem Link rel und target; weitere Attribute bleiben unverändert erhalten.
  return storedHtml.replace(/<a href="([^"]*)"([^>]*)>/g, (match, href: string, rest: string) => {
    if (!href.startsWith(prefix)) return match;
    const query = href.slice(prefix.length);
    const param = /^\?bewertung=(zufrieden|neutral|unzufrieden)$/.exec(query);
    if (!param && query !== "") return match;
    const rating = param ? (Object.entries(RATING_PARAM_OF).find(([, v]) => v === param[1])![0] as SatisfactionRating) : null;
    const style = `display:inline-block;padding:8px 14px;margin:4px 2px;border-radius:6px;text-decoration:none;font-weight:600;${rating ? LINK_STYLE[rating] : ""}`;
    return `<a href="${escapeHtml(surveyPageUrl(pageBase, token, rating ?? undefined))}"${rest} style="${style}">`;
  });
}
