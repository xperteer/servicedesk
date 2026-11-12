import type { Prisma } from "@/generated/prisma/client";
import type { Ctx, SessionUser } from "@/lib/context";
import { prisma, type Db } from "@/lib/db";
import { env } from "@/lib/env";
import { MailDisabledError, NotFoundError, ValidationError } from "@/lib/errors";
import { escapeHtml, replaceInlineImages, sanitizeRichText } from "@/lib/html";
import type { Lang } from "@/lib/language";
import { assertCan, orgScopeWhere } from "@/modules/auth/permissions";
import { domainOf, normalizeAddress, parseStoredRecipients, type MailAddress } from "./addresses";
import { composeMailHtml, insertOutboundMessage, MAX_CC_RECIPIENTS, MAX_TO_RECIPIENTS, normalizeRecipients, renderSignature, signatureAgent, signatureBlock, signatureFor, signaturePreview, type MailRecipients } from "./compose";
import { contactLanguage } from "./language";
import { ensureMailbox, findConfiguredMailbox, MAIL_PAUSED_MESSAGE, mailConfig } from "./mailbox";
import { buildForwardSubject } from "./subject";

/**
 * Weiterleitung eines Tickets an Dritte (z. B. Hersteller-Support): E-Mail zusammenstellen und in der Transaktion der
 * Weiterleitungsnachricht vormerken. Versendet wird über denselben Weg wie öffentliche Antworten (`outbound.ts`).
 *
 * Grundsätze:
 *  - Eine Weiterleitung ist keine Antwort an den Kunden: Sie geht nie an Ansprechpartner oder Domains des Kunden
 *    (Service und Datenbank-Trigger `MailMessage_guard`) und nie automatisch an irgendwen – nur an die Empfänger,
 *    die der Mitarbeiter bestätigt.
 *  - Zitiert werden nur öffentliche Nachrichten des Tickets, mitgesendet nur Anhänge dieses Tickets.
 *  - Die Ticketkennung bleibt im Betreff, damit Antworten des Empfängers zum Ticket finden – als interne Nachricht.
 */

type Tx = Prisma.TransactionClient;

/** Eine zitierte Nachricht des Tickets: Absender, Zeitpunkt und bereinigtes HTML. */
export type ForwardQuote = { from: { name: string | null; address: string | null }; sentAt: Date; bodyHtml: string };

const quoteDateFmt = new Intl.DateTimeFormat("de-DE", { day: "2-digit", month: "2-digit", year: "numeric", hour: "2-digit", minute: "2-digit", timeZone: "Europe/Berlin" });

/** Kopf eines Zitats wie in Outlook – deutsch oder englisch (Sprache des Kunden des Tickets). */
const QUOTE_HEADER: Record<Lang, { title: string; from: string; sent: string; subject: string; unknown: string }> = {
  DE: { title: "-------- Weitergeleitete Nachricht --------", from: "Von:", sent: "Gesendet:", subject: "Betreff:", unknown: "Unbekannt" },
  EN: { title: "-------- Forwarded message --------", from: "From:", sent: "Sent:", subject: "Subject:", unknown: "Unknown" },
};

function quoteSender(from: ForwardQuote["from"], language: Lang): string {
  if (from.name && from.address) return `${escapeHtml(from.name)} &lt;${escapeHtml(from.address)}&gt;`;
  return escapeHtml(from.name ?? from.address ?? QUOTE_HEADER[language].unknown);
}

/**
 * Inhalt der Weiterleitung: eigener Text, Signatur, darunter die zitierten Nachrichten mit Kopf („Von“, „Gesendet“,
 * „Betreff“ bzw. „From“, „Sent“, „Subject“) wie in Outlook. Eingebettete Bilder des Systems werden durch ihren
 * Alternativtext ersetzt.
 */
export function composeForwardHtml(input: { ownHtml: string; signature: string; subject: string; quotes: ForwardQuote[]; language?: Lang }): string {
  const parts: string[] = [];
  const h = QUOTE_HEADER[input.language ?? "DE"];
  const own = input.ownHtml.trim() ? composeMailHtml(input.ownHtml, input.signature) : input.signature ? sanitizeRichText(signatureBlock(input.signature)) : "";
  if (own) parts.push(own);
  for (const quote of input.quotes) {
    parts.push(
      `<p>${h.title}<br><strong>${h.from}</strong> ${quoteSender(quote.from, input.language ?? "DE")}<br><strong>${h.sent}</strong> ${escapeHtml(quoteDateFmt.format(quote.sentAt).replace(",", ""))}<br><strong>${h.subject}</strong> ${escapeHtml(input.subject)}</p>` +
        `<blockquote>${replaceInlineImages(quote.bodyHtml)}</blockquote>`,
    );
  }
  return sanitizeRichText(parts.join("<br>"));
}

