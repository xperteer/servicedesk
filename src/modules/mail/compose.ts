import type { Prisma } from "@/generated/prisma/client";
import { greetingText, type GreetingPerson, type LearnedGreeting } from "@/lib/greeting";
import { learnedGreetingFor } from "@/modules/organizations/greeting-learning";
import type { Ctx, SessionUser } from "@/lib/context";
import { prisma, type Db } from "@/lib/db";
import { env } from "@/lib/env";
import { MailDisabledError, NotFoundError, ValidationError } from "@/lib/errors";
import { htmlToText, replaceInlineImages, sanitizeRichText } from "@/lib/html";
import { fillSignaturePlaceholders, type SignatureAgent } from "@/lib/signature-placeholders";
import { detectLanguage, effectiveLanguage, languageSource, pickVariant, type Lang } from "@/lib/language";
import { assertCan, orgScopeWhere } from "@/modules/auth/permissions";
import { portalLinkHtml } from "@/modules/portal/mail-link";
import { normalizeAddress, parseStoredRecipients, type MailAddress } from "./addresses";
import { parseStoredForwardOrigin } from "./forwarded";
import { languageForRecipients } from "./language";
import { ensureMailbox, findConfiguredMailbox, MAIL_PAUSED_MESSAGE, mailConfig } from "./mailbox";
import { historyQuoteHtml } from "./history";
import { SIGNATURE_END, SIGNATURE_START } from "./signature-style";
import { buildOutboundSubject } from "./subject";

/** Signatur des Postfachs in der Sprache der E-Mail (englische Fassung, sonst die deutsche). */
export function signatureFor(mailbox: { signatureHtml: string | null; signatureHtmlEn?: string | null } | null | undefined, language: Lang): string | null {
  return pickVariant(mailbox?.signatureHtml ?? null, mailbox?.signatureHtmlEn, language).text;
}

/**
 * Ausgehende E-Mails zusammenstellen: Empfänger prüfen, Betreff und Signatur bilden und die Nachricht
 * in derselben Transaktion wie die öffentliche Antwort zum Versand vormerken. Der eigentliche Versand
 * läuft asynchron im Worker (siehe `outbound.ts`).
 */

type Tx = Prisma.TransactionClient;

export const MAX_TO_RECIPIENTS = 10;
export const MAX_CC_RECIPIENTS = 20;

export type MailRecipients = { to: string[]; cc: string[] };

/**
 * Prüft die vom Mitarbeiter bestätigten Empfänger: gültige Adressen, klein geschrieben, ohne Duplikate,
 * mindestens ein Empfänger, nie das Support-Postfach selbst (die Antwort käme als Eingang zurück).
 */
export function normalizeRecipients(input: { to: readonly string[]; cc: readonly string[] }, mailboxAddress: string): MailRecipients {
  const clean = (list: readonly string[], label: string): string[] => {
    const result: string[] = [];
    for (const raw of list) {
      const address = normalizeAddress(raw);
      if (!address) throw new ValidationError(`„${String(raw).slice(0, 100)}“ ist keine gültige E-Mail-Adresse (${label}).`);
      if (address === mailboxAddress) throw new ValidationError("Das Support-Postfach selbst kann nicht Empfänger einer Antwort sein.");
      if (!result.includes(address)) result.push(address);
    }
    return result;
  };
  const to = clean(input.to, "An");
  const cc = clean(input.cc, "CC").filter((address) => !to.includes(address));
  if (to.length === 0) throw new ValidationError("Für den E-Mail-Versand muss mindestens ein Empfänger angegeben sein.");
  if (to.length > MAX_TO_RECIPIENTS) throw new ValidationError(`Höchstens ${MAX_TO_RECIPIENTS} Empfänger im Feld „An“.`);
  if (cc.length > MAX_CC_RECIPIENTS) throw new ValidationError(`Höchstens ${MAX_CC_RECIPIENTS} Empfänger im Feld „CC“.`);
  return { to, cc };
}

