import { wellFormed } from "@/lib/text";
import { domainOf, localPartOf } from "./addresses";

/**
 * Auswertung der Kopfzeilen eingehender E-Mails. Kopfzeilen stammen vom Absender und sind nicht
 * vertrauenswürdig: Sie dienen ausschließlich dazu, automatische Nachrichten auszusortieren und
 * Antworten ihrem Ticket zuzuordnen – nie für Berechtigungen.
 */

/** Kopfzeilen nach Namen in Kleinbuchstaben; mehrfach vorkommende Kopfzeilen bleiben erhalten. */
export type HeaderMap = Map<string, string[]>;

export function buildHeaderMap(headers: Iterable<{ name: string; value: string }> | null | undefined): HeaderMap {
  const map: HeaderMap = new Map();
  for (const h of headers ?? []) {
    if (typeof h?.name !== "string" || typeof h?.value !== "string") continue;
    const name = h.name.trim().toLowerCase();
    if (!name) continue;
    const list = map.get(name) ?? [];
    // Gefaltete Zeilen zusammenführen; übrige Steuerzeichen (auch U+0000, das PostgreSQL ablehnt) werden zu Leerzeichen.
    list.push(
      wellFormed(h.value)
        .replace(/\r?\n[ \t]+/g, " ")
        .replace(/[\u0000-\u001f\u007f]/g, " ")
        .trim(),
    );
    map.set(name, list);
  }
  return map;
}

export function headerValue(map: HeaderMap, name: string): string | null {
  return map.get(name.toLowerCase())?.[0] ?? null;
}

/** Message-ID in einheitlicher Form `<…>`; `null`, wenn der Wert keine brauchbare Kennung enthält. */
export function normalizeMessageId(raw: string | null | undefined): string | null {
  if (typeof raw !== "string") return null;
  const match = /<([^<>\s]+)>/.exec(raw);
  const inner = (match ? match[1]! : raw.trim()).trim();
  if (!inner || /[\s\u0000-\u001f\u007f]/.test(inner) || inner.length > 900) return null;
  return `<${inner}>`;
}

/** Alle Message-IDs aus einer Kopfzeile wie `References` (Reihenfolge bleibt erhalten, ohne Duplikate). */
export function parseMessageIds(raw: string | null | undefined, cap = 50): string[] {
  if (typeof raw !== "string") return [];
  const ids: string[] = [];
  for (const match of raw.matchAll(/<([^<>\s]+)>/g)) {
    const id = `<${match[1]!}>`;
    if (id.length <= 902 && !/[\u0000-\u001f\u007f]/.test(id) && !ids.includes(id)) ids.push(id);
    if (ids.length >= cap) break;
  }
  return ids;
}

export type AutomaticMailVerdict = {
  /** Automatisch erzeugte Nachricht – wird nicht zu einem Ticket. */
  automatic: boolean;
  /** Unzustellbarkeitsbericht (NDR/Bounce) – kann eine ausgehende E-Mail als nicht zugestellt markieren. */
  deliveryFailure: boolean;
  /** Deutsche Begründung für die Anzeige, z. B. „Automatische Antwort (Auto-Submitted: auto-replied)“. */
  reason: string | null;
};

