import { Parser } from "htmlparser2";
import type { Db } from "@/lib/db";
import { sanitizeRichText } from "@/lib/html";
import { wellFormed } from "@/lib/text";
import { normalizeAddress, parseAddress, type MailAddress } from "./addresses";
import { cleanSubject, renderMailBody, type ParsedMail } from "./content";
import { verifySenderAuthentication } from "./headers";
import { hasForwardPrefix } from "./subject";

/**
 * Von Mitarbeitern weitergeleitete E-Mails: Ein Mitarbeiter leitet die E-Mail eines Kunden (die bei ihm persönlich
 * angekommen ist) an das Support-Postfach weiter. Erkannt wird der Kopfblock der weitergeleiteten Nachricht im Text
 * („Von: … Gesendet: … Betreff: …“) – so, wie Outlook (Desktop, Web, neues Outlook), Gmail, Apple Mail und Thunderbird
 * ihn auf Deutsch und Englisch schreiben. Maßgeblich ist der erste (äußerste) Kopfblock; was darüber steht, ist der
 * eigene Text des Mitarbeiters, was darunter steht, die ursprüngliche Nachricht.
 *
 * Alles hier Gelesene stammt aus dem Text der E-Mail und ist nicht vertrauenswürdig: Adressen werden geprüft, Texte
 * gekürzt und bereinigt. Ob die Zuordnung zum ursprünglichen Absender überhaupt erfolgen darf, entscheidet allein die
 * Absenderprüfung (`verifySenderAuthentication`) – ein gefälschter Mitarbeiter-Absender darf nie dazu führen, dass
 * Fremde Tickets im Namen beliebiger Kunden anlegen (siehe docs/MAIL.md, Abschnitt 6.11).
 *
 * Als Anhang weitergeleitete E-Mails (Outlook-Element, `message/rfc822`) werden nicht ausgewertet; sie bleiben – wie
 * bisher – mit einem Hinweis im Postfach.
 */

/** Kopfangaben der weitergeleiteten Nachricht. */
export type ForwardedHeader = {
  /** Ursprünglicher Absender; `null`, wenn die Zeile „Von:“ keine gültige Adresse enthält (z. B. nur ein Name). */
  from: MailAddress | null;
  /** Inhalt der Zeile „Von:“ (gekürzt) – zur Anzeige, wenn keine Adresse erkannt wurde. */
  fromText: string;
  /** Ursprünglicher Sendezeitpunkt so, wie er im Kopfblock steht (z. B. „Montag, 20. Oktober 2026 10:15“). */
  sentAt: string | null;
  /** Ursprünglicher Betreff. */
  subject: string | null;
};

export type ForwardedParts = ForwardedHeader & {
  /** Eigener Text des Mitarbeiters über dem Kopfblock (bereinigtes HTML, ggf. leer). */
  coverHtml: string;
  /** Die ursprüngliche Nachricht unter dem Kopfblock (bereinigtes HTML). */
  originalHtml: string;
  /** Der Kopfblock trägt eine eindeutige Weiterleitungszeile („Forwarded message“, „Anfang der weitergeleiteten Nachricht“). */
  explicit: boolean;
};

/** Was beim Eingang über eine Weiterleitung eines Mitarbeiters festgestellt wurde (gespeichert an `MailMessage.forwardOrigin`). */
export type ForwardOrigin = ForwardedHeader & {
  staff: { id: string; name: string; email: string };
  /** Absender (der Mitarbeiter) durch Exchange bestätigt – nur dann wird dem ursprünglichen Absender zugeordnet. */
  verified: boolean;
  /** Ergebnis der Absenderprüfung in Worten. */
  verification: string;
};

/** Elemente, die eine Zeile beenden. */
const BLOCK_TAGS = new Set(["p", "div", "br", "li", "ul", "ol", "tr", "table", "thead", "tbody", "blockquote", "h1", "h2", "h3", "h4", "pre", "hr"]);
const VOID_TAGS = new Set(["br", "hr"]);
/** Obergrenze der untersuchten Zeilen – der Kopfblock einer Weiterleitung steht weit vorn. */
const MAX_LINES = 5000;
/** So viele Zeilen nach einer Trennzeile darf der Kopfblock beginnen; so viele Kopfzeilen hat er höchstens. */
const MAX_HEADER_LINES = 12;

type Line = { text: string; start: number; end: number };

function normalizeLine(text: string): string {
  return text
    .replace(/[\s ​-‍﻿]+/g, " ")
    .trim();
}