/** Sprache einer Weiterleitung: die des Kunden des Tickets (Ansprechpartner, sonst Standard des Kunden). */
async function forwardLanguage(db: Db, ticketId: string, organizationId: string): Promise<Lang> {
  const ticket = await db.ticket.findUnique({ where: { id: ticketId }, select: { contactId: true } });
  return contactLanguage(db, ticket?.contactId, organizationId);
}

/**
 * Adressen des Kunden eines Tickets: Ansprechpartner (auch deaktivierte) und E-Mail-Domains. An sie geht nie eine
 * Weiterleitung – für den Kunden gibt es die öffentliche Antwort.
 */
export async function customerAddressMatchers(db: Db, organizationId: string): Promise<{ addresses: Set<string>; domains: Set<string> }> {
  const [contacts, organization] = await Promise.all([
    db.contact.findMany({ where: { organizationId, email: { not: null } }, select: { email: true } }),
    db.organization.findUnique({ where: { id: organizationId }, select: { domains: true } }),
  ]);
  return {
    addresses: new Set(contacts.map((c) => normalizeAddress(c.email)).filter((a): a is string => Boolean(a))),
    domains: new Set((organization?.domains ?? []).map((d) => d.toLowerCase())),
  };
}

async function assertNotCustomer(db: Db, organizationId: string, recipients: MailRecipients): Promise<void> {
  const customer = await customerAddressMatchers(db, organizationId);
  for (const address of [...recipients.to, ...recipients.cc]) {
    if (customer.addresses.has(address) || customer.domains.has(domainOf(address))) {
      throw new ValidationError(`„${address}“ gehört zum Kunden dieses Tickets. Weiterleitungen gehen nur an Dritte – für den Kunden verwenden Sie „Öffentliche Antwort“.`);
    }
  }
}

/**
 * Merkt die E-Mail einer Weiterleitung vor – in der Transaktion der Weiterleitungsnachricht. Gespeichert wird genau
 * das, was der Mitarbeiter bestätigt hat: Empfänger, Betreff, eigener Text mit Signatur, Zitate und Anhänge.
 */
export async function queueForwardMail(
  tx: Tx,
  input: {
    ticket: { id: string; number: number; subject: string; organizationId: string };
    comment: { id: string; visibility: "PUBLIC" | "INTERNAL"; forward: "FORWARD" | "FORWARD_REPLY" | null };
    author: SessionUser;
    recipients: { to: readonly string[]; cc: readonly string[] };
    ownHtml: string;
    quotes: ForwardQuote[];
    attachmentIds: string[];
    now: Date;
  },
): Promise<{ id: string; recipients: MailRecipients; subject: string }> {
  const config = mailConfig();
  if (!config) throw new MailDisabledError("Das Ticket kann nicht weitergeleitet werden: Die E-Mail-Anbindung ist nicht eingerichtet (MAIL_MAILBOX ist nicht gesetzt).");
  if (input.comment.forward !== "FORWARD" || input.comment.visibility !== "INTERNAL") throw new ValidationError("Interne Notizen können nicht per E-Mail versendet werden.");
  const recipients = normalizeRecipients(input.recipients, config.mailbox);
  await assertNotCustomer(tx, input.ticket.organizationId, recipients);

  // Nur Anhänge dieses Tickets, die bereits zu einer Nachricht gehören (keine offenen Uploads, nichts von anderen Tickets).
  const attachments = input.attachmentIds.length
    ? await tx.attachment.findMany({ where: { id: { in: input.attachmentIds }, ticketId: input.ticket.id, commentId: { not: null } }, select: { id: true, sizeBytes: true } })
    : [];
  if (attachments.length !== input.attachmentIds.length) throw new ValidationError("Mindestens ein gewählter Anhang gehört nicht zu diesem Ticket.");
  const totalBytes = attachments.reduce((sum, a) => sum + a.sizeBytes, 0);
  const maxMb = env().MAIL_MAX_ATTACHMENTS_MB;
  if (totalBytes > maxMb * 1024 * 1024) {
    throw new ValidationError(`Die gewählten Anhänge sind zusammen ${(totalBytes / 1024 / 1024).toFixed(1).replace(".", ",")} MB groß; per E-Mail lassen sich höchstens ${maxMb} MB senden. Wählen Sie weniger Anhänge.`);
  }

  const mailbox = await ensureMailbox(tx, input.now);
  if (!mailbox.isActive) throw new MailDisabledError(`Das Ticket kann nicht weitergeleitet werden: ${MAIL_PAUSED_MESSAGE}`);
  const language = await forwardLanguage(tx, input.ticket.id, input.ticket.organizationId);
  const subject = buildForwardSubject({ ticketSubject: input.ticket.subject, ticketNumber: input.ticket.number, tag: env().MAIL_TICKET_TAG, language });
  const bodyHtml = composeForwardHtml({ ownHtml: input.ownHtml, signature: renderSignature(signatureFor(mailbox, language), await signatureAgent(tx, input.author)), subject: input.ticket.subject, quotes: input.quotes, language });
  // Reihenfolge der Anhänge wie gewählt.
  const attachmentIds = input.attachmentIds.filter((id) => attachments.some((a) => a.id === id));
  const message = await insertOutboundMessage(tx, {
    mailbox,
    ticket: input.ticket,
    commentId: input.comment.id,
    recipients,
    subject,
    bodyHtml,
    hasAttachments: attachmentIds.length > 0,
    now: input.now,
    forward: { attachmentIds },
  });
  return { id: message.id, recipients, subject };
}

