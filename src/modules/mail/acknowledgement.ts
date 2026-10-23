import type { Prisma } from "@/generated/prisma/client";
import type { Ctx } from "@/lib/context";
import { env } from "@/lib/env";
import { ValidationError } from "@/lib/errors";
import { escapeHtml, isEmptyHtml, replaceInlineImages, sanitizeRichText } from "@/lib/html";
import { audit } from "@/modules/audit/audit";
import { emit } from "@/modules/events/outbox";
import { addAcknowledgementComment, addSystemNote } from "@/modules/tickets/service";
import { applySlaSection, slaPromise, type SlaPromise } from "@/modules/tickets/sla-promise";
import { parseStoredRecipients } from "./addresses";
import { insertOutboundMessage, outboundSubject } from "./compose";
import { buildOutboundSubject } from "./subject";

/**
 * Automatische Eingangsbestätigung: Entsteht aus einer E-Mail ein neues Ticket, erhält der Absender eine kurze
 * Bestätigung mit der Ticketnummer im Betreff – seine Antworten darauf landen damit im richtigen Ticket.
 *
 * Bewusst eng gefasst, damit keine E-Mail-Schleifen und keine Antworten auf Spam entstehen:
 *  - nur für Tickets, die der E-Mail-Eingang selbst angelegt hat (Absender einem Kunden zugeordnet) – nicht für
 *    Antworten auf bestehende Tickets, nicht für „Nicht zugeordnet“ und nicht für automatische Nachrichten
 *    (Abwesenheitsnotizen, Verteiler, Zustellberichte werden schon vorher aussortiert);
 *  - höchstens eine Bestätigung je Empfängeradresse und `ACKNOWLEDGEMENT_INTERVAL_MINUTES`;
 *  - die E-Mail trägt `X-Auto-Response-Suppress: All` (Abwesenheitsnotizen des Empfängers unterbleiben).
 * Die Bestätigung erscheint im Ticket als öffentliche Nachricht des Systems; sie zählt nicht als Antwort.
 */

type Tx = Prisma.TransactionClient;

export const ACKNOWLEDGEMENT_INTERVAL_MINUTES = 60;

/**
 * Platzhalter des Bestätigungstextes; die Werte werden HTML-maskiert eingesetzt. `{{sla.firstResponse}}` und
 * `{{sla.businessHours}}` nennen die Reaktionsfrist der SLA-Richtlinie des Tickets (Antwortzeit-Versprechen); der
 * Abschnitt `{{#sla}} … {{/sla}}` entfällt bei Tickets ohne SLA.
 */
export const ACKNOWLEDGEMENT_PLACEHOLDERS = ["{{ticket.number}}", "{{ticket.subject}}", "{{contact.name}}", "{{sla.firstResponse}}", "{{sla.businessHours}}"] as const;

export const DEFAULT_ACKNOWLEDGEMENT_HTML =
  "<p>Guten Tag,</p>" +
  "<p>vielen Dank für Ihre Nachricht. Wir haben Ihr Anliegen unter der Ticketnummer <strong>{{ticket.number}}</strong> aufgenommen und melden uns so bald wie möglich bei Ihnen.</p>" +
  "<p>{{#sla}}Wir antworten in der Regel innerhalb von {{sla.firstResponse}} (Geschäftszeiten: {{sla.businessHours}}).{{/sla}}</p>" +
  "<p>Wenn Sie etwas ergänzen möchten, antworten Sie einfach auf diese E-Mail. Ihre Nachricht wird dem Ticket automatisch zugeordnet.</p>" +
  "<p>Mit freundlichen Grüßen<br />Ihr xperteer Support</p>";

const PLACEHOLDER = /\{\{\s*([a-zA-Z0-9_.]+)\s*\}\}/g;
const KNOWN = new Set(["ticket.number", "ticket.subject", "contact.name", "sla.firstResponse", "sla.businessHours"]);

/** Platzhalter im Text, die es nicht gibt (z. B. ein Tippfehler) – sie stünden sonst wörtlich in der E-Mail. */
export function unknownAcknowledgementPlaceholders(html: string): string[] {
  const unknown = new Set<string>();
  for (const match of html.matchAll(PLACEHOLDER)) if (!KNOWN.has(match[1]!)) unknown.add(`{{${match[1]}}}`);
  return [...unknown];
}

/** Bereinigt einen eingegebenen Bestätigungstext; `null`, wenn er leer ist. */
export function cleanAcknowledgementHtml(html: string | null): string | null {
  if (html === null) return null;
  const clean = sanitizeRichText(html);
  if (isEmptyHtml(clean)) return null;
  const unknown = unknownAcknowledgementPlaceholders(clean);
  if (unknown.length) {
    throw new ValidationError(`Unbekannter Platzhalter ${unknown.join(", ")}. Möglich sind ${ACKNOWLEDGEMENT_PLACEHOLDERS.join(", ")}.`);
  }
  return clean;
}

/** Beispielwerte für die Vorschau in der Verwaltung (Platzhalter ohne Klammern → Wert) und der Betreff dazu. */
export function acknowledgementExample(): { values: Record<string, string>; subject: string } {
  const subject = "Lieferschein wird nicht gedruckt";
  return {
    values: { "ticket.number": ticketReference(1042), "ticket.subject": subject, "contact.name": "Anna Albrecht", "sla.firstResponse": "4 Stunden", "sla.businessHours": "Mo–Fr 8:00–17:00 Uhr" },
    subject: buildOutboundSubject({ ticketSubject: subject, ticketNumber: 1042, threadSubject: subject, tag: env().MAIL_TICKET_TAG }),
  };
}