/**
 * Zerlegt bereinigtes HTML in Textzeilen (Absätze, Blöcke, Zeilenumbrüche) mit ihrer Lage im HTML: `start` ist die
 * Stelle nach dem vorangehenden Zeilenende, `end` der Beginn des Elements, das die Zeile beendet. Leere Zeilen entfallen.
 */
function extractLines(html: string): Line[] {
  const lines: Line[] = [];
  let text = "";
  let start = 0;
  const parser = new Parser(
    {
      onopentag(name) {
        if (!BLOCK_TAGS.has(name)) return;
        flush(parser.startIndex, parser.endIndex + 1);
      },
      onclosetag(name, isImplied) {
        if (name === "td" || name === "th") text += " ";
        if (!BLOCK_TAGS.has(name) || VOID_TAGS.has(name) || isImplied) return;
        flush(parser.startIndex, parser.endIndex + 1);
      },
      ontext(data) {
        text += data;
      },
    },
    { decodeEntities: true },
  );
  function flush(end: number, nextStart: number) {
    const normalized = normalizeLine(text);
    if (normalized && lines.length < MAX_LINES) lines.push({ text: normalized.slice(0, 2000), start, end });
    text = "";
    start = nextStart;
  }
  parser.write(html);
  parser.end();
  flush(html.length, html.length);
  return lines;
}

/** Trennzeilen, die eindeutig eine Weiterleitung einleiten (Gmail, Apple Mail, Thunderbird). */
const FORWARD_SEPARATOR = [
  /^-{2,}\s*(?:forwarded message|weitergeleitete nachricht)\s*-{2,}$/i,
  /^(?:begin forwarded message|anfang der weitergeleiteten nachricht)\s*:?$/i,
];
/** Trennzeilen, die auch vor zitierten Antworten stehen (Outlook). */
const GENERIC_SEPARATOR = [/^-{2,}\s*(?:original message|ursprüngliche nachricht|original-nachricht|originalnachricht)\s*-{2,}$/i, /^_{8,}$/];

type HeaderKey = "from" | "date" | "subject" | "other";
const HEADER_LINE = /^\*?\s*(von|from|gesendet|sent|datum|date|an|to|cc|bcc|kopie|betreff|subject|antwort an|reply-to|wichtigkeit|importance|anlagen|attachments)\s*\*?\s*:\s*\*?\s*(.*)$/i;

function headerKey(label: string): HeaderKey {
  const l = label.toLowerCase();
  if (l === "von" || l === "from") return "from";
  if (l === "gesendet" || l === "sent" || l === "datum" || l === "date") return "date";
  if (l === "betreff" || l === "subject") return "subject";
  return "other";
}

function separatorKind(text: string): "forward" | "generic" | null {
  if (text.length > 80) return null;
  if (FORWARD_SEPARATOR.some((p) => p.test(text))) return "forward";
  if (GENERIC_SEPARATOR.some((p) => p.test(text))) return "generic";
  return null;
}

function cleanValue(value: string, max: number): string {
  return wellFormed(value.replace(/[\u0000-\u001f\u007f‎‏‪-‮⁦-⁩]/g, " ").replace(/\*+$/, "").replace(/\s+/g, " ").trim().slice(0, max)).trim();
}

/** Entfernt leere Elemente und Zeilenumbrüche am Rand, die beim Teilen übrig bleiben (bereinigtes HTML). */
function tidy(html: string): string {
  let out = html;
  for (let i = 0; i < 20; i++) {
    const next = out.replace(/<(p|div|span|b|strong|em|i|u|s|blockquote|li|ul|ol|h[1-4])>(?:\s|<br \/>|&nbsp;)*<\/\1>/g, "");
    if (next === out) break;
    out = next;
  }
  return out.replace(/^(?:\s|<br \/>|&nbsp;)+/, "").replace(/(?:\s|<br \/>|&nbsp;)+$/, "");
}

