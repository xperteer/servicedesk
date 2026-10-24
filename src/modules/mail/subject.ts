import { FORWARD_PREFIX, REPLY_PREFIX as REPLY_PREFIX_OF, type Lang } from "@/lib/language";

/**
 * Betreffzeilen: Ticketkennung „[TAG-<Nummer>]“ lesen und schreiben, Antwort-/Weiterleitungspräfixe entfernen.
 * Präfixe beim Schreiben folgen der Sprache des Empfängers („AW:“/„WG:“ bzw. „RE:“/„FW:“).
 */

/** Übliche Präfixe deutscher und englischer Programme, auch mit Zähler („Re[2]:“, „AW (3):“). */
const REPLY_PREFIX = /^\s*(?:re|aw|antw|antwort|wg|wtr|fw|fwd|tr|sv|vs|weitergeleitet)\s*(?:\[\d+\]|\(\d+\))?\s*[:：]\s*/i;
/** Nur die Weiterleitungspräfixe („WG:“, „Fwd:“, „FW:“, „TR:“, „Weitergeleitet:“). */
const FORWARD_PREFIX_PATTERN = /^\s*(?:wg|wtr|fw|fwd|tr|weitergeleitet)\s*(?:\[\d+\]|\(\d+\))?\s*[:：]/i;
/** Eine Kennung in eckigen Klammern vor dem Präfix („[SD-12] WG: …“, „[EXTERN] Fwd: …“). */
const LEADING_BRACKET = /^\s*\[[^\]]{1,40}\]\s*/;

const MAX_SUBJECT_LENGTH = 250;

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function tokenPattern(tag: string, flags: string): RegExp {
  // Großzügig beim Lesen (Groß-/Kleinschreibung, Leerzeichen), streng beim Schreiben.
  return new RegExp(`\\[\\s*${escapeRegExp(tag)}\\s*-\\s*(\\d{1,9})\\s*\\]`, flags);
}

export function ticketToken(tag: string, ticketNumber: number): string {
  return `[${tag}-${ticketNumber}]`;
}

/** Alle im Betreff genannten Ticketnummern (in Reihenfolge des Auftretens, ohne Duplikate). */
export function findTicketNumbers(subject: string, tag: string): number[] {
  const numbers: number[] = [];
  for (const match of subject.matchAll(tokenPattern(tag, "gi"))) {
    const n = Number(match[1]);
    if (Number.isSafeInteger(n) && n > 0 && !numbers.includes(n)) numbers.push(n);
  }
  return numbers;
}

export function stripTicketTokens(subject: string, tag: string): string {
  return subject.replace(tokenPattern(tag, "gi"), " ").replace(/\s+/g, " ").trim();
}

/** Entfernt alle führenden Antwort- und Weiterleitungspräfixe („AW: RE: Fwd: …“). */
export function stripReplyPrefixes(subject: string): string {
  let current = subject.replace(/\s+/g, " ").trim();
  for (let i = 0; i < 50 && REPLY_PREFIX.test(current); i++) current = current.replace(REPLY_PREFIX, "").trim();
  return current;
}

/**
 * Beginnt der Betreff mit einem Weiterleitungspräfix? Maßgeblich ist das äußerste Präfix: „WG: AW: …“ ist eine
 * Weiterleitung, „AW: WG: …“ die Antwort auf eine Weiterleitung. Eine Kennung in eckigen Klammern davor zählt nicht.
 */
export function hasForwardPrefix(subject: string | null | undefined): boolean {
  let current = (subject ?? "").replace(/\s+/g, " ");
  for (let i = 0; i < 3 && LEADING_BRACKET.test(current); i++) current = current.replace(LEADING_BRACKET, "");
  return FORWARD_PREFIX_PATTERN.test(current);
}

function baseSubject(subject: string, tag: string): string {
  // Kennungen können vor oder zwischen Präfixen stehen („[SD-1] AW: …“): abwechselnd entfernen, bis nichts mehr übrig ist.
  let current = subject;
  for (let i = 0; i < 5; i++) {
    const next = stripReplyPrefixes(stripTicketTokens(current, tag));
    if (next === current) break;
    current = next;
  }
  return current;
}

function truncate(text: string, max: number): string {
  return text.length <= max ? text : `${text.slice(0, Math.max(0, max - 1)).trimEnd()}…`;
}

/** Betreff für ein neues Ticket aus einer E-Mail: ohne Präfixe und Kennungen, in der Länge begrenzt, nie leer. */
export function ticketSubjectFromMail(subject: string | null | undefined, tag: string): string {
  const cleaned = truncate(baseSubject((subject ?? "").replace(/[\u0000-\u001f\u007f]/g, " "), tag), MAX_SUBJECT_LENGTH);
  if (cleaned.length >= 3) return cleaned;
  return cleaned ? `E-Mail: ${cleaned}` : "(Kein Betreff)";
}

/**
 * Betreff einer ausgehenden Antwort. Mit E-Mail-Verlauf: „AW: <Betreff des Verlaufs> [TAG-Nr]“ – Präfixe werden
 * nicht gestapelt. Ohne Verlauf: „<Ticketbetreff> [TAG-Nr]“. Die Kennung steht immer genau einmal im Betreff.
 */
export function buildOutboundSubject(input: { ticketSubject: string; ticketNumber: number; threadSubject?: string | null; tag: string; language?: Lang }): string {
  const token = ticketToken(input.tag, input.ticketNumber);
  // Englisch: „RE:“ statt „AW:“.
  const prefix = input.threadSubject != null ? REPLY_PREFIX_OF[input.language ?? "DE"] : "";
  const base = baseSubject(input.threadSubject ?? input.ticketSubject, input.tag) || baseSubject(input.ticketSubject, input.tag) || (input.language === "EN" ? "Your request" : "Ihre Anfrage");
  return `${prefix}${truncate(base, MAX_SUBJECT_LENGTH - prefix.length - token.length - 1)} ${token}`;
}

/**
 * Betreff einer Weiterleitung an Dritte: „WG: <Ticketbetreff> [TAG-Nr]“. Die Kennung bleibt erhalten, damit Antworten
 * des Empfängers dem Ticket zugeordnet werden (siehe `inbound.ts`, Antworten auf Weiterleitungen).
 */
export function buildForwardSubject(input: { ticketSubject: string; ticketNumber: number; tag: string; language?: Lang }): string {
  const token = ticketToken(input.tag, input.ticketNumber);
  // Englisch: „FW:“ statt „WG:“.
  const prefix = FORWARD_PREFIX[input.language ?? "DE"];
  const base = baseSubject(input.ticketSubject, input.tag) || (input.language === "EN" ? "Forwarded request" : "Weitergeleitete Anfrage");
  return `${prefix}${truncate(base, MAX_SUBJECT_LENGTH - prefix.length - token.length - 1)} ${token}`;
}