const AUTOMATIC_SENDERS = /^(mailer-daemon|postmaster|no[-_.]?reply|do[-_.]?not[-_.]?reply)(?:[-+._].*)?$/;
const DAEMON_SENDERS = /^(mailer-daemon|postmaster)(?:[-+._].*)?$/;
/** Berichte über Verzögerung, Weiterleitung, Zustellung oder Lesen sind keine Fehlschläge. */
const NOT_A_FAILURE_SUBJECT = /^\s*(delivery delayed|delayed mail|zustellung verzögert|verzögerte zustellung|warning: message .* delayed|delivered|zugestellt|übermittelt|relayed|weitergeleitet|read|gelesen)\b/i;
const FAILURE_SUBJECT = /undeliverable|undelivered|unzustellbar|nicht zustellbar|nicht zugestellt|delivery (status notification )?\(?failure|delivery has failed|delivery failed|mail delivery (failed|subsystem)|returned mail|failure notice|could not be delivered|konnte nicht zugestellt/i;

/**
 * Erkennt automatische Nachrichten anhand der Kopfzeilen und des Absenders (RFC 3834 und gängige Praxis):
 * Auto-Submitted (außer „no“), X-Auto-Response-Suppress, Precedence bulk/junk/list, X-Autoreply/X-Autorespond,
 * List-Id/List-Unsubscribe, leerer Return-Path, typische Systemabsender und Berichte (multipart/report).
 */
export function classifyAutomaticMail(input: { headers: HeaderMap; fromAddress: string; subject: string }): AutomaticMailVerdict {
  const h = (name: string) => headerValue(input.headers, name);
  const local = localPartOf(input.fromAddress);
  const contentType = (h("content-type") ?? "").toLowerCase();
  const isReport = contentType.startsWith("multipart/report");
  const isDeliveryReport = isReport && /report-type\s*=\s*"?delivery-status/.test(contentType);
  const returnPath = h("return-path");
  const emptyReturnPath = returnPath !== null && returnPath.replace(/\s/g, "") === "<>";
  const daemon = DAEMON_SENDERS.test(local);
  const exchangeNdr = input.headers.has("x-ms-exchange-message-is-ndr");
  const failedRecipients = input.headers.has("x-failed-recipients");

  let reason: string | null = null;
  const autoSubmitted = h("auto-submitted")?.split(";")[0]?.trim().toLowerCase();
  const suppress = h("x-auto-response-suppress")?.trim().toLowerCase();
  const precedence = h("precedence")?.trim().toLowerCase();

  if (isReport || exchangeNdr || failedRecipients) reason = "Automatischer Zustellbericht";
  else if (autoSubmitted && autoSubmitted !== "no") reason = `Automatisch erzeugte Nachricht (Auto-Submitted: ${autoSubmitted.slice(0, 40)})`;
  else if (input.headers.has("x-autoreply") || input.headers.has("x-autorespond")) reason = "Automatische Antwort (X-Autoreply)";
  else if (suppress && suppress !== "none") reason = "Automatisch erzeugte Nachricht (X-Auto-Response-Suppress)";
  else if (precedence && ["bulk", "junk", "list"].includes(precedence)) reason = `Massen- oder Listennachricht (Precedence: ${precedence})`;
  else if (input.headers.has("list-id") || input.headers.has("list-unsubscribe")) reason = "Nachricht einer Verteilerliste oder eines Newsletters";
  else if (emptyReturnPath) reason = "Automatische Systemnachricht (leerer Return-Path)";
  else if (AUTOMATIC_SENDERS.test(local)) reason = `Automatischer Absender (${local}@${domainOf(input.fromAddress)})`;

  if (!reason) return { automatic: false, deliveryFailure: false, reason: null };

  // Systemabsender und leerer Return-Path allein genügen nicht (auch Abwesenheitsnotizen sehen so aus):
  // dann muss der Betreff den Fehlschlag benennen.
  const bounceLike = isDeliveryReport || exchangeNdr || failedRecipients || ((daemon || emptyReturnPath) && FAILURE_SUBJECT.test(input.subject));
  const deliveryFailure = bounceLike && !NOT_A_FAILURE_SUBJECT.test(input.subject);
  return { automatic: true, deliveryFailure, reason: deliveryFailure ? "Unzustellbarkeitsbericht" : reason };
}

/** Kopfzeilen, die zur Klassifikation herangezogen und zur Nachricht gespeichert werden (für „Original anzeigen“ und Diagnose). */
const SUMMARY_HEADERS = ["message-id", "in-reply-to", "references", "auto-submitted", "x-auto-response-suppress", "precedence", "x-autoreply", "x-autorespond", "list-id", "list-unsubscribe", "return-path", "content-type", "x-failed-recipients", "x-ms-exchange-message-is-ndr", "x-servicedesk-message", "reply-to", "date"] as const;

export function summarizeHeaders(map: HeaderMap): Record<string, string> {
  const summary: Record<string, string> = {};
  for (const name of SUMMARY_HEADERS) {
    const value = headerValue(map, name);
    if (value !== null) summary[name] = wellFormed(value.slice(0, 1000));
  }
  return summary;
}

/** Stellt eine `HeaderMap` aus der gespeicherten Auswahl wieder her (für die erneute Klassifikation ohne Postfachzugriff). */
export function headerMapFromSummary(summary: unknown): HeaderMap {
  if (!summary || typeof summary !== "object" || Array.isArray(summary)) return new Map();
  return buildHeaderMap(Object.entries(summary as Record<string, unknown>).flatMap(([name, value]) => (typeof value === "string" ? [{ name, value }] : [])));
}