/** Liest „Max Muster <max@kunde.de>“, „Max Muster [mailto:max@kunde.de]“, „"Muster, Max" <…>“ oder eine bloße Adresse. */
export function parseForwardedFrom(raw: string): MailAddress | null {
  const value = cleanValue(raw, 2000);
  const match = /(?:mailto:)?([^\s<>()[\]"',;:]+@[^\s<>()[\]"',;:]+)/i.exec(value);
  if (!match) return null;
  const address = normalizeAddress(match[1]!.replace(/\.+$/, ""));
  if (!address) return null;
  const name = `${value.slice(0, match.index)} ${value.slice(match.index + match[0].length)}`
    .replace(/mailto:/gi, " ")
    .replace(/[<>[\]()]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  return parseAddress(name ? `${name} <${address}>` : address);
}

/**
 * Sucht in bereinigtem HTML den ersten Kopfblock einer weitergeleiteten (oder zitierten) Nachricht und teilt das HTML
 * dort. Ein Kopfblock beginnt mit einer Trennzeile oder mit „Von:“/„From:“ und enthält mindestens „Von:“ sowie
 * „Gesendet:“/„Datum:“ oder „Betreff:“. `null`, wenn es keinen solchen Block gibt.
 */
export function parseForwardedHtml(html: string): ForwardedParts | null {
  const lines = extractLines(html);
  for (let i = 0; i < lines.length; i++) {
    const separator = separatorKind(lines[i]!.text);
    const first = separator ? i + 1 : i;
    if (!separator && headerKey(HEADER_LINE.exec(lines[i]!.text)?.[1] ?? "") !== "from") continue;

    const fields: Partial<Record<HeaderKey, string>> = {};
    let last = -1;
    for (let k = first; k < lines.length && k < first + MAX_HEADER_LINES; k++) {
      const match = HEADER_LINE.exec(lines[k]!.text);
      if (!match) break;
      const key = headerKey(match[1]!);
      if (fields[key] === undefined) fields[key] = match[2] ?? "";
      last = k;
    }
    if (last === -1 || fields.from === undefined || (fields.date === undefined && fields.subject === undefined)) continue;

    const subject = fields.subject !== undefined ? cleanSubject(fields.subject) : "";
    return {
      from: parseForwardedFrom(fields.from),
      fromText: cleanValue(fields.from, 200),
      sentAt: fields.date !== undefined ? cleanValue(fields.date, 120) || null : null,
      subject: subject || null,
      coverHtml: tidy(sanitizeRichText(html.slice(0, lines[i]!.start))),
      originalHtml: tidy(sanitizeRichText(html.slice(lines[last]!.end))),
      explicit: separator === "forward",
    };
  }
  return null;
}

/**
 * Ist die E-Mail eine Weiterleitung? Dafür braucht es einen Kopfblock und entweder ein Weiterleitungspräfix im
 * Betreff („WG:“, „Fwd:“ …) oder eine eindeutige Weiterleitungszeile – ein bloß zitierter Verlauf unter einer Antwort
 * („AW: …“ mit „-----Ursprüngliche Nachricht-----“) ist keine Weiterleitung.
 */
export function findForwardedMessage(html: string, subject: string): ForwardedParts | null {
  const parts = parseForwardedHtml(html);
  if (!parts) return null;
  return parts.explicit || hasForwardPrefix(subject) ? parts : null;
}

/**
 * Stammt die E-Mail von einem aktiven Mitarbeiter des ServiceDesk (Adresse eines Benutzers, ohne Rücksicht auf
 * Groß-/Kleinschreibung) und ist sie eine Weiterleitung? Dann die erkannten Angaben samt Ergebnis der Absenderprüfung;
 * sonst `null`. Nur genau die Adressen der Benutzer zählen – keine weiteren Adressen oder Domains.
 */
export async function detectStaffForward(db: Db, mail: ParsedMail): Promise<ForwardOrigin | null> {
  if (!mail.from) return null;
  const staff = await db.user.findFirst({ where: { email: { equals: mail.from.address, mode: "insensitive" }, isActive: true }, select: { id: true, name: true, email: true } });
  if (!staff) return null;
  const parts = findForwardedMessage(renderMailBody(mail.body), mail.subject);
  if (!parts) return null;
  const auth = verifySenderAuthentication(mail.headers, mail.from.address);
  return { staff, from: parts.from, fromText: parts.fromText, sentAt: parts.sentAt, subject: parts.subject, verified: auth.verified, verification: auth.detail };
}

/** Liest eine gespeicherte `ForwardOrigin` defensiv zurück (JSON-Spalte). */
export function parseStoredForwardOrigin(value: unknown): ForwardOrigin | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const v = value as Record<string, unknown>;
  const staff = v.staff as Record<string, unknown> | null | undefined;
  if (!staff || typeof staff.id !== "string" || typeof staff.name !== "string" || typeof staff.email !== "string") return null;
  const fromRaw = v.from as { address?: unknown; name?: unknown } | null | undefined;
  const address = typeof fromRaw?.address === "string" ? normalizeAddress(fromRaw.address) : null;
  const str = (x: unknown) => (typeof x === "string" && x ? x : null);
  return {
    staff: { id: staff.id, name: staff.name, email: staff.email },
    from: address ? { address, name: str(fromRaw?.name) } : null,
    fromText: str(v.fromText) ?? "",
    sentAt: str(v.sentAt),
    subject: str(v.subject),
    verified: v.verified === true,
    verification: str(v.verification) ?? "",
  };
}