/**
 * Setzt die Platzhalter der Signatur ein (Name, Position, Kontakt, Logo – lib/signature-placeholders.ts). Die Werte
 * werden HTML-maskiert, das Ergebnis zusätzlich bereinigt – ein Benutzername kann kein Markup einschleusen.
 * Gestaltung und Logo entstehen erst beim Versand (signature-style.ts); gespeichert bleibt der schlichte Text.
 */
export function renderSignature(signatureHtml: string | null | undefined, agent: SignatureAgent): string {
  if (!signatureHtml) return "";
  return replaceInlineImages(fillSignaturePlaceholders(signatureHtml, agent));
}

/**
 * Angaben des Unterzeichners für die Signatur: Position, Telefon und Mobilnummer aus seinem Benutzerprofil. Für
 * Absender ohne Benutzer (z. B. das Postfach selbst bei Erinnerungen einer Regel) bleiben sie leer.
 */
export async function signatureAgent(db: Db, agent: { name: string; email: string }): Promise<SignatureAgent> {
  const profile = await db.user.findUnique({ where: { email: agent.email.toLowerCase() }, select: { jobTitle: true, phone: true, mobile: true } });
  return { name: agent.name, email: agent.email, jobTitle: profile?.jobTitle ?? null, phone: profile?.phone ?? null, mobile: profile?.mobile ?? null };
}

/** Die Signatur als markierter Block – am Anfang und Ende erkennt der Versand, was zu gestalten ist. */
export function signatureBlock(signature: string): string {
  return signature ? `<div>${SIGNATURE_START}${signature}${SIGNATURE_END}</div>` : "";
}

/** Inhalt der E-Mail: die öffentliche Antwort, darunter die Signatur. Eingebettete Bilder des Systems werden durch ihren Alternativtext ersetzt. */
export function composeMailHtml(commentHtml: string, signature: string, footerHtml = ""): string {
  const body = replaceInlineImages(commentHtml);
  return sanitizeRichText(`${signature ? `${body}<br>${signatureBlock(signature)}` : body}${footerHtml ? `<br>${footerHtml}` : ""}`);
}

/** Vollständiges HTML-Dokument für den Versand (der gespeicherte Inhalt ist das Fragment im `body`). */
export function wrapMailDocument(fragmentHtml: string): string {
  return `<!DOCTYPE html><html><head><meta http-equiv="Content-Type" content="text/html; charset=utf-8"></head><body style="font-family:Segoe UI,Arial,sans-serif;font-size:11pt;color:#1f2933">${fragmentHtml}</body></html>`;
}

/**
 * E-Mails des Tickets, die zum Verlauf mit dem Kunden gehören (keine Zustellberichte, keine aussortierten Nachrichten,
 * keine Weiterleitungen an Dritte und deren Antworten – die bilden einen eigenen Verlauf).
 */
export function threadMessagesWhere(ticketId: string): Prisma.MailMessageWhereInput {
  return { ticketId, isForward: false, OR: [{ direction: "OUTBOUND" }, { direction: "INBOUND", status: "PROCESSED" }] };
}

async function threadSubject(db: Db, ticketId: string, excludeId?: string): Promise<string | null> {
  const latest = await db.mailMessage.findFirst({
    where: { ...threadMessagesWhere(ticketId), ...(excludeId ? { id: { not: excludeId } } : {}) },
    orderBy: [{ createdAt: "desc" }, { id: "desc" }],
    select: { subject: true },
  });
  return latest?.subject ?? null;
}

async function recipientNames(db: Db, organizationId: string, addresses: string[], forward = false): Promise<MailAddress[]> {
  if (addresses.length === 0) return [];
  if (forward) {
    // Weiterleitungen gehen an Dritte: Namen aus den gespeicherten Weiterleitungszielen (z. B. „SAP Support“).
    const targets = await db.forwardTarget.findMany({ where: { address: { in: addresses } }, orderBy: [{ isActive: "desc" }, { sortOrder: "asc" }], select: { address: true, name: true } });
    const names = new Map<string, string>();
    for (const t of targets) if (!names.has(t.address)) names.set(t.address, t.name);
    return addresses.map((address) => ({ address, name: names.get(address) ?? null }));
  }
  const contacts = await db.contact.findMany({ where: { organizationId, email: { in: addresses, mode: "insensitive" } }, select: { email: true, firstName: true, lastName: true } });
  const names = new Map(contacts.map((c) => [c.email!.toLowerCase(), [c.firstName, c.lastName].filter(Boolean).join(" ")]));
  return addresses.map((address) => ({ address, name: names.get(address) ?? null }));
}

