import type { Prisma } from "@/generated/prisma/client";
import { withBrandHeader } from "./signature-style";
import type { Ctx } from "@/lib/context";
import { sanitizeRichText } from "@/lib/html";
import type { Lang } from "@/lib/language";
import { audit } from "@/modules/audit/audit";
import { emit } from "@/modules/events/outbox";
import { portalLinkHtml } from "@/modules/portal/mail-link";
import { addRuleComment } from "@/modules/tickets/service";
import { normalizeAddress } from "./addresses";
import { composeMailHtml, insertOutboundMessage, outboundSubject, renderSignature, signatureAgent, signatureFor } from "./compose";
import { ensureMailbox, mailConfig } from "./mailbox";

/**
 * Automatische Erinnerung an den Kunden durch eine Regel (docs/AUTOMATIONEN.md, „E-Mail an den Kunden“).
 *
 * Bewusst eng gefasst – die Regel-Engine prüft vorher Freigabe, Zeitraum und „Kunde hat inzwischen geantwortet“;
 * hier wird zusätzlich durchgesetzt:
 *  - nur an den Ansprechpartner des Tickets (aktiv, mit Adresse) – nie an CC-Empfänger oder andere Adressen;
 *  - nur mit eingerichteter und nicht pausierter E-Mail-Anbindung;
 *  - derselbe Versandweg wie Antworten der Mitarbeiter (Vormerken in der Transaktion, Versand im Worker, Signatur);
 *  - im Verlauf als öffentliche Nachricht des Systems „Automatisch gesendet (Regel „…“)“ – keine Antwort eines
 *    Mitarbeiters: Erste Reaktion, letzte Antwort, Status und Bearbeiter bleiben unverändert;
 *  - die E-Mail trägt `X-Auto-Response-Suppress: All` (wie die Eingangsbestätigung).
 */

type Tx = Prisma.TransactionClient;

export type RuleMailSkip = { queued: false; reason: string };
export type RuleMailResult = { queued: true; mailMessageId: string; to: string } | RuleMailSkip;

/** Empfänger einer Erinnerung: ausschließlich die Adresse des aktiven Ansprechpartners des Tickets. */
export function ruleMailRecipient(contact: { email: string | null; isActive: boolean } | null, mailboxAddress: string | null): string | RuleMailSkip {
  if (!contact) return { queued: false, reason: "Am Ticket ist kein Ansprechpartner hinterlegt" };
  if (!contact.isActive) return { queued: false, reason: "Der Ansprechpartner ist deaktiviert" };
  const address = normalizeAddress(contact.email);
  if (!address) return { queued: false, reason: "Der Ansprechpartner hat keine E-Mail-Adresse" };
  if (mailboxAddress && address === mailboxAddress) return { queued: false, reason: "Die Adresse ist das Support-Postfach selbst" };
  return address;
}

export async function queueRuleMail(
  tx: Tx,
  ctx: Ctx,
  input: {
    rule: { id: string; name: string };
    ticket: { id: string; number: number; subject: string; organizationId: string; contactId: string | null };
    contact: { email: string | null; isActive: boolean } | null;
    /** Text der Vorlage mit eingesetzten Platzhaltern. */
    bodyHtml: string;
    /** Sprache der verwendeten Fassung der Vorlage – Betreff-Präfix, Signatur und Portal-Hinweis folgen ihr. */
    language?: Lang;
    /** Für die Signatur: der Bearbeiter des Tickets, sonst der Anzeigename des Postfachs. */
    agent: { name: string; email: string } | null;
    now: Date;
  },
): Promise<RuleMailResult> {
  const config = mailConfig();
  if (!config) return { queued: false, reason: "Die E-Mail-Anbindung ist nicht eingerichtet" };
  const mailbox = await ensureMailbox(tx, input.now);
  if (!mailbox.isActive) return { queued: false, reason: "Die E-Mail-Anbindung ist pausiert" };
  const to = ruleMailRecipient(input.contact, mailbox.address);
  if (typeof to !== "string") return to;

  const comment = await addRuleComment(tx, ctx, input.ticket, { visibility: "PUBLIC", bodyHtml: sanitizeRichText(input.bodyHtml), rule: input.rule, now: input.now, auditMetadata: { mailTo: [to] } });
  const agent = input.agent ?? { name: mailbox.displayName ?? "Ihr Support-Team", email: mailbox.address };
  const language = input.language ?? "DE";
  const portalLink = await portalLinkHtml(tx, input.ticket, [to], language);
  const message = await insertOutboundMessage(tx, {
    mailbox,
    ticket: input.ticket,
    commentId: comment.id,
    recipients: { to: [to], cc: [] },
    subject: await outboundSubject(tx, input.ticket, language),
    bodyHtml: withBrandHeader(composeMailHtml(comment.bodyHtml, renderSignature(signatureFor(mailbox, language), await signatureAgent(tx, agent)), portalLink)),
    hasAttachments: false,
    now: input.now,
  });
  await audit(tx, ctx, { action: "mail.rule_reminder", entityType: "mail_message", entityId: message.id, organizationId: input.ticket.organizationId, ticketId: input.ticket.id, metadata: { to, ruleId: input.rule.id, ruleName: input.rule.name } });
  await emit(tx, { type: "mail.queued", ticketId: input.ticket.id, organizationId: input.ticket.organizationId, mailMessageId: message.id, ...(ctx.rule ? { causedByRuleId: ctx.rule.id } : {}) });
  return { queued: true, mailMessageId: message.id, to };
}