/** Ticketkennung, wie sie im Betreff steht (z. B. „SD-1042“). */
export function ticketReference(ticketNumber: number): string {
  return `${env().MAIL_TICKET_TAG}-${ticketNumber}`;
}

/** Setzt die Platzhalter ein. Werte werden maskiert, das Ergebnis zusätzlich bereinigt – ein Betreff kann kein Markup einschleusen. */
export function renderAcknowledgement(html: string, values: { ticketReference: string; ticketSubject: string; contactName: string | null; sla?: SlaPromise | null }): string {
  const map: Record<string, string> = {
    "ticket.number": escapeHtml(values.ticketReference),
    "ticket.subject": escapeHtml(values.ticketSubject),
    "contact.name": escapeHtml(values.contactName ?? ""),
    "sla.firstResponse": escapeHtml(values.sla?.firstResponse ?? ""),
    "sla.businessHours": escapeHtml(values.sla?.businessHours ?? ""),
  };
  const rendered = applySlaSection(html, Boolean(values.sla)).replace(PLACEHOLDER, (match, key: string) => map[key] ?? match);
  return sanitizeRichText(replaceInlineImages(rendered));
}

export type AcknowledgementResult = { queued: true; mailMessageId: string } | { queued: false; reason: "disabled" | "recent" };

/**
 * Merkt die Eingangsbestätigung für ein eben aus einer E-Mail angelegtes Ticket vor – in der Transaktion, die das
 * Ticket anlegt. Wird die Transaktion zurückgerollt (oder die E-Mail später erneut verarbeitet), entsteht keine
 * zweite Bestätigung. Den Versand übernimmt der Worker (Ereignis `mail.queued`).
 */
export async function queueAcknowledgement(
  tx: Tx,
  ctx: Ctx,
  input: { mailboxId: string; ticket: { id: string; number: number; subject: string; organizationId: string }; contactId: string | null; to: string; now: Date },
): Promise<AcknowledgementResult> {
  // Aktuelle Einstellungen lesen: Ein eben ausgeschalteter Schalter gilt sofort.
  const mailbox = await tx.mailbox.findUnique({ where: { id: input.mailboxId }, select: { id: true, address: true, displayName: true, isActive: true, acknowledgementEnabled: true, acknowledgementHtml: true } });
  if (!mailbox || !mailbox.isActive || !mailbox.acknowledgementEnabled || !mailbox.acknowledgementHtml) return { queued: false, reason: "disabled" };
  const to = input.to.toLowerCase();
  if (to === mailbox.address) return { queued: false, reason: "disabled" };

  // Schutz vor Schleifen und Massen-Bestätigungen: höchstens eine je Adresse im Zeitfenster.
  const since = new Date(input.now.getTime() - ACKNOWLEDGEMENT_INTERVAL_MINUTES * 60_000);
  const recent = await tx.mailMessage.findMany({
    where: { mailboxId: mailbox.id, direction: "OUTBOUND", isAcknowledgement: true, createdAt: { gte: since } },
    select: { toRecipients: true },
    take: 1000,
  });
  // Eine Millisekunde nach der Kundennachricht, damit die Reihenfolge im Verlauf eindeutig ist.
  const at = new Date(input.now.getTime() + 1);
  if (recent.some((row) => parseStoredRecipients(row.toRecipients).some((r) => r.address === to))) {
    await addSystemNote(
      tx,
      input.ticket,
      `Keine Eingangsbestätigung gesendet: ${to} hat in den letzten ${ACKNOWLEDGEMENT_INTERVAL_MINUTES} Minuten bereits eine erhalten (Schutz vor E-Mail-Schleifen).`,
      input.now,
      { createdAt: at },
    );
    return { queued: false, reason: "recent" };
  }

  const contact = input.contactId ? await tx.contact.findUnique({ where: { id: input.contactId }, select: { firstName: true, lastName: true } }) : null;
  const contactName = contact ? [contact.firstName, contact.lastName].filter(Boolean).join(" ") : null;
  // Antwortzeit-Versprechen aus der SLA-Richtlinie des Tickets (Reaktionsfrist der Priorität, Geschäftszeiten).
  const slaTicket = await tx.ticket.findUnique({ where: { id: input.ticket.id }, select: { priority: true, slaPolicy: { include: { targets: true } } } });
  const sla = slaPromise(slaTicket?.slaPolicy, slaTicket?.priority ?? "NORMAL");
  const bodyHtml = renderAcknowledgement(mailbox.acknowledgementHtml, { ticketReference: ticketReference(input.ticket.number), ticketSubject: input.ticket.subject, contactName, sla });
  const comment = await addAcknowledgementComment(tx, input.ticket, bodyHtml, at);
  const message = await insertOutboundMessage(tx, {
    mailbox,
    ticket: input.ticket,
    commentId: comment.id,
    recipients: { to: [to], cc: [] },
    subject: await outboundSubject(tx, input.ticket),
    bodyHtml: comment.bodyHtml,
    hasAttachments: false,
    now: at,
    isAcknowledgement: true,
  });
  await audit(tx, ctx, { action: "mail.acknowledge", entityType: "mail_message", entityId: message.id, organizationId: input.ticket.organizationId, ticketId: input.ticket.id, metadata: { to } });
  await emit(tx, { type: "mail.queued", ticketId: input.ticket.id, organizationId: input.ticket.organizationId, mailMessageId: message.id });
  return { queued: true, mailMessageId: message.id };
}