/**
 * Merkt die E-Mail zu einer öffentlichen Antwort vor – in der Transaktion der Antwort. Gespeichert wird genau
 * das, was der Mitarbeiter gesehen und bestätigt hat: Empfänger, Betreff und Inhalt samt Signatur.
 * Die Datenbank lässt eine ausgehende E-Mail nur zu einer öffentlichen Nachricht desselben Tickets zu.
 */
export async function queueOutboundMail(
  tx: Tx,
  input: {
    ticket: { id: string; number: number; subject: string; organizationId: string; contactId?: string | null };
    comment: { id: string; visibility: "PUBLIC" | "INTERNAL"; bodyHtml: string };
    author: SessionUser;
    recipients: { to: readonly string[]; cc: readonly string[] };
    now: Date;
  },
): Promise<{ id: string; recipients: MailRecipients; subject: string; language: Lang }> {
  const config = mailConfig();
  if (!config) throw new MailDisabledError("Die Antwort kann nicht per E-Mail gesendet werden: Die E-Mail-Anbindung ist nicht eingerichtet (MAIL_MAILBOX ist nicht gesetzt).");
  if (input.comment.visibility !== "PUBLIC") throw new ValidationError("Interne Notizen können nicht per E-Mail versendet werden.");
  const recipients = normalizeRecipients(input.recipients, config.mailbox);

  const attachments = await tx.attachment.aggregate({ where: { commentId: input.comment.id }, _sum: { sizeBytes: true }, _count: { _all: true } });
  const totalBytes = attachments._sum.sizeBytes ?? 0;
  const maxMb = env().MAIL_MAX_ATTACHMENTS_MB;
  if (totalBytes > maxMb * 1024 * 1024) {
    throw new ValidationError(
      `Die Anhänge sind zusammen ${(totalBytes / 1024 / 1024).toFixed(1).replace(".", ",")} MB groß; per E-Mail lassen sich höchstens ${maxMb} MB senden. ` +
        "Senden Sie die Antwort ohne E-Mail oder mit weniger Anhängen.",
    );
  }

  const mailbox = await ensureMailbox(tx, input.now);
  if (!mailbox.isActive) throw new MailDisabledError(`Die Antwort kann nicht per E-Mail gesendet werden: ${MAIL_PAUSED_MESSAGE}`);
  // Sprache des Empfängers: Betreff-Präfix („AW:“/„RE:“), Signatur und Hinweis auf das Portal folgen ihr.
  const language = await languageForRecipients(tx, input.ticket, recipients.to);
  const subject = await outboundSubject(tx, input.ticket, language);
  // Unter der Signatur ggf. der Hinweis auf das Kundenportal (nur mit eigenem Host und für Empfänger mit Portalzugang).
  const portalLink = await portalLinkHtml(tx, { ...input.ticket, contactId: input.ticket.contactId ?? null }, recipients.to, language);
  const composed = composeMailHtml(input.comment.bodyHtml, renderSignature(signatureFor(mailbox, language), await signatureAgent(tx, input.author)), portalLink);
  // Darunter der bisherige öffentliche Verlauf als Zitat (abschaltbar unter Verwaltung → E-Mail).
  const history = mailbox.quoteHistory ? await historyQuoteHtml(tx, { ticketId: input.ticket.id, ticketNumber: input.ticket.number, excludeCommentId: input.comment.id, language }) : "";
  const bodyHtml = `${composed}${history}`;
  const message = await insertOutboundMessage(tx, {
    mailbox,
    ticket: input.ticket,
    commentId: input.comment.id,
    recipients,
    subject,
    bodyHtml,
    hasAttachments: attachments._count._all > 0,
    now: input.now,
  });
  return { id: message.id, recipients, subject, language };
}