/** Namen der Weiterleitungsziele zu Adressen (für die Anzeige „Weitergeleitet an SAP Support“). */
export async function forwardTargetNames(db: Db, addresses: string[]): Promise<Map<string, string>> {
  const names = new Map<string, string>();
  const unique = [...new Set(addresses)];
  if (unique.length === 0) return names;
  const targets = await db.forwardTarget.findMany({ where: { address: { in: unique } }, orderBy: [{ isActive: "desc" }, { sortOrder: "asc" }, { name: "asc" }], select: { address: true, name: true } });
  for (const t of targets) if (!names.has(t.address)) names.set(t.address, t.name);
  return names;
}

/** Ist die Adresse Empfänger (An oder CC) einer Weiterleitung dieses Tickets? Grundlage für die Zuordnung von Antworten. */
export async function isForwardRecipient(db: Db, ticketId: string, address: string): Promise<boolean> {
  const forwards = await db.mailMessage.findMany({ where: { ticketId, direction: "OUTBOUND", isForward: true }, select: { toRecipients: true, ccRecipients: true }, take: 200 });
  return forwards.some((m) => [...parseStoredRecipients(m.toRecipients), ...parseStoredRecipients(m.ccRecipients)].some((r) => r.address === address));
}

function preview(text: string): string {
  const flat = text.replace(/\s+/g, " ").trim();
  return flat.length > 160 ? `${flat.slice(0, 159)}…` : flat;
}

