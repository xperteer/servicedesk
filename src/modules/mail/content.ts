import { escapeHtml, exceedsNestingDepth, htmlToText, normalizeContentId, sanitizeEmailHtml, sanitizeRichText, textToHtml } from "@/lib/html";
import { wellFormed } from "@/lib/text";
import { fromGraphRecipient, type MailAddress } from "./addresses";
import type { GraphBody, GraphMessage } from "./graph";
import { buildHeaderMap, headerValue, normalizeMessageId, parseMessageIds, type HeaderMap } from "./headers";

/**
 * Inhalt eingehender E-Mails. Alles hier Verarbeitete stammt vom Absender und ist nicht vertrauenswürdig:
 * HTML wird auf die Positivliste reduziert, entfernte Ressourcen werden nie geladen, Größen sind begrenzt.
 */

export type MailBody = { html: string | null; text: string | null };

/** Eingegangene E-Mail in der Form, mit der Klassifikation und Übernahme arbeiten. */
export type ParsedMail = {
  /** Unveränderliche Graph-ID; `null`, wenn die Nachricht nur noch aus dem eigenen Bestand bekannt ist. */
  graphId: string | null;
  internetMessageId: string | null;
  conversationId: string | null;
  inReplyTo: string | null;
  references: string[];
  from: MailAddress | null;
  to: MailAddress[];
  cc: MailAddress[];
  replyTo: MailAddress | null;
  subject: string;
  receivedAt: Date;
  hasAttachments: boolean;
  headers: HeaderMap;
  /** Vollständiger Inhalt. */
  body: MailBody;
  /** Nur der neue Teil dieser Nachricht (ohne zitierten Verlauf), sofern Exchange ihn liefert. */
  uniqueBody: MailBody | null;
};

/**
 * Obergrenze für den Rohinhalt (HTML bzw. Text) einer E-Mail, der überhaupt verarbeitet wird. Was darüber hinausgeht,
 * wird vor der Bereinigung abgeschnitten – die Rechenzeit der Bereinigung wächst mit der Länge des Rohinhalts.
 */
export const MAX_RAW_BODY_CHARS = 2_000_000;
/** Obergrenze für den Text einer Ticketnachricht aus einer E-Mail. */
export const MAX_COMMENT_HTML_CHARS = 150_000;
/** Obergrenze für das gespeicherte Original („Original anzeigen“). */
export const MAX_STORED_HTML_CHARS = 1_000_000;
const MAX_SUBJECT_CHARS = 500;

/** Text, der an die Stelle eines nicht abgerufenen Inhalts tritt (siehe `GraphMessage.bodyOmitted`). */
export const BODY_OMITTED_TEXT = "(Der Text dieser E-Mail ist ungewöhnlich groß und wurde nicht übernommen. Die vollständige Nachricht liegt im Postfach.)";

function toMailBody(body: GraphBody | null | undefined): MailBody {
  const content = typeof body?.content === "string" ? body.content : "";
  return (body?.contentType ?? "html").toLowerCase() === "text" ? { html: null, text: content } : { html: content, text: null };
}

export function cleanSubject(raw: string | null | undefined): string {
  const cleaned = (raw ?? "")
    .replace(/[\u0000-\u001f\u007f‎‏‪-‮⁦-⁩]/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, MAX_SUBJECT_CHARS);
  // Nach dem Kürzen: Ein in der Mitte getrenntes Zeichenpaar (Emoji) ließe sich in JSON-Spalten nicht speichern.
  return wellFormed(cleaned).trim();
}