/** Betreff der nächsten ausgehenden E-Mail eines Tickets: Betreff des Verlaufs (mit „AW:“ bzw. „RE:“) bzw. des Tickets, immer mit Ticketkennung. */
export async function outboundSubject(db: Db, ticket: { id: string; number: number; subject: string }, language: Lang = "DE"): Promise<string> {
  return buildOutboundSubject({ ticketSubject: ticket.subject, ticketNumber: ticket.number, threadSubject: await threadSubject(db, ticket.id), tag: env().MAIL_TICKET_TAG, language });
}

/**
 * Legt die ausgehende E-Mail an (Status QUEUED). Der Datenbank-Trigger `MailMessage_guard` lässt sie nur zu einer
 * öffentlichen Nachricht desselben Tickets zu – bzw. als Weiterleitung nur zu einer Weiterleitungsnachricht und nie an
 * Adressen des Kunden.
 */
export async function insertOutboundMessage(
  tx: Tx,
  input: {
    mailbox: { id: string; address: string; displayName: string | null };
    ticket: { id: string; organizationId: string };
    commentId: string;
    recipients: MailRecipients;
    subject: string;
    bodyHtml: string;
    hasAttachments: boolean;
    now: Date;
    isAcknowledgement?: boolean;
    /** Zufriedenheitsumfrage (modules/survey): Die Links erhalten ihr Token erst beim Versand. */
    isSurvey?: boolean;
    /** Weiterleitung an Dritte mit den mitgesendeten Anhängen des Tickets (siehe `forward.ts`). */
    forward?: { attachmentIds: string[] };
  },
): Promise<{ id: string }> {
  return tx.mailMessage.create({
    data: {
      mailboxId: input.mailbox.id,
      direction: "OUTBOUND",
      status: "QUEUED",
      fromAddress: input.mailbox.address,
      fromName: input.mailbox.displayName,
      toRecipients: (await recipientNames(tx, input.ticket.organizationId, input.recipients.to, Boolean(input.forward))) as Prisma.InputJsonValue,
      ccRecipients: (await recipientNames(tx, input.ticket.organizationId, input.recipients.cc, Boolean(input.forward))) as Prisma.InputJsonValue,
      subject: input.subject,
      bodyHtml: input.bodyHtml,
      bodyText: htmlToText(input.bodyHtml),
      hasAttachments: input.hasAttachments,
      organizationId: input.ticket.organizationId,
      ticketId: input.ticket.id,
      commentId: input.commentId,
      nextAttemptAt: input.now,
      ...(input.isAcknowledgement ? { isAcknowledgement: true, createdAt: input.now } : {}),
      ...(input.isSurvey ? { isSurvey: true, createdAt: input.now } : {}),
      ...(input.forward ? { isForward: true, forwardAttachmentIds: input.forward.attachmentIds } : {}),
    },
    select: { id: true },
  });
}

/** Vorschau der Signatur für den angemeldeten Benutzer (leer, wenn keine Signatur hinterlegt ist). */
export async function signaturePreview(ctx: Ctx, language: Lang = "DE"): Promise<string> {
  if (!ctx.user) return "";
  const mailbox = await findConfiguredMailbox();
  return renderSignature(signatureFor(mailbox, language), await signatureAgent(prisma, ctx.user));
}