/** Angaben für den Weiterleitungs-Editor eines Tickets (`GET /tickets/:id/forward`). */
export async function getTicketForwardInfo(ctx: Ctx, ref: string) {
  assertCan(ctx, "ticket.read");
  const ticket = await prisma.ticket.findFirst({
    where: { AND: [/^\d{1,9}$/.test(ref) ? { number: Number(ref) } : { id: ref }, orgScopeWhere(ctx)] },
    select: { id: true, number: true, subject: true, status: true, organizationId: true },
  });
  if (!ticket) throw new NotFoundError("Ticket");
  const config = mailConfig();
  const own = config?.mailbox ?? null;

  const [mailbox, targets, comments, attachments, previous, customer, signaturePreviewHtml] = await Promise.all([
    findConfiguredMailbox(),
    prisma.forwardTarget.findMany({ where: { isActive: true }, orderBy: [{ sortOrder: "asc" }, { name: "asc" }], select: { id: true, name: true, address: true, description: true } }),
    prisma.comment.findMany({
      where: { ticketId: ticket.id, visibility: "PUBLIC", authorType: { in: ["CONTACT", "AGENT"] } },
      orderBy: [{ createdAt: "asc" }, { id: "asc" }],
      take: 200,
      select: { id: true, authorType: true, bodyText: true, createdAt: true, authorUser: { select: { name: true } }, authorContact: { select: { firstName: true, lastName: true } }, mailMessages: { select: { direction: true, fromAddress: true, fromName: true }, take: 1 } },
    }),
    prisma.attachment.findMany({
      where: { ticketId: ticket.id, commentId: { not: null } },
      orderBy: [{ createdAt: "asc" }, { id: "asc" }],
      take: 200,
      select: { id: true, fileName: true, mimeType: true, sizeBytes: true, createdAt: true, commentId: true, comment: { select: { visibility: true, authorType: true } } },
    }),
    prisma.mailMessage.findMany({ where: { ticketId: ticket.id, direction: "OUTBOUND", isForward: true }, orderBy: [{ createdAt: "desc" }, { id: "desc" }], take: 20, select: { toRecipients: true, ccRecipients: true } }),
    customerAddressMatchers(prisma, ticket.organizationId),
    forwardLanguage(prisma, ticket.id, ticket.organizationId).then(async (language) => ({ language, html: await signaturePreview(ctx, language) })),
  ]);
  const language = signaturePreviewHtml.language;

  // Vorschläge: gespeicherte Ziele, danach Empfänger früherer Weiterleitungen dieses Tickets – nie Adressen des Kunden.
  const seen = new Set<string>(own ? [own] : []);
  const suggestions: MailAddress[] = [];
  const add = (address: string, name: string | null) => {
    if (seen.has(address) || customer.addresses.has(address) || customer.domains.has(domainOf(address))) return;
    seen.add(address);
    suggestions.push({ address, name });
  };
  for (const t of targets) add(t.address, t.name);
  for (const m of previous) for (const r of [...parseStoredRecipients(m.toRecipients), ...parseStoredRecipients(m.ccRecipients)]) add(r.address, r.name ?? null);

  const quotable = comments.map((c) => {
    const inbound = c.mailMessages[0]?.direction === "INBOUND" ? c.mailMessages[0] : null;
    const fromCustomer = c.authorType === "CONTACT";
    const authorName = fromCustomer ? ([c.authorContact?.firstName, c.authorContact?.lastName].filter(Boolean).join(" ") || inbound?.fromName || inbound?.fromAddress || "Kunde") : (c.authorUser?.name ?? "Support");
    return { id: c.id, authorName, fromCustomer, createdAt: c.createdAt, preview: preview(c.bodyText) };
  });
  const firstCustomer = quotable.find((q) => q.fromCustomer) ?? quotable[0];

  return {
    /** Kann jetzt weitergeleitet werden? false: Anbindung nicht eingerichtet oder vom Administrator pausiert. */
    enabled: config !== null && (mailbox?.isActive ?? true),
    /** Absenderadresse (das Support-Postfach); null, wenn nicht eingerichtet. */
    mailbox: own,
    subjectPreview: buildForwardSubject({ ticketSubject: ticket.subject, ticketNumber: ticket.number, tag: env().MAIL_TICKET_TAG, language }),
    signaturePreviewHtml: signaturePreviewHtml.html,
    /** Sprache der Weiterleitung (Präfix „WG:“/„FW:“, Zitatkopf, Signatur): die des Kunden des Tickets. */
    language,
    /** Aktive Weiterleitungsziele („SAP Support“ → Adresse). */
    targets,
    suggestions,
    /** Zitierbare Nachrichten: Kundennachrichten und öffentliche Antworten, älteste zuerst. */
    quotable,
    /** Vorauswahl: die erste Nachricht des Kunden. */
    defaultQuoteIds: firstCustomer ? [firstCustomer.id] : [],
    /** Anhänge des Tickets, die mitgesendet werden können (`internal`: stammt aus einer internen Nachricht). */
    attachments: attachments.map((a) => ({ id: a.id, fileName: a.fileName, mimeType: a.mimeType, sizeBytes: a.sizeBytes, createdAt: a.createdAt, fromCustomer: a.comment?.authorType === "CONTACT", internal: a.comment?.visibility === "INTERNAL" })),
    /** Adressen und Domains des Kunden – als Empfänger einer Weiterleitung ausgeschlossen. */
    customer: { addresses: [...customer.addresses], domains: [...customer.domains] },
    /** Weiterleiten ist an geschlossenen Tickets nicht möglich. */
    closed: ticket.status === "CLOSED",
    limits: { to: MAX_TO_RECIPIENTS, cc: MAX_CC_RECIPIENTS, attachmentsMb: env().MAIL_MAX_ATTACHMENTS_MB },
  };
}
export type TicketForwardInfo = Awaited<ReturnType<typeof getTicketForwardInfo>>;