export function parseGraphMessage(m: GraphMessage, fallbackReceivedAt: Date): ParsedMail {
  const headers = buildHeaderMap(m.internetMessageHeaders);
  const received = m.receivedDateTime ? new Date(m.receivedDateTime) : fallbackReceivedAt;
  const unique = m.uniqueBody ? toMailBody(m.uniqueBody) : null;
  return {
    graphId: m.id,
    internetMessageId: normalizeMessageId(m.internetMessageId) ?? normalizeMessageId(headerValue(headers, "message-id")),
    conversationId: m.conversationId,
    inReplyTo: normalizeMessageId(headerValue(headers, "in-reply-to")),
    references: parseMessageIds(headerValue(headers, "references")),
    from: fromGraphRecipient(m.from) ?? fromGraphRecipient(m.sender),
    to: m.toRecipients.flatMap((r) => fromGraphRecipient(r) ?? []),
    cc: m.ccRecipients.flatMap((r) => fromGraphRecipient(r) ?? []),
    replyTo: m.replyTo.flatMap((r) => fromGraphRecipient(r) ?? [])[0] ?? null,
    subject: cleanSubject(m.subject),
    receivedAt: Number.isNaN(received.getTime()) ? fallbackReceivedAt : received,
    hasAttachments: m.hasAttachments,
    headers,
    body: m.bodyOmitted ? { html: null, text: BODY_OMITTED_TEXT } : toMailBody(m.body),
    uniqueBody: m.bodyOmitted ? null : unique,
  };
}

/** Content-IDs, auf die der Text per `cid:` verweist (in Vergleichsform). */
export function referencedContentIds(body: MailBody): Set<string> {
  const ids = new Set<string>();
  for (const match of (body.html ?? "").matchAll(/\bcid:([^"'\s>)]+)/gi)) ids.add(normalizeContentId(match[1]!));
  return ids;
}

/** In den Text eingebettete Dateien (`data:`-Adressen) werden nie übernommen; vorab entfernt, zählen sie nicht zur Länge. */
const EMBEDDED_DATA = /data:[a-z0-9.+\/-]{1,100};base64,[a-z0-9+\/=\s]{64,}/gi;

const RAW_LIMIT_NOTE = "Die E-Mail ist ungewöhnlich lang und wurde gekürzt. Die vollständige Nachricht liegt im Postfach.";
const FLATTENED_NOTE = "Die Formatierung dieser E-Mail wurde entfernt: Ihr HTML ist ungewöhnlich tief verschachtelt.";

/**
 * Bereinigtes HTML einer E-Mail; reine Textnachrichten werden sicher in HTML umgewandelt.
 * Der Rohinhalt wird vor der Bereinigung auf `MAX_RAW_BODY_CHARS` begrenzt (mit sichtbarem Hinweis); ein
 * abgeschnittenes Tag am Ende verwirft die Bereinigung.
 */
export function renderMailBody(body: MailBody, resolveCid?: (contentId: string) => string | null): string {
  if (body.html !== null) {
    let raw = body.html.length > 10_000 ? body.html.replace(EMBEDDED_DATA, "data:,") : body.html;
    const truncated = raw.length > MAX_RAW_BODY_CHARS;
    if (truncated) raw = raw.slice(0, MAX_RAW_BODY_CHARS);
    const flattened = exceedsNestingDepth(raw);
    return `${sanitizeEmailHtml(raw, { resolveCid })}${flattened ? noteHtml(FLATTENED_NOTE) : ""}${truncated ? noteHtml(RAW_LIMIT_NOTE) : ""}`;
  }
  const text = (body.text ?? "").replace(/\r\n?/g, "\n").trim();
  const truncated = text.length > MAX_RAW_BODY_CHARS;
  return `${sanitizeRichText(textToHtml(truncated ? text.slice(0, MAX_RAW_BODY_CHARS) : text))}${truncated ? noteHtml(RAW_LIMIT_NOTE) : ""}`;
}

export function noteHtml(text: string): string {
  return `<p><em>${escapeHtml(text)}</em></p>`;
}

/** Kürzt bereinigtes HTML auf `maxChars` Zeichen und hängt einen sichtbaren Hinweis an. */
export function limitHtml(html: string, maxChars: number, note: string): string {
  if (html.length <= maxChars) return html;
  const cut = html.slice(0, maxChars);
  // Nicht mitten in einem Tag enden; offene Elemente schließt die Bereinigung.
  const safe = cut.slice(0, cut.lastIndexOf(">") + 1);
  return `${sanitizeRichText(safe)}${noteHtml(note)}`;
}

export function isBlankHtml(html: string): boolean {
  return htmlToText(html).length === 0;
}

export function formatMegabytes(bytes: number): string {
  const mb = bytes / 1024 / 1024;
  return `${mb >= 10 ? Math.round(mb) : mb.toFixed(1).replace(".", ",")} MB`;
}