/** Angaben für den Antwort-Editor eines Tickets: Empfängervorschläge, CC, Signatur- und Betreffvorschau, Sprache. */
export async function getTicketMailInfo(ctx: Ctx, ref: string) {
  assertCan(ctx, "ticket.read");
  const ticket = await prisma.ticket.findFirst({
    where: { AND: [/^\d{1,9}$/.test(ref) ? { number: Number(ref) } : { id: ref }, orgScopeWhere(ctx)] },
    select: {
      id: true,
      number: true,
      subject: true,
      organizationId: true,
      ccEmails: true,
      contact: { select: { id: true, email: true, salutation: true, firstName: true, lastName: true, isActive: true, language: true } },
      organization: { select: { defaultLanguage: true } },
    },
  });
  if (!ticket) throw new NotFoundError("Ticket");
  const config = mailConfig();
  const own = config?.mailbox ?? null;
  const mailbox = await findConfiguredMailbox();

  const [contacts, thread, lastCustomerMessage, greetingSetting, learned] = await Promise.all([
    prisma.contact.findMany({
      where: { organizationId: ticket.organizationId, isActive: true, email: { not: null } },
      orderBy: [{ isPrimary: "desc" }, { lastName: "asc" }],
      select: { email: true, salutation: true, firstName: true, lastName: true, language: true },
      take: 200,
    }),
    prisma.mailMessage.findMany({
      where: threadMessagesWhere(ticket.id),
      orderBy: [{ createdAt: "desc" }, { id: "desc" }],
      take: 50,
      select: { direction: true, fromAddress: true, fromName: true, replyToAddress: true, toRecipients: true, ccRecipients: true, subject: true, staffForward: true, forwardOrigin: true },
    }),
    // Nur für den Hinweis „wirkt englisch“: die jüngste öffentliche Nachricht des Kunden (nie eine interne Notiz).
    prisma.comment.findFirst({ where: { ticketId: ticket.id, visibility: "PUBLIC", authorType: "CONTACT" }, orderBy: { createdAt: "desc" }, select: { bodyText: true } }),
    prisma.ticketSettings.findUnique({ where: { id: "default" }, select: { replyGreeting: true } }) as Promise<{ replyGreeting: boolean } | null>,
    // Wie die Mitarbeiter den Ansprechpartner des Tickets bisher angesprochen haben („Hallo Anna,“) – geht vor.
    ticket.contact ? learnedGreetingFor(ticket.contact) : Promise.resolve(null),
  ]);
  const orgLanguage = ticket.organization.defaultLanguage;
  const contactLanguageOf = new Map(contacts.map((c) => [c.email!.toLowerCase(), effectiveLanguage(c.language, orgLanguage)]));

  const seen = new Set<string>(own ? [own] : []);
  const suggestions: MailAddress[] = [];
  const add = (address: string | null | undefined, name?: string | null) => {
    const normalized = normalizeAddress(address);
    if (!normalized || seen.has(normalized)) return;
    seen.add(normalized);
    suggestions.push({ address: normalized, name: name || null });
  };
  for (const c of contacts) add(c.email, [c.firstName, c.lastName].filter(Boolean).join(" "));
  // Von einem Mitarbeiter weitergeleitete E-Mails: Absender ist der ursprüngliche Absender; Mitarbeiter und die
  // Empfänger der Weiterleitung werden nie vorgeschlagen.
  const senderOf = (m: (typeof thread)[number]) => {
    if (!m.staffForward) return { address: m.fromAddress, name: m.fromName, replyTo: m.replyToAddress };
    const origin = parseStoredForwardOrigin(m.forwardOrigin)?.from ?? null;
    return { address: origin?.address ?? null, name: origin?.name ?? null, replyTo: null };
  };
  for (const m of thread) {
    if (m.direction === "INBOUND") add(senderOf(m).address, senderOf(m).name);
    if (m.staffForward) continue;
    for (const r of [...parseStoredRecipients(m.toRecipients), ...parseStoredRecipients(m.ccRecipients)]) add(r.address, r.name);
  }

  // Standardempfänger: der Ansprechpartner des Tickets; ohne ihn der Absender der jüngsten Kundennachricht.
  const defaultTo: MailAddress[] = [];
  const contactAddress = normalizeAddress(ticket.contact?.email);
  if (contactAddress && contactAddress !== own) {
    defaultTo.push({ address: contactAddress, name: [ticket.contact!.firstName, ticket.contact!.lastName].filter(Boolean).join(" ") || null });
  } else {
    const found = thread.find((m) => m.direction === "INBOUND");
    const lastInbound = found ? senderOf(found) : null;
    const address = normalizeAddress(lastInbound?.replyTo) ?? normalizeAddress(lastInbound?.address);
    if (address && address !== own) defaultTo.push({ address, name: lastInbound?.replyTo ? null : (lastInbound?.name ?? null) });
  }

  // Sprache der E-Mail an die Standardempfänger – wie `languageForRecipients` beim Senden.
  const ticketContactLanguage = ticket.contact ? effectiveLanguage(ticket.contact.language, orgLanguage) : effectiveLanguage(null, orgLanguage);
  const language = defaultTo.map((t) => contactLanguageOf.get(t.address)).find(Boolean) ?? ticketContactLanguage;
  const subjectOf = (lang: Lang) => buildOutboundSubject({ ticketSubject: ticket.subject, ticketNumber: ticket.number, threadSubject: thread[0]?.subject ?? null, tag: env().MAIL_TICKET_TAG, language: lang });
  const signer = ctx.user ? await signatureAgent(prisma, ctx.user) : null;
  const signatureOf = (lang: Lang) => (signer ? renderSignature(signatureFor(mailbox, lang), signer) : "");
  const detected = detectLanguage(lastCustomerMessage?.bodyText);

  return {
    /** Kann die Antwort jetzt per E-Mail gesendet werden? false: Anbindung nicht eingerichtet oder vom Administrator pausiert. */
    enabled: config !== null && (mailbox?.isActive ?? true),
    /** Absenderadresse der Antworten (das Support-Postfach). */
    mailbox: own,
    defaultTo,
    ccEmails: ticket.ccEmails.filter((address) => address !== own && !defaultTo.some((t) => t.address === address)),
    suggestions,
    /** Vorschau für die Sprache der Standardempfänger (`language`). */
    signaturePreviewHtml: signatureOf(language),
    subjectPreview: subjectOf(language),
    /**
     * Sprache der E-Mail: die des ersten Empfängers unter „An“, der Ansprechpartner dieses Kunden ist (`byAddress`), sonst
     * die des Ansprechpartners des Tickets (`fallback`). Betreff-Präfix und Signatur je Sprache in `previews`.
     */
    language: {
      current: language,
      fallback: ticketContactLanguage,
      source: ticket.contact ? languageSource(ticket.contact.language, orgLanguage) : languageSource(null, orgLanguage),
      byAddress: Object.fromEntries(contactLanguageOf) as Record<string, Lang>,
      previews: { DE: { subject: subjectOf("DE"), signatureHtml: signatureOf("DE") }, EN: { subject: subjectOf("EN"), signatureHtml: signatureOf("EN") } },
      /** Vermutete Sprache der jüngsten Kundennachricht (Hinweis, wenn sie von der eingestellten abweicht); null = unklar. */
      detected,
      /** Ansprechpartner des Tickets – für „Sprache des Ansprechpartners ändern“. */
      contactId: ticket.contact?.id ?? null,
    },
    /**
     * Anrede für die Vorbelegung des Antwortfensters (src/lib/greeting.ts): je Adresse eines Ansprechpartners, für den
     * Ansprechpartner des Tickets (ohne Empfänger) und allgemein (unbekannte Empfänger).
     */
    greeting: (() => {
      const ticketContact = ticket.contact ? withLearned(greetingsOf(ticket.contact), learned) : null;
      const byAddress = Object.fromEntries(contacts.map((c) => [c.email!.toLowerCase(), greetingsOf(c)])) as Record<string, Record<Lang, string>>;
      if (ticketContact && contactAddress) byAddress[contactAddress] = ticketContact;
      return {
        enabled: greetingSetting?.replyGreeting ?? true,
        byAddress,
        ticketContact,
        generic: greetingsOf(null),
        /** Anrede des Ansprechpartners stammt aus früheren Antworten (Hinweis im Antwortfenster). */
        learned: Boolean(learned && (learned.greeting.DE || learned.greeting.EN)),
      };
    })(),
    limits: { to: MAX_TO_RECIPIENTS, cc: MAX_CC_RECIPIENTS, attachmentsMb: env().MAIL_MAX_ATTACHMENTS_MB },
  };
}

function greetingsOf(person: GreetingPerson): Record<Lang, string> {
  return { DE: greetingText(person, "DE"), EN: greetingText(person, "EN") };
}

/** Gelernte Anrede je Sprache vor die gebildete setzen. */
function withLearned(base: Record<Lang, string>, learned: LearnedGreeting | null): Record<Lang, string> {
  return { DE: learned?.greeting.DE ?? base.DE, EN: learned?.greeting.EN ?? base.EN };
}
export type TicketMailInfo = Awaited<ReturnType<typeof getTicketMailInfo>>;
