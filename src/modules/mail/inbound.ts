import { Prisma, type Mailbox } from "@/generated/prisma/client";
import { workerCtx, type Ctx, type OrgScope } from "@/lib/context";
import { inTransaction, prisma, withAdvisoryLock, type Db } from "@/lib/db";
import { env } from "@/lib/env";
import { AppError, ConflictError } from "@/lib/errors";
import { htmlToText, inlineAttachmentUrl, normalizeContentId } from "@/lib/html";
import { logger } from "@/lib/logger";
import { attachStoredFiles, discardStoredFiles, INLINE_MIME_TYPES, sanitizeFileName, storeInboundFile, type StoredFile } from "@/modules/attachments/service";
import { audit } from "@/modules/audit/audit";
import { hasOrgAccess } from "@/modules/auth/permissions";
import { ctxForUser } from "@/modules/auth/session";
import { notify, usersWithFullAccess, usersWithOrganizationAccess } from "@/modules/notifications/service";
import { createTicketSchema } from "@/modules/tickets/schemas";
import { addInboundCustomerMessage, addInboundForwardReply, addInboundStaffNote, addSystemNote, createTicket, MAX_TICKET_CC_EMAILS } from "@/modules/tickets/service";
import { domainOf, fromGraphRecipient, isPublicMailDomain, normalizeAddress, parseStoredRecipients, splitDisplayName, uniqueAddresses, type MailAddress } from "./addresses";
import { cleanSubject, formatMegabytes, isBlankHtml, limitHtml, MAX_COMMENT_HTML_CHARS, MAX_STORED_HTML_CHARS, noteHtml, parseGraphMessage, referencedContentIds, renderMailBody, replyCommentHtml, type ParsedMail } from "./content";
import { describeMailError, GraphError, isGraphNotFound, SERVICEDESK_HEADER, type GraphDeltaItem, type GraphMailClient } from "./graph";
import { classifyAutomaticMail, headerValue, normalizeMessageId, summarizeHeaders } from "./headers";
import { queueAcknowledgement } from "./acknowledgement";
import { forwardTargetNames, isForwardRecipient } from "./forward";
import { detectStaffForward, parseForwardedHtml, type ForwardOrigin } from "./forwarded";
import { ensureMailbox, graphClient, mailConfig } from "./mailbox";
import { findTicketNumbers, ticketSubjectFromMail } from "./subject";

/**
 * E-Mail-Eingang: Synchronisation des Posteingangs (Delta-Abfrage), Klassifikation und Übernahme in Tickets.
 *
 * Grundsätze:
 *  - Idempotent: Jede Nachricht wird über ihre unveränderliche Graph-ID bzw. ihre Message-ID genau einmal übernommen.
 *  - Jede Nachricht in eigener Transaktion; eine fehlerhafte Nachricht hält die übrigen nicht auf.
 *  - Inhalte und Kopfzeilen sind nicht vertrauenswürdig. Sie entscheiden nur, ob und wohin eine Nachricht
 *    einsortiert wird – nach den Regeln in `classify`; nie über Berechtigungen.
 *  - Im Postfach wird nichts gelöscht oder verschoben; übernommene Nachrichten werden lediglich als gelesen markiert.
 */

type Tx = Prisma.TransactionClient;

const INBOX = "inbox";
const PAGE_SIZE = 50;
const MAX_PAGES_PER_RUN = 40;
/** Nach dieser Zeit beginnt ein Lauf keine weitere Nachricht mehr; der Rest folgt im nächsten Lauf. */
const RUN_BUDGET_MS = 50_000;
export const MAX_ATTACHMENTS_PER_MAIL = 30;
export const INBOUND_MAX_ATTEMPTS = 5;
const INBOUND_RETRY_MINUTES = [2, 10, 30, 120];
/** Sicherheitsabstand beim Neubeginn der Synchronisation (Duplikate werden ohnehin erkannt). */
const RESET_OVERLAP_MS = 3_600_000;
const MAX_CONSECUTIVE_TRANSIENT_FAILURES = 3;

// ───────────────────────────── Kundenzuordnung ─────────────────────────────

export type SenderMapping =
  /** Die Adresse gehört zu einem aktiven Ansprechpartner genau eines aktiven Kunden. */
  | { kind: "contact"; organizationId: string; contactId: string }
  /** Die Domain ist bei genau einem aktiven Kunden hinterlegt; der Ansprechpartner wird neu angelegt. */
  | { kind: "domain"; organizationId: string }
  | { kind: "none"; reason: string };

/** Ordnet einen Absender einem Kunden zu – ausschließlich über gepflegte Stammdaten (Ansprechpartner, Kundendomains). */
export async function mapSender(db: Db, address: string): Promise<SenderMapping> {
  const contacts = await db.contact.findMany({
    where: { email: { equals: address, mode: "insensitive" } },
    select: { id: true, organizationId: true, isActive: true, organization: { select: { isActive: true } } },
  });
  const usable = contacts.filter((c) => c.isActive && c.organization.isActive);
  const organizations = new Set(usable.map((c) => c.organizationId));
  if (organizations.size > 1) return { kind: "none", reason: "Die Absenderadresse ist bei mehreren Kunden als Ansprechpartner hinterlegt." };
  if (usable[0]) return { kind: "contact", organizationId: usable[0].organizationId, contactId: usable[0].id };
  if (contacts.length > 0) return { kind: "none", reason: "Der Ansprechpartner mit dieser Adresse (oder sein Kunde) ist deaktiviert." };

  const domain = domainOf(address);
  if (isPublicMailDomain(domain)) return { kind: "none", reason: "Der Absender ist keinem Kunden zugeordnet." };
  const byDomain = await db.organization.findMany({ where: { isActive: true, domains: { has: domain } }, select: { id: true }, take: 2 });
  if (byDomain.length > 1) return { kind: "none", reason: `Die Domain ${domain} ist bei mehreren Kunden hinterlegt.` };
  if (byDomain[0]) return { kind: "domain", organizationId: byDomain[0].id };
  return { kind: "none", reason: "Der Absender ist keinem Kunden zugeordnet." };
}

/** Verfasser der Nachricht: vorhandener Ansprechpartner, neu anzulegender Ansprechpartner oder unbekannt. */
export type AuthorSpec = { contactId: string } | { create: { firstName: string | null; lastName: string; phone?: string | null; mobile?: string | null; position?: string | null } } | null;

function authorFromSender(sender: SenderMapping, from: MailAddress | null): AuthorSpec {
  if (sender.kind === "contact") return { contactId: sender.contactId };
  if (sender.kind === "domain" && from) return { create: splitDisplayName(from.name, from.address) };
  return null;
}

async function createContactFromMail(tx: Tx, ctx: Ctx, organizationId: string, from: MailAddress, fields: NonNullable<Extract<AuthorSpec, { create: unknown }>>["create"], source = "E-Mail"): Promise<string> {
  // Zwischenzeitlich (oder in anderer Schreibweise) angelegt? Dann diesen Ansprechpartner verwenden.
  const existing = await tx.contact.findFirst({ where: { organizationId, email: { equals: from.address, mode: "insensitive" } }, select: { id: true } });
  if (existing) return existing.id;
  const contact = await tx.contact.create({
    data: { organizationId, firstName: fields.firstName || null, lastName: fields.lastName, email: from.address, phone: fields.phone ?? null, mobile: fields.mobile ?? null, position: fields.position ?? null },
  });
  await audit(tx, ctx, {
    action: "contact.create",
    entityType: "contact",
    entityId: contact.id,
    organizationId,
    metadata: { name: [contact.firstName, contact.lastName].filter(Boolean).join(" "), email: from.address, source },
  });
  return contact.id;
}

// ───────────────────────────── Klassifikation ─────────────────────────────

type TicketRef = { id: string; number: number; status: string; organizationId: string };

export type AcceptTarget =
  | { kind: "reply"; ticketId: string; organizationId: string; author: AuthorSpec; trusted: boolean; matchedBy: string }
  /** Antwort eines Weiterleitungsempfängers (Dritter): interne Nachricht im Ticket, keine Kundennachricht. */
  | { kind: "forwardReply"; ticketId: string; organizationId: string; author: null; trusted: false; matchedBy: string }
  | { kind: "newTicket"; organizationId: string; author: AuthorSpec; trusted: boolean; followUpOfTicketId?: string; matchedBy?: string }
  /**
   * Weiterleitung eines Mitarbeiters mit der Ticketkennung eines Tickets, zu dessen Kunden der ursprüngliche Absender
   * nicht gehört: interne Notiz des Mitarbeiters im Ticket (keine Kundennachricht).
   */
  | { kind: "forwardNote"; ticketId: string; organizationId: string; author: null; trusted: false; matchedBy: string };

/** Weiterleitung eines Mitarbeiters, deren ursprünglicher Absender übernommen wird (Absender bestätigt, Adresse gültig). */
export type StaffForward = ForwardOrigin & { from: MailAddress; verified: true };

type Classification =
  | { kind: "ignore"; reason: string; own?: boolean }
  | { kind: "bounce"; outboundId: string }
  /** `forwardOrigin`: erkannte Weiterleitung eines Mitarbeiters (Anzeige in „Nicht zugeordnet“); `staffForward`: übernehmbar. */
  | { kind: "unassigned"; reason: string; forwardOrigin?: ForwardOrigin; staffForward?: boolean }
  | { kind: "accept"; target: AcceptTarget; forward?: StaffForward };

/** Folgt Zusammenführungen bis zum Zielticket. Ein Ticket im Papierkorb gilt als nicht vorhanden. */
async function resolveLiveTicket(db: Db, ticketId: string): Promise<TicketRef | null> {
  let currentId: string | null = ticketId;
  for (let hop = 0; hop < 10 && currentId; hop++) {
    const ticket: (TicketRef & { mergedIntoId: string | null }) | null = await db.ticket.findFirst({
      where: { id: currentId, deletedAt: null },
      select: { id: true, number: true, status: true, organizationId: true, mergedIntoId: true },
    });
    if (!ticket) return null;
    if (!ticket.mergedIntoId) return ticket;
    currentId = ticket.mergedIntoId;
  }
  return null;
}

/**
 * Sucht das Ticket, zu dem eine eingegangene Nachricht gehört:
 *  (a) In-Reply-To/References nennen die Message-ID einer E-Mail dieses Postfachs mit Ticket – unabhängig vom
 *      Absender (Message-IDs lassen sich nicht erraten);
 *  (b) der Betreff nennt eine Ticketkennung UND der Absender gehört zum Kunden dieses Tickets;
 *  (c) dieselbe Exchange-Unterhaltung wie eine E-Mail mit Ticket UND der Absender gehört zu dessen Kunden.
 * Kennung oder Unterhaltung allein genügen nie: Sonst könnte ein Fremder Nachrichten in fremde Tickets einschleusen.
 *
 * Weiterleitungen an Dritte (`viaForward`): Antworten auf eine Weiterleitung finden über (a) zum Ticket – oder über die
 * Kennung im Betreff, wenn der Absender Empfänger einer Weiterleitung dieses Tickets war. Die Unterhaltung (c) zählt nur
 * für den Verlauf mit dem Kunden.
 *
 * Tickets im Papierkorb werden nie getroffen: Eine Antwort auf ein gelöschtes Ticket wird behandelt, als gäbe es das
 * Ticket nicht – bekannter Absender: neues Ticket, unbekannter: „Nicht zugeordnet“. Sie landet nie unbemerkt in einem
 * Ticket, das niemand mehr sieht, und holt es auch nicht aus dem Papierkorb zurück.
 */
async function matchTicket(db: Db, mailboxId: string, mail: ParsedMail, sender: SenderMapping): Promise<{ ticketId: string; matchedBy: string; viaForward: boolean } | null> {
  const referenced = [...new Set([mail.inReplyTo, ...mail.references].filter((id): id is string => Boolean(id)))];
  if (referenced.length) {
    const hit = await db.mailMessage.findFirst({
      where: { mailboxId, internetMessageId: { in: referenced }, ticketId: { not: null }, ticket: { deletedAt: null } },
      orderBy: [{ createdAt: "desc" }, { id: "desc" }],
      select: { ticketId: true, isForward: true },
    });
    if (hit?.ticketId) return { ticketId: hit.ticketId, matchedBy: "message-id", viaForward: hit.isForward };
  }

  const from = mail.from?.address ?? null;
  for (const number of findTicketNumbers(mail.subject, env().MAIL_TICKET_TAG).slice(0, 5)) {
    const ticket = await db.ticket.findFirst({ where: { number, deletedAt: null }, select: { id: true, organizationId: true } });
    if (!ticket) continue;
    if (sender.kind !== "none" && ticket.organizationId === sender.organizationId) return { ticketId: ticket.id, matchedBy: "betreff", viaForward: false };
    // Antwort eines Weiterleitungsempfängers, deren Antwortbezug fehlt (z. B. neu geschrieben, Kennung im Betreff behalten).
    if (from && (await isForwardRecipient(db, ticket.id, from))) return { ticketId: ticket.id, matchedBy: "betreff", viaForward: true };
  }
  if (sender.kind === "none") return null;
  if (mail.conversationId) {
    const hit = await db.mailMessage.findFirst({
      where: { mailboxId, conversationId: mail.conversationId, ticketId: { not: null }, organizationId: sender.organizationId, isForward: false, ticket: { deletedAt: null } },
      orderBy: [{ createdAt: "desc" }, { id: "desc" }],
      select: { ticketId: true },
    });
    if (hit?.ticketId) return { ticketId: hit.ticketId, matchedBy: "unterhaltung", viaForward: false };
  }
  return null;
}

/**
 * Zu einem Unzustellbarkeitsbericht die gesendete E-Mail finden (über In-Reply-To/References, sonst über die Unterhaltung).
 * E-Mails von Tickets im Papierkorb bleiben unberührt (der Bericht wird dann aussortiert).
 */
async function findBouncedOutbound(db: Db, mailboxId: string, mail: ParsedMail): Promise<string | null> {
  const referenced = [...new Set([mail.inReplyTo, ...mail.references].filter((id): id is string => Boolean(id)))];
  if (referenced.length) {
    const hit = await db.mailMessage.findFirst({ where: { mailboxId, direction: "OUTBOUND", internetMessageId: { in: referenced }, ticket: { deletedAt: null } }, select: { id: true } });
    if (hit) return hit.id;
  }
  if (mail.conversationId) {
    const hit = await db.mailMessage.findFirst({
      where: { mailboxId, direction: "OUTBOUND", conversationId: mail.conversationId, sentAt: { not: null }, ticket: { deletedAt: null } },
      orderBy: [{ sentAt: "desc" }, { id: "desc" }],
      select: { id: true },
    });
    if (hit) return hit.id;
  }
  return null;
}

/**
 * Entscheidet, was mit einer eingegangenen Nachricht geschieht. `force` überspringt die Prüfung auf eigene und
 * automatische Nachrichten (ein Mitarbeiter hat ausdrücklich verlangt, die Nachricht doch zu verarbeiten).
 */
export async function classify(db: Db, mailbox: Mailbox, mail: ParsedMail, options: { force?: boolean } = {}): Promise<Classification> {
  if (!mail.from) return { kind: "ignore", reason: "Nachricht ohne gültige Absenderadresse" };

  if (!options.force) {
    const marker = headerValue(mail.headers, SERVICEDESK_HEADER)?.trim();
    const ownByMarker = marker ? (await db.mailMessage.count({ where: { id: marker, mailboxId: mailbox.id, direction: "OUTBOUND" } })) > 0 : false;
    if (mail.from.address === mailbox.address || ownByMarker) return { kind: "ignore", reason: "Eigene Nachricht des Support-Postfachs", own: true };

    const verdict = classifyAutomaticMail({ headers: mail.headers, fromAddress: mail.from.address, subject: mail.subject });
    if (verdict.automatic) {
      if (verdict.deliveryFailure) {
        const outboundId = await findBouncedOutbound(db, mailbox.id, mail);
        if (outboundId) return { kind: "bounce", outboundId };
        return { kind: "ignore", reason: "Unzustellbarkeitsbericht ohne zugehörige gesendete E-Mail" };
      }
      return { kind: "ignore", reason: verdict.reason ?? "Automatische Nachricht" };
    }
  }

  // Von einem Mitarbeiter weitergeleitete E-Mail eines Kunden: dem ursprünglichen Absender zuordnen – nur mit
  // bestätigtem Absender (siehe `forwarded.ts`); sonst gilt das Übliche, mit einem Hinweis für „Nicht zugeordnet“.
  const forward = await detectStaffForward(db, mail);
  const forwardBlocker = forward ? await staffForwardBlocker(db, mailbox, forward) : null;
  if (forward && !forwardBlocker) return classifyStaffForward(db, mail, forward as StaffForward);

  const sender = await mapSender(db, mail.from.address);
  const match = await matchTicket(db, mailbox.id, mail, sender);
  const ticket = match ? await resolveLiveTicket(db, match.ticketId) : null;
  if (match && ticket) {
    const sameOrganization = sender.kind !== "none" && sender.organizationId === ticket.organizationId;
    // Antwort auf eine Weiterleitung: Schreibt der Kunde selbst, gilt das Übliche; sonst ist es die Antwort des Dritten –
    // eine interne Nachricht, auch in geschlossenen Tickets (dort ohne jede Statusänderung).
    if (match.viaForward && !sameOrganization) {
      return { kind: "accept", target: { kind: "forwardReply", ticketId: ticket.id, organizationId: ticket.organizationId, author: null, trusted: false, matchedBy: match.matchedBy } };
    }
    const author = sameOrganization ? authorFromSender(sender, mail.from) : null;
    if (ticket.status !== "CLOSED") {
      return { kind: "accept", target: { kind: "reply", ticketId: ticket.id, organizationId: ticket.organizationId, author, trusted: sameOrganization, matchedBy: match.matchedBy } };
    }
    // Geschlossene Tickets nehmen keine Nachrichten mehr an: neues, verknüpftes Folgeticket für denselben Kunden.
    const organization = await db.organization.findUnique({ where: { id: ticket.organizationId }, select: { isActive: true } });
    if (!organization?.isActive) return { kind: "unassigned", reason: `Antwort auf das geschlossene Ticket #${ticket.number}; der Kunde ist deaktiviert.` };
    return { kind: "accept", target: { kind: "newTicket", organizationId: ticket.organizationId, author, trusted: sameOrganization, followUpOfTicketId: ticket.id, matchedBy: match.matchedBy } };
  }

  if (sender.kind === "none") {
    if (!forward) return { kind: "unassigned", reason: sender.reason };
    return { kind: "unassigned", reason: `${sender.reason} Weitergeleitet von ${forward.staff.name}; der ursprüngliche Absender wurde nicht übernommen: ${forwardBlocker}`, forwardOrigin: forward };
  }
  return { kind: "accept", target: { kind: "newTicket", organizationId: sender.organizationId, author: authorFromSender(sender, mail.from), trusted: true } };
}

/** Warum der ursprüngliche Absender einer Weiterleitung nicht übernommen wird – `null`: Er wird übernommen. */
async function staffForwardBlocker(db: Db, mailbox: Mailbox, forward: ForwardOrigin): Promise<string | null> {
  if (!forward.verified) return `${forward.verification}.`;
  if (!forward.from) return `Im Kopf der weitergeleiteten Nachricht steht keine gültige Absenderadresse („${forward.fromText.slice(0, 100)}“).`;
  if (forward.from.address === mailbox.address) return "Die weitergeleitete Nachricht stammt vom Support-Postfach selbst.";
  if ((await db.user.count({ where: { email: { equals: forward.from.address, mode: "insensitive" } } })) > 0) return "Die weitergeleitete Nachricht stammt von einem Mitarbeiter.";
  return null;
}

async function scopeOfUser(db: Db, userId: string): Promise<OrgScope> {
  const user = await db.user.findUnique({ where: { id: userId }, select: { role: true, restrictedToOrganizations: true, organizationAccess: { select: { organizationId: true } } } });
  if (!user) return { kind: "restricted", organizationIds: [] };
  return user.role === "ADMIN" || !user.restrictedToOrganizations ? { kind: "all" } : { kind: "restricted", organizationIds: user.organizationAccess.map((a) => a.organizationId) };
}

/**
 * Weiterleitung eines Mitarbeiters mit bestätigtem Absender: Zuordnung, als hätte der ursprüngliche Absender selbst
 * geschrieben – über die Stammdaten (Ansprechpartner, Kundendomain). Nennt der Betreff die Kennung eines Tickets,
 * zu dem der Mitarbeiter Zugriff hat:
 *  - Absender gehört zum Kunden des Tickets → Kundennachricht im Ticket (geschlossen: Folgeticket);
 *  - sonst → interne Notiz des Mitarbeiters im Ticket (nicht bei geschlossenen Tickets; dann wie ohne Kennung).
 * Antwortbezug und Exchange-Unterhaltung zählen nicht – sie gehören zum Verlauf des Mitarbeiters, nicht des Kunden.
 * Ist der Absender keinem Kunden zugeordnet oder fehlt dem Mitarbeiter der Zugriff auf dessen Kunden: „Nicht
 * zugeordnet“ mit dem erkannten Absender als Vorschlag.
 */
async function classifyStaffForward(db: Db, mail: ParsedMail, forward: StaffForward): Promise<Classification> {
  const original = forward.from;
  const scope = await scopeOfUser(db, forward.staff.id);
  const sender = await mapSender(db, original.address);
  const author = authorFromSender(sender, original);
  for (const number of findTicketNumbers(mail.subject, env().MAIL_TICKET_TAG).slice(0, 5)) {
    const hit = await db.ticket.findFirst({ where: { number, deletedAt: null }, select: { id: true } });
    const ticket = hit ? await resolveLiveTicket(db, hit.id) : null;
    if (!ticket || !hasOrgAccess(scope, ticket.organizationId)) continue;
    const sameOrganization = sender.kind !== "none" && sender.organizationId === ticket.organizationId;
    if (sameOrganization && ticket.status !== "CLOSED") {
      return { kind: "accept", forward, target: { kind: "reply", ticketId: ticket.id, organizationId: ticket.organizationId, author, trusted: false, matchedBy: "betreff" } };
    }
    if (sameOrganization) {
      return { kind: "accept", forward, target: { kind: "newTicket", organizationId: ticket.organizationId, author, trusted: false, followUpOfTicketId: ticket.id, matchedBy: "betreff" } };
    }
    if (ticket.status !== "CLOSED") {
      return { kind: "accept", forward, target: { kind: "forwardNote", ticketId: ticket.id, organizationId: ticket.organizationId, author: null, trusted: false, matchedBy: "betreff" } };
    }
  }
  const prefix = `Von ${forward.staff.name} weitergeleitete E-Mail von ${original.address}:`;
  if (sender.kind === "none") return { kind: "unassigned", reason: `${prefix} ${sender.reason}`, forwardOrigin: forward, staffForward: true };
  if (!hasOrgAccess(scope, sender.organizationId)) {
    return { kind: "unassigned", reason: `${prefix} ${forward.staff.name} hat keinen Zugriff auf den Kunden dieses Absenders.`, forwardOrigin: forward, staffForward: true };
  }
  return { kind: "accept", forward, target: { kind: "newTicket", organizationId: sender.organizationId, author, trusted: false, matchedBy: "weiterleitung" } };
}

// ───────────────────────────── Speichern ─────────────────────────────

function fromLabel(from: MailAddress | null): string {
  if (!from) return "Unbekannter Absender";
  return from.name ? `${from.name} <${from.address}>` : from.address;
}

type RowState = {
  status: "PROCESSED" | "UNASSIGNED" | "IGNORED";
  statusReason: string | null;
  organizationId: string | null;
  ticketId: string | null;
  commentId: string | null;
  /** Eigene Nachrichten behalten keine Message-ID – sie gehört der gesendeten E-Mail (Eindeutigkeit je Postfach). */
  dropMessageId?: boolean;
  /** Antwort auf eine Weiterleitung an Dritte (gehört nicht zum Verlauf mit dem Kunden). */
  isForward?: boolean;
  hasStoredAttachments?: boolean;
  /** Weiterleitung eines Mitarbeiters: übernehmbar (`staffForward`) bzw. nur erkannt (`forwardOrigin` allein). */
  staffForward?: boolean;
  forwardOrigin?: ForwardOrigin | null;
};

/** Bereits gespeicherte Nachricht, die (erneut) verarbeitet wird, samt dem Status, den der Aufrufer gesehen hat. */
export type ExistingRow = { id: string; status: "UNASSIGNED" | "IGNORED" | "FAILED" };

/**
 * Sperrt die gespeicherte Nachricht für die Dauer der Transaktion und prüft, dass sie noch im erwarteten Zustand ist.
 * Verhindert, dass zwei Vorgänge (z. B. Wiederholung im Worker und manuelle Zuordnung) dieselbe E-Mail zweimal übernehmen.
 */
async function lockExisting(tx: Tx, existing: ExistingRow | undefined): Promise<void> {
  if (!existing) return;
  const rows = await tx.$queryRaw<{ status: string }[]>`SELECT "status"::text AS "status" FROM "MailMessage" WHERE "id" = ${existing.id} FOR UPDATE`;
  if (rows[0]?.status !== existing.status) throw new ConflictError("Die E-Mail wurde inzwischen bereits bearbeitet.");
}

/**
 * Die Message-ID ist je Postfach eindeutig (Schlüssel für Idempotenz und Thread-Zuordnung). Ist sie bereits an
 * eine andere gespeicherte Nachricht vergeben – fehlerhafte Absendersysteme verwenden dieselbe Kennung mehrfach –,
 * bleibt sie dort; die neue Nachricht wird ohne Kennung gespeichert, statt verloren zu gehen.
 */
async function claimableMessageId(db: Db, mailboxId: string, internetMessageId: string | null, ownRowId?: string): Promise<string | null> {
  if (!internetMessageId) return null;
  const taken = await db.mailMessage.findFirst({ where: { mailboxId, internetMessageId, ...(ownRowId ? { id: { not: ownRowId } } : {}) }, select: { id: true } });
  return taken ? null : internetMessageId;
}

async function saveInboundRow(db: Db, mailbox: Mailbox, mail: ParsedMail, storedHtml: string, state: RowState, existingId?: string): Promise<{ id: string }> {
  const data = {
    mailboxId: mailbox.id,
    direction: "INBOUND" as const,
    status: state.status,
    statusReason: state.statusReason?.slice(0, 500) ?? null,
    graphId: mail.graphId,
    internetMessageId: state.dropMessageId ? null : await claimableMessageId(db, mailbox.id, mail.internetMessageId, existingId),
    conversationId: mail.conversationId,
    inReplyTo: mail.inReplyTo,
    references: mail.references,
    fromAddress: mail.from?.address ?? "",
    fromName: mail.from?.name ?? null,
    toRecipients: mail.to as Prisma.InputJsonValue,
    ccRecipients: mail.cc as Prisma.InputJsonValue,
    replyToAddress: mail.replyTo?.address ?? null,
    subject: mail.subject,
    bodyHtml: storedHtml,
    bodyText: htmlToText(storedHtml).slice(0, 200_000),
    headers: summarizeHeaders(mail.headers) as Prisma.InputJsonValue,
    receivedAt: mail.receivedAt,
    hasAttachments: mail.hasAttachments || state.hasStoredAttachments === true,
    organizationId: state.organizationId,
    ticketId: state.ticketId,
    commentId: state.commentId,
    isForward: state.isForward === true,
    staffForward: state.staffForward === true,
    forwardOrigin: state.forwardOrigin ? (state.forwardOrigin as unknown as Prisma.InputJsonValue) : Prisma.DbNull,
    lastError: null,
    nextAttemptAt: null,
  };
  if (existingId) return db.mailMessage.update({ where: { id: existingId }, data, select: { id: true } });
  return db.mailMessage.create({ data, select: { id: true } });
}

/** Begrenzt das bereinigte Original („Original anzeigen“) auf die speicherbare Länge. */
/** Texte der bisherigen E-Mails eines Tickets – um zitierten von neuem Text zu unterscheiden (content.ts, replyCommentHtml). */
export async function priorMailTexts(ticketId: string, exceptId?: string): Promise<string[]> {
  const rows = await prisma.mailMessage.findMany({ where: { ticketId, ...(exceptId ? { id: { not: exceptId } } : {}) }, orderBy: { createdAt: "desc" }, take: 50, select: { bodyText: true } });
  return rows.map((r) => r.bodyText);
}

export function limitStored(sanitizedHtml: string): string {
  return limitHtml(sanitizedHtml, MAX_STORED_HTML_CHARS, "Das Original wurde gekürzt: Die E-Mail ist zu lang, um vollständig gespeichert zu werden. Die vollständige Nachricht liegt im Postfach.");
}

function storedOriginal(mail: ParsedMail): string {
  return limitStored(renderMailBody(mail.body));
}

async function notifyUnassigned(db: Db, mailMessageId: string, title: string, mail: { from: MailAddress | null; subject: string }, excludeUserId?: string | null): Promise<void> {
  for (const userId of await usersWithFullAccess(db)) {
    if (userId === excludeUserId) continue;
    await notify(db, { userId, type: "MAIL_UNASSIGNED", title, body: `${fromLabel(mail.from)}: ${mail.subject || "(Kein Betreff)"}`, mailMessageId, dedupeKey: `mail-unassigned:${mailMessageId}:${userId}` });
  }
}

/** Speichert eine Nachricht ohne Ticket: aussortiert (IGNORED) oder zur manuellen Zuordnung (UNASSIGNED). Anhänge bleiben im Postfach. */
async function storeWithoutTicket(
  deps: InboundDeps,
  mail: ParsedMail,
  status: "UNASSIGNED" | "IGNORED",
  reason: string,
  options: { existing?: ExistingRow; own?: boolean; forwardOrigin?: ForwardOrigin; staffForward?: boolean } = {},
): Promise<string> {
  const html = storedOriginal(mail);
  return inTransaction(prisma, async (tx) => {
    await lockExisting(tx, options.existing);
    const row = await saveInboundRow(
      tx,
      deps.mailbox,
      mail,
      html,
      { status, statusReason: reason, organizationId: null, ticketId: null, commentId: null, dropMessageId: options.own, forwardOrigin: options.forwardOrigin ?? null, staffForward: options.staffForward },
      options.existing?.id,
    );
    if (status === "UNASSIGNED") await notifyUnassigned(tx, row.id, "E-Mail ohne Kundenzuordnung", mail, deps.ctx.user?.id);
    return row.id;
  });
}

/** Unzustellbarkeitsbericht: gesendete E-Mail als fehlgeschlagen markieren, interne Notiz am Ticket, Verfasser und Bearbeiter benachrichtigen. */
async function handleBounce(deps: InboundDeps, mail: ParsedMail, outboundId: string, existing?: ExistingRow): Promise<{ mailMessageId: string; ticketId: string }> {
  const html = storedOriginal(mail);
  const excerpt = [mail.subject, htmlToText(html).replace(/\s+/g, " ").slice(0, 300)].filter(Boolean).join(" – ");
  return inTransaction(prisma, async (tx) => {
    await lockExisting(tx, existing);
    const outbound = await tx.mailMessage.findUniqueOrThrow({
      where: { id: outboundId },
      select: { id: true, status: true, subject: true, toRecipients: true, ccRecipients: true, organizationId: true, comment: { select: { authorUserId: true } }, ticket: { select: { id: true, number: true, subject: true, organizationId: true, assigneeId: true } } },
    });
    const ticket = outbound.ticket!;
    const reason = `Unzustellbar: ${excerpt}`.slice(0, 500);
    // Läuft gerade ein erneuter Versand (QUEUED/SENDING), bleibt dessen Status unberührt – der Bericht betrifft den früheren Versuch.
    if (outbound.status === "SENT" || outbound.status === "FAILED") {
      await tx.mailMessage.update({ where: { id: outbound.id }, data: { status: "FAILED", statusReason: reason, lastError: reason, nextAttemptAt: null } });
    }
    const recipients = [...parseStoredRecipients(outbound.toRecipients), ...parseStoredRecipients(outbound.ccRecipients)].map((r) => r.address).join(", ");
    const note = await addSystemNote(tx, ticket, `Zur E-Mail „${outbound.subject}“ (Empfänger: ${recipients}) ist ein Unzustellbarkeitsbericht eingegangen: ${excerpt}`, deps.now);
    const row = await saveInboundRow(tx, deps.mailbox, mail, html, { status: "IGNORED", statusReason: "Unzustellbarkeitsbericht zu einer gesendeten E-Mail", organizationId: ticket.organizationId, ticketId: ticket.id, commentId: note.commentId }, existing?.id);
    await audit(tx, deps.ctx, { action: "mail.delivery_failed", entityType: "mail_message", entityId: outbound.id, organizationId: ticket.organizationId, ticketId: ticket.id, metadata: { subject: outbound.subject, recipients, report: mail.subject } });

    const allowed = new Set(await usersWithOrganizationAccess(tx, ticket.organizationId));
    for (const userId of new Set([outbound.comment?.authorUserId, ticket.assigneeId])) {
      if (!userId || !allowed.has(userId)) continue;
      await notify(tx, { userId, type: "MAIL_DELIVERY_FAILED", title: "E-Mail konnte nicht zugestellt werden", body: reason, ticketId: ticket.id, dedupeKey: `mail-bounce:${row.id}:${userId}` });
    }
    return { mailMessageId: row.id, ticketId: ticket.id };
  });
}

// ───────────────────────────── Anhänge ─────────────────────────────

type PreparedAttachments = { files: StoredFile[]; notes: string[]; cidUrls: Map<string, string> };

function attachmentLabel(name: string): string {
  const clean = sanitizeFileName(name).slice(0, 80);
  return name.trim() ? `Anhang „${clean}“` : "Ein Anhang ohne Namen";
}

/**
 * Lädt die Anhänge einer Nachricht und legt sie in der Dateiablage ab (noch ohne Datenbankzeilen).
 * Nicht übernommene Anhänge – zu groß, nicht unterstützt, nicht ladbar – führen zu einem sichtbaren Hinweis
 * in der Nachricht, nie zum Scheitern der ganzen E-Mail.
 */
async function prepareAttachments(client: GraphMailClient, mail: ParsedMail, target: { organizationId: string; ticketId: string | null }): Promise<PreparedAttachments> {
  const result: PreparedAttachments = { files: [], notes: [], cidUrls: new Map() };
  const referenced = referencedContentIds(mail.body);
  if (!mail.graphId || (!mail.hasAttachments && referenced.size === 0)) return result;
  const maxMb = env().MAX_UPLOAD_MB;
  const maxBytes = maxMb * 1024 * 1024;
  const infos = await client.listAttachments(mail.graphId);
  try {
    for (const [index, info] of infos.entries()) {
      if (index >= MAX_ATTACHMENTS_PER_MAIL) {
        result.notes.push(`Die E-Mail enthält ${infos.length} Anhänge; übernommen wurden nur die ersten ${MAX_ATTACHMENTS_PER_MAIL}. Die übrigen liegen im Postfach.`);
        break;
      }
      const label = attachmentLabel(info.name);
      if (info.kind === "item") {
        result.notes.push(`${label} wurde nicht übernommen: Angehängte Outlook-Elemente (z. B. weitergeleitete E-Mails oder Termine) werden nicht unterstützt.`);
        continue;
      }
      if (info.kind === "reference") {
        result.notes.push(`${label} wurde nicht übernommen: Verknüpfungen zu Cloud-Dateien werden nicht unterstützt.`);
        continue;
      }
      const tooLarge = (bytes: number | null) => `${label}${bytes ? ` (${formatMegabytes(bytes)})` : ""} wurde nicht übernommen: größer als das Limit von ${maxMb} MB.`;
      if (info.size > maxBytes) {
        result.notes.push(tooLarge(info.size));
        continue;
      }
      let data: Buffer;
      let contentId: string | null = null;
      try {
        // Für eingebettete Bilder wird die Content-ID gebraucht; sie steht nur in der JSON-Darstellung.
        if (info.isInline || (referenced.size > 0 && /^image\//i.test(info.contentType ?? ""))) {
          ({ data, contentId } = await client.getFileAttachment(mail.graphId, info.id, maxBytes));
        } else {
          data = await client.downloadAttachment(mail.graphId, info.id, maxBytes);
        }
      } catch (err) {
        if (err instanceof GraphError && err.kind === "too_large") result.notes.push(tooLarge(null));
        else {
          logger.warn({ err: err instanceof Error ? err.message : String(err), graphId: mail.graphId }, "Anhang konnte nicht geladen werden");
          result.notes.push(`${label} wurde nicht übernommen: Die Datei konnte nicht aus dem Postfach geladen werden.`);
        }
        continue;
      }
      if (data.length === 0) {
        result.notes.push(`${label} wurde nicht übernommen: Die Datei ist leer.`);
        continue;
      }
      const file = await storeInboundFile({ organizationId: target.organizationId, ticketId: target.ticketId, fileName: info.name.trim() || (contentId ? "bild" : "anhang"), data });
      result.files.push(file);
      // Eingebettet angezeigt werden nur Rasterbilder (Typ aus dem Inhalt ermittelt), auf die der Text tatsächlich verweist.
      const cid = contentId ? normalizeContentId(contentId) : null;
      if (cid && referenced.has(cid) && INLINE_MIME_TYPES.has(file.mimeType)) result.cidUrls.set(cid, inlineAttachmentUrl(file.id));
    }
  } catch (err) {
    await discardStoredFiles(result.files);
    throw err;
  }
  return result;
}

// ───────────────────────────── Übernahme in ein Ticket ─────────────────────────────

export type InboundDeps = { mailbox: Mailbox; ctx: Ctx; now: Date; client: GraphMailClient | null };

export type AcceptResult = { mailMessageId: string; ticketId: string; ticketNumber: number; commentId: string; createdTicket: boolean };

/**
 * Übernimmt eine E-Mail als neues Ticket oder als Kundennachricht eines bestehenden Tickets – über dieselben
 * Services wie die manuelle Erfassung (Statusregeln, SLA, Suchindex, Audit, Ereignisse).
 * `beforeWrite` läuft zu Beginn derselben Transaktion (manuelle Zuordnung: Sperren, Domain ergänzen).
 *
 * `forward`: von einem Mitarbeiter weitergeleitete E-Mail (siehe `forwarded.ts`). Dann ist die erste Nachricht der
 * Text des ursprünglichen Absenders (als Kundennachricht seines Ansprechpartners), der eigene Text des Mitarbeiters
 * eine interne Notiz von ihm; Anhänge gehören zur Kundennachricht. Angelegt wird – bei der automatischen Zuordnung –
 * im Namen des Mitarbeiters; CC-Empfänger werden nicht übernommen, eine Eingangsbestätigung nur, wenn ein Administrator
 * sie für Weiterleitungen eingeschaltet hat.
 */
export async function acceptMail(
  deps: InboundDeps,
  mail: ParsedMail,
  target: AcceptTarget,
  options: {
    existing?: ExistingRow;
    extraNotes?: string[];
    beforeWrite?: (tx: Tx) => Promise<void>;
    afterWrite?: (tx: Tx, result: AcceptResult) => Promise<void>;
    /** Eingangsbestätigung an den Absender, falls ein neues Ticket entsteht (nur bei automatischer Zuordnung). */
    acknowledge?: boolean;
    /** Weiterleitung eines Mitarbeiters: dem ursprünglichen Absender zuordnen. */
    forward?: StaffForward;
  } = {},
): Promise<AcceptResult> {
  if (!mail.from) throw new AppError("validation", "Die E-Mail hat keine gültige Absenderadresse.");
  const forward = options.forward ?? null;
  // Verfasser der Nachricht: bei einer Weiterleitung der ursprüngliche Absender.
  const from = forward?.from ?? mail.from;
  if (target.kind === "forwardNote" && !forward) throw new AppError("validation", "Interne Notizen aus E-Mails gibt es nur für Weiterleitungen von Mitarbeitern.");
  // Automatische Zuordnung einer Weiterleitung: im Namen des Mitarbeiters (Ticket „erstellt von“, Audit). Ordnet ein
  // Mitarbeiter von Hand zu, handelt er selbst.
  const ctx = forward && deps.ctx.actorType !== "USER" ? ((await ctxForUser(forward.staff.id)) ?? deps.ctx) : deps.ctx;
  const prepared: PreparedAttachments = deps.client
    ? await prepareAttachments(deps.client, mail, { organizationId: target.organizationId, ticketId: target.kind === "newTicket" ? null : target.ticketId })
    : { files: [], notes: [], cidUrls: new Map() };

  try {
    const resolveCid = (cid: string) => prepared.cidUrls.get(cid) ?? null;
    const fullHtml = renderMailBody(mail.body, resolveCid);
    const uniqueHtml = mail.uniqueBody ? renderMailBody(mail.uniqueBody, resolveCid) : null;
    // Weiterleitung: Text des ursprünglichen Absenders und eigener Text des Mitarbeiters getrennt.
    const split = forward && target.kind !== "forwardNote" ? parseForwardedHtml(fullHtml) : null;
    if (forward && target.kind !== "forwardNote" && !split) logger.warn({ graphId: mail.graphId }, "Weiterleitung ließ sich beim Übernehmen nicht mehr aufteilen; die ganze E-Mail wird Kundennachricht");
    // Antworten: nur der neue Teil (ohne zitierten Verlauf). Neue Tickets: die ganze Nachricht – sie ist der einzige Kontext.
    // Hat der Absender farbig in den zitierten Text hineingeschrieben, bleibt die ganze E-Mail – sonst fehlten seine Antworten.
    let commentHtml = split ? split.originalHtml : forward || target.kind === "newTicket" ? fullHtml : replyCommentHtml(fullHtml, uniqueHtml, await priorMailTexts(target.ticketId, options.existing?.id));
    commentHtml = limitHtml(commentHtml, MAX_COMMENT_HTML_CHARS, "Die Nachricht wurde gekürzt: Die E-Mail ist sehr lang. Das vollständige Original finden Sie über „Original anzeigen“.");
    if (isBlankHtml(commentHtml)) commentHtml = `${noteHtml("(Die E-Mail enthält keinen Text.)")}${commentHtml}`;
    for (const note of [...prepared.notes, ...(options.extraNotes ?? [])]) commentHtml += noteHtml(note);
    const coverHtml = split && !isBlankHtml(split.coverHtml) ? limitHtml(split.coverHtml, MAX_COMMENT_HTML_CHARS, "Der Text wurde gekürzt.") : null;
    const storedHtml = limitStored(fullHtml);

    const result = await inTransaction(prisma, async (tx) => {
      await lockExisting(tx, options.existing);
      await options.beforeWrite?.(tx);

      let contactId: string | null = null;
      if (target.author && "contactId" in target.author) contactId = target.author.contactId;
      else if (target.author) contactId = await createContactFromMail(tx, ctx, target.organizationId, from, target.author.create, forward ? "E-Mail (weitergeleitet)" : "E-Mail");

      // CC-Empfänger werden nur von Absendern übernommen, die zum Kunden des Tickets gehören – nie aus Weiterleitungen
      // (die Empfänger sind dann die des Mitarbeiters).
      const cc = target.trusted && !forward ? uniqueAddresses([...mail.to, ...mail.cc].map((a) => a.address), [deps.mailbox.address, from.address], MAX_TICKET_CC_EMAILS) : [];

      let ticket: { id: string; number: number; assigneeId: string | null };
      let commentId: string;
      const newTicketSubject = ticketSubjectFromMail(forward?.subject ?? mail.subject, env().MAIL_TICKET_TAG);
      if (target.kind === "newTicket") {
        const created = await createTicket(
          ctx,
          createTicketSchema.parse({
            subject: newTicketSubject,
            descriptionHtml: commentHtml,
            organizationId: target.organizationId,
            contactId,
            channel: "EMAIL",
            followUpOfTicketId: target.followUpOfTicketId,
          }),
          deps.now,
          { db: tx, fromCustomer: true, ccEmails: cc },
        );
        ticket = { id: created.id, number: created.number, assigneeId: null };
        commentId = created.firstCommentId;
      } else if (target.kind === "forwardReply") {
        const added = await addInboundForwardReply(tx, ctx, target.ticketId, { bodyHtml: commentHtml, attachmentCount: prepared.files.length }, deps.now);
        ticket = added.ticket;
        commentId = added.commentId;
      } else if (target.kind === "forwardNote") {
        // Die ganze Weiterleitung als interne Notiz des Mitarbeiters (Kennung eines Tickets eines anderen Kunden).
        const added = await addInboundStaffNote(tx, ctx, target.ticketId, { bodyHtml: commentHtml, authorUserId: forward!.staff.id, attachmentCount: prepared.files.length }, deps.now);
        ticket = added.ticket;
        commentId = added.commentId;
      } else {
        const added = await addInboundCustomerMessage(tx, ctx, target.ticketId, { bodyHtml: commentHtml, authorContactId: contactId, attachmentCount: prepared.files.length, addCcEmails: cc }, deps.now);
        ticket = added.ticket;
        commentId = added.commentId;
      }
      await attachStoredFiles(tx, { organizationId: target.organizationId, ticketId: ticket.id, commentId }, prepared.files);
      // Eigener Text des Mitarbeiters über der weitergeleiteten Nachricht: interne Notiz von ihm, direkt danach.
      let nextAt = deps.now;
      if (forward && coverHtml) {
        nextAt = new Date(deps.now.getTime() + 1);
        await addInboundStaffNote(tx, ctx, ticket.id, { bodyHtml: coverHtml, authorUserId: forward.staff.id, attachmentCount: 0 }, nextAt);
      }

      const row = await saveInboundRow(
        tx,
        deps.mailbox,
        mail,
        storedHtml,
        {
          status: "PROCESSED",
          statusReason: null,
          organizationId: target.organizationId,
          ticketId: ticket.id,
          commentId,
          hasStoredAttachments: prepared.files.length > 0,
          isForward: target.kind === "forwardReply",
          staffForward: Boolean(forward),
          forwardOrigin: forward,
        },
        options.existing?.id,
      );
      // Meldungen „E-Mail ohne Kundenzuordnung“ zu dieser Nachricht sind damit erledigt.
      await tx.notification.updateMany({ where: { mailMessageId: row.id, readAt: null }, data: { readAt: deps.now } });
      const resultLabel =
        target.kind === "reply" ? "Antwort" : target.kind === "forwardReply" ? "Antwort auf Weiterleitung" : target.kind === "forwardNote" ? "Interne Notiz" : target.followUpOfTicketId ? "Folgeticket" : "Neues Ticket";
      await audit(tx, ctx, {
        action: "mail.receive",
        entityType: "mail_message",
        entityId: row.id,
        organizationId: target.organizationId,
        ticketId: ticket.id,
        metadata: {
          from: from.address,
          result: resultLabel,
          matchedBy: target.matchedBy ?? null,
          attachments: prepared.files.length,
          ...(forward ? { forwardedBy: mail.from!.address } : {}),
        },
      });
      if (forward) {
        // Übernahme einer Weiterleitung: wer weitergeleitet hat, wessen E-Mail es war, wie der Absender bestätigt wurde.
        await audit(tx, ctx, {
          action: "mail.forward_import",
          entityType: "mail_message",
          entityId: row.id,
          organizationId: target.organizationId,
          ticketId: ticket.id,
          metadata: {
            staff: forward.staff.email,
            originalFrom: forward.from.address,
            originalName: forward.from.name ?? null,
            originalSentAt: forward.sentAt,
            originalSubject: forward.subject,
            verification: forward.verification,
            result: resultLabel,
            coverNote: Boolean(coverHtml),
          },
        });
      }
      // Eingangsbestätigung nur an Absender, die als Ansprechpartner des Kunden feststehen (nicht z. B. an einen
      // fremden Absender, dessen Antwort auf ein geschlossenes Ticket ein Folgeticket ausgelöst hat). Bei
      // Weiterleitungen nur, wenn ein Administrator das eingeschaltet hat – und an den ursprünglichen Absender.
      const acknowledgeForward = forward ? ((await tx.mailbox.findUnique({ where: { id: deps.mailbox.id }, select: { acknowledgeStaffForwards: true } }))?.acknowledgeStaffForwards ?? false) : true;
      if (options.acknowledge && target.kind === "newTicket" && contactId && acknowledgeForward) {
        await queueAcknowledgement(tx, ctx, {
          mailboxId: deps.mailbox.id,
          ticket: { id: ticket.id, number: ticket.number, subject: newTicketSubject, organizationId: target.organizationId },
          contactId,
          to: from.address,
          now: nextAt,
        });
      }

      // Benachrichtigungen: neues Ticket → alle mit Zugriff auf den Kunden; Antwort (auch eines Weiterleitungsempfängers)
      // → Bearbeiter, sonst dieselbe Gruppe. Eine Weiterleitung als interne Notiz meldet nichts (wie jede interne Notiz).
      if (target.kind !== "forwardNote") {
        const withAccess = await usersWithOrganizationAccess(tx, target.organizationId);
        const isReply = target.kind !== "newTicket";
        const recipients = isReply && ticket.assigneeId && withAccess.includes(ticket.assigneeId) ? [ticket.assigneeId] : withAccess;
        const forwardName = target.kind === "forwardReply" ? (await forwardTargetNames(tx, [from.address])).get(from.address) : undefined;
        for (const userId of recipients) {
          // Wer die E-Mail selbst zugeordnet bzw. weitergeleitet hat, braucht keine Meldung.
          if (userId === ctx.user?.id || userId === deps.ctx.user?.id || userId === forward?.staff.id) continue;
          await notify(tx, {
            userId,
            type: target.kind === "forwardReply" ? "FORWARD_REPLY" : isReply ? "CUSTOMER_REPLY" : "TICKET_CREATED_BY_EMAIL",
            title: target.kind === "forwardReply" ? "Antwort auf Weiterleitung per E-Mail" : isReply ? "Neue Kundenantwort per E-Mail" : "Neues Ticket per E-Mail",
            body: forwardName ? `Von ${forwardName} (${from.address})` : forward ? `Von ${fromLabel(from)} (weitergeleitet von ${forward.staff.name})` : `Von ${fromLabel(from)}`,
            ticketId: ticket.id,
            dedupeKey: `mail-${target.kind === "forwardReply" ? "forward-reply" : isReply ? "reply" : "new"}:${row.id}:${userId}`,
          });
        }
      }
      const accepted: AcceptResult = { mailMessageId: row.id, ticketId: ticket.id, ticketNumber: ticket.number, commentId, createdTicket: target.kind === "newTicket" };
      await options.afterWrite?.(tx, accepted);
      return accepted;
    });

    if (deps.client && mail.graphId) {
      // Nur ein Hinweis für Menschen, die das Postfach in Outlook öffnen – ein Fehlschlag ist unkritisch.
      await deps.client.markRead(mail.graphId).catch((err: unknown) => logger.warn({ err: err instanceof Error ? err.message : String(err), graphId: mail.graphId }, "E-Mail konnte nicht als gelesen markiert werden"));
    }
    return result;
  } catch (err) {
    await discardStoredFiles(prepared.files);
    throw err;
  }
}

export type ProcessResult = { outcome: "ticket" | "reply" | "forward_reply" | "unassigned" | "ignored" | "bounce"; mailMessageId: string; ticketId: string | null; ticketNumber: number | null };

/** Klassifiziert eine eingelesene Nachricht und führt das Ergebnis aus. */
export async function processParsedMail(deps: InboundDeps, mail: ParsedMail, options: { existing?: ExistingRow; force?: boolean; extraNotes?: string[] } = {}): Promise<ProcessResult> {
  const decision = await classify(prisma, deps.mailbox, mail, { force: options.force });
  switch (decision.kind) {
    case "ignore":
      return { outcome: "ignored", mailMessageId: await storeWithoutTicket(deps, mail, "IGNORED", decision.reason, { existing: options.existing, own: decision.own }), ticketId: null, ticketNumber: null };
    case "unassigned":
      return {
        outcome: "unassigned",
        mailMessageId: await storeWithoutTicket(deps, mail, "UNASSIGNED", decision.reason, { existing: options.existing, forwardOrigin: decision.forwardOrigin, staffForward: decision.staffForward }),
        ticketId: null,
        ticketNumber: null,
      };
    case "bounce": {
      const bounce = await handleBounce(deps, mail, decision.outboundId, options.existing);
      return { outcome: "bounce", mailMessageId: bounce.mailMessageId, ticketId: bounce.ticketId, ticketNumber: null };
    }
    case "accept": {
      // Eingangsbestätigung nur bei regulärer Klassifikation – nicht, wenn ein Mitarbeiter eine aussortierte
      // (womöglich automatische) Nachricht ausdrücklich erneut verarbeiten lässt.
      const accepted = await acceptMail(deps, mail, decision.target, { existing: options.existing, extraNotes: options.extraNotes, acknowledge: !options.force, forward: decision.forward });
      return { outcome: accepted.createdTicket ? "ticket" : decision.target.kind === "forwardReply" ? "forward_reply" : "reply", mailMessageId: accepted.mailMessageId, ticketId: accepted.ticketId, ticketNumber: accepted.ticketNumber };
    }
  }
}

/** Lädt eine Nachricht aus dem Postfach und verarbeitet sie. */
export async function processInboundMessage(deps: InboundDeps & { client: GraphMailClient }, graphId: string, options: { existing?: ExistingRow; force?: boolean; fallbackReceivedAt?: Date } = {}): Promise<ProcessResult> {
  const message = await deps.client.getMessage(graphId);
  return processParsedMail(deps, parseGraphMessage(message, options.fallbackReceivedAt ?? deps.now), options);
}

// ───────────────────────────── Bereits gespeichert? ─────────────────────────────

type StoredRef = { graphId: string | null; direction: "INBOUND" | "OUTBOUND"; fromAddress: string; receivedAt: Date | null };

/**
 * Ist eine von Graph gemeldete Nachricht bereits gespeichert?
 *  - Dieselbe unveränderliche Graph-ID: ja.
 *  - Dieselbe Message-ID unter anderer Graph-ID: ja, wenn es dieselbe Nachricht ist – die eigene gesendete E-Mail
 *    (Postfach als Empfänger) oder eine Kopie bzw. ein Wiederimport im Postfach (gleicher Absender, gleiche
 *    Eingangszeit).
 *  - Dieselbe Message-ID, aber anderer Absender oder andere Eingangszeit: nein. Manche Absendersysteme
 *    (Webformulare, Geräte) vergeben dieselbe Message-ID mehrfach; solche Nachrichten dürfen nicht verloren gehen.
 */
export function isAlreadyStored(stored: StoredRef[], item: { graphId: string; fromAddress: string | null; receivedAt: Date }): boolean {
  return stored.some((row) => {
    if (row.graphId === item.graphId) return true;
    if (row.direction === "OUTBOUND") return true;
    return row.fromAddress === (item.fromAddress ?? "") && row.receivedAt?.getTime() === item.receivedAt.getTime();
  });
}

// ───────────────────────────── Fehlschläge ─────────────────────────────

function isUniqueViolation(err: unknown): boolean {
  return (err as { code?: string } | null)?.code === "P2002";
}

/**
 * Hält eine fehlgeschlagene Nachricht fest (Status FAILED) und plant den nächsten Versuch. Nach
 * `INBOUND_MAX_ATTEMPTS` Versuchen – oder wenn die Nachricht im Postfach nicht mehr existiert – bleibt sie
 * endgültig fehlgeschlagen und die zuständigen Benutzer werden informiert.
 */
async function recordInboundFailure(
  mailbox: Mailbox,
  source: { graphId: string; internetMessageId: string | null; subject: string; from: MailAddress | null; receivedAt: Date; hasAttachments: boolean },
  err: unknown,
  now: Date,
  existing?: { id: string; attempts: number },
): Promise<void> {
  const message = describeMailError(err);
  const attempts = (existing?.attempts ?? 0) + 1;
  const final = isGraphNotFound(err) || attempts >= INBOUND_MAX_ATTEMPTS;
  const state = {
    status: "FAILED" as const,
    statusReason: (final ? `Verarbeitung endgültig fehlgeschlagen: ${message}` : `Verarbeitung fehlgeschlagen (Versuch ${attempts} von ${INBOUND_MAX_ATTEMPTS}): ${message}`).slice(0, 500),
    lastError: message.slice(0, 1000),
    attempts,
    nextAttemptAt: final ? null : new Date(now.getTime() + (INBOUND_RETRY_MINUTES[attempts - 1] ?? 120) * 60_000),
  };
  let id = existing?.id;
  if (id) {
    await prisma.mailMessage.update({ where: { id }, data: state });
  } else {
    try {
      const row = await prisma.mailMessage.create({
        data: {
          ...state,
          mailboxId: mailbox.id,
          direction: "INBOUND",
          graphId: source.graphId,
          internetMessageId: await claimableMessageId(prisma, mailbox.id, source.internetMessageId),
          fromAddress: source.from?.address ?? "",
          fromName: source.from?.name ?? null,
          subject: source.subject,
          bodyHtml: "",
          bodyText: "",
          receivedAt: source.receivedAt,
          hasAttachments: source.hasAttachments,
        },
        select: { id: true },
      });
      id = row.id;
    } catch (createError) {
      if (isUniqueViolation(createError)) return; // inzwischen auf anderem Weg gespeichert
      throw createError;
    }
  }
  if (final) await notifyUnassigned(prisma, id, "E-Mail konnte nicht verarbeitet werden", { from: source.from, subject: source.subject });
}

// ───────────────────────────── Synchronisation ─────────────────────────────

export type MailSyncCounts = { fetched: number; tickets: number; replies: number; forwardReplies: number; unassigned: number; ignored: number; bounces: number; failed: number; retried: number };
export type MailSyncResult = { state: "disabled" | "locked" | "inactive" | "ok" | "partial" | "error"; error?: string; counts: MailSyncCounts };

const emptyCounts = (): MailSyncCounts => ({ fetched: 0, tickets: 0, replies: 0, forwardReplies: 0, unassigned: 0, ignored: 0, bounces: 0, failed: 0, retried: 0 });

function count(counts: MailSyncCounts, outcome: ProcessResult["outcome"]): void {
  if (outcome === "ticket") counts.tickets++;
  else if (outcome === "reply") counts.replies++;
  else if (outcome === "forward_reply") counts.forwardReplies++;
  else if (outcome === "unassigned") counts.unassigned++;
  else if (outcome === "bounce") counts.bounces++;
  else counts.ignored++;
}

/** `clock` liefert den Zeitpunkt je Nachricht: im Betrieb die Uhrzeit, in Tests fortlaufende Werte ab dem vorgegebenen Zeitpunkt. */
type SyncDeps = InboundDeps & { client: GraphMailClient; clock: () => Date };

/** Erneuter Versuch für fehlgeschlagene Nachrichten, deren Wartezeit abgelaufen ist. */
async function retryFailedInbound(deps: SyncDeps, counts: MailSyncCounts, deadline: number): Promise<void> {
  const due = await prisma.mailMessage.findMany({
    where: { mailboxId: deps.mailbox.id, direction: "INBOUND", status: "FAILED", graphId: { not: null }, nextAttemptAt: { lte: deps.now }, attempts: { lt: INBOUND_MAX_ATTEMPTS } },
    orderBy: [{ receivedAt: "asc" }, { id: "asc" }],
    take: 25,
  });
  for (const row of due) {
    if (Date.now() > deadline) return;
    counts.retried++;
    try {
      count(counts, (await processInboundMessage({ ...deps, now: deps.clock() }, row.graphId!, { existing: { id: row.id, status: "FAILED" }, fallbackReceivedAt: row.receivedAt ?? deps.now })).outcome);
    } catch (err) {
      if (err instanceof ConflictError) continue; // inzwischen manuell bearbeitet
      if (err instanceof GraphError && err.mailboxLevel) throw err; // kein Fehler dieser Nachricht: Lauf abbrechen
      counts.failed++;
      logger.warn({ err: describeMailError(err), mailMessageId: row.id }, "E-Mail konnte erneut nicht verarbeitet werden");
      await recordInboundFailure(deps.mailbox, { graphId: row.graphId!, internetMessageId: row.internetMessageId, subject: row.subject, from: normalizeAddress(row.fromAddress) ? { address: row.fromAddress, name: row.fromName } : null, receivedAt: row.receivedAt ?? deps.now, hasAttachments: row.hasAttachments }, err, deps.now, row);
    }
  }
}

/**
 * Holt neue Nachrichten des Posteingangs. Der Fortschritt (Fortsetzungsadresse) wird erst gespeichert, nachdem
 * alle abgeholten Nachrichten verarbeitet oder als fehlgeschlagen festgehalten sind – bricht der Lauf vorher ab,
 * beginnt der nächste an derselben Stelle und überspringt bereits bekannte Nachrichten.
 */
async function pullInbox(deps: SyncDeps, counts: MailSyncCounts, deadline: number): Promise<{ caughtUp: boolean }> {
  const { mailbox, client, now } = deps;
  const key = { mailboxId_folder: { mailboxId: mailbox.id, folder: INBOX } };
  let link = (await prisma.mailSyncState.findUnique({ where: key }))?.deltaLink ?? null;
  // Neubeginn (erster Lauf oder verworfener Stand): ab dem Start der Anbindung bzw. kurz vor der letzten vollständigen Synchronisation.
  const since = new Date(Math.max(mailbox.syncFromAt.getTime(), (mailbox.lastSyncAt?.getTime() ?? 0) - RESET_OVERLAP_MS));

  const collected = new Map<string, GraphDeltaItem>();
  let reachedLink: string | null = null;
  let roundComplete = false;
  let resetDone = false;
  for (let page = 0; page < MAX_PAGES_PER_RUN; page++) {
    let result: Awaited<ReturnType<GraphMailClient["deltaInboxPage"]>>;
    try {
      result = await client.deltaInboxPage(link, since, PAGE_SIZE);
    } catch (err) {
      if (err instanceof GraphError && err.kind === "sync_reset" && link && !resetDone) {
        logger.warn({ mailbox: mailbox.address }, "Synchronisationsstand des Postfachs verworfen; die Synchronisation beginnt neu");
        await prisma.mailSyncState.deleteMany({ where: { mailboxId: mailbox.id, folder: INBOX } });
        link = null;
        reachedLink = null;
        collected.clear();
        resetDone = true;
        page = -1;
        continue;
      }
      throw err;
    }
    for (const item of result.items) collected.set(item.id, item);
    reachedLink = result.nextLink ?? result.deltaLink;
    if (!result.nextLink) {
      roundComplete = true;
      break;
    }
    link = result.nextLink;
  }

  // Graph meldet auch Löschungen sowie Änderungen alter Nachrichten (z. B. gelesen/ungelesen): nur echte Eingänge
  // ab dem Start der Anbindung zählen. Älteste zuerst, damit Antworten nach ihren Vorgängern verarbeitet werden.
  const candidates = [...collected.values()]
    .filter((item) => !item.removed && !item.isDraft && item.receivedDateTime !== null && new Date(item.receivedDateTime).getTime() >= mailbox.syncFromAt.getTime())
    .sort((a, b) => new Date(a.receivedDateTime!).getTime() - new Date(b.receivedDateTime!).getTime());

  let consecutiveTransient = 0;
  for (const item of candidates) {
    if (Date.now() > deadline) return { caughtUp: false };
    const messageId = normalizeMessageId(item.internetMessageId);
    const receivedAt = new Date(item.receivedDateTime!);
    const from = fromGraphRecipient(item.from);
    const stored = await prisma.mailMessage.findMany({
      where: { mailboxId: mailbox.id, OR: [{ graphId: item.id }, ...(messageId ? [{ internetMessageId: messageId }] : [])] },
      select: { graphId: true, direction: true, fromAddress: true, receivedAt: true },
    });
    if (isAlreadyStored(stored, { graphId: item.id, fromAddress: from?.address ?? null, receivedAt })) continue;
    if (stored.length > 0) logger.warn({ graphId: item.id, internetMessageId: messageId }, "Message-ID wird von einer anderen Nachricht bereits verwendet; die Nachricht wird dennoch übernommen");
    counts.fetched++;
    try {
      count(counts, (await processInboundMessage({ ...deps, now: deps.clock() }, item.id, { fallbackReceivedAt: receivedAt })).outcome);
      consecutiveTransient = 0;
    } catch (err) {
      // Gleichzeitig auf anderem Weg gespeichert (z. B. manuelle Zuordnung)? Nur dann ist nichts weiter zu tun.
      if (isUniqueViolation(err) && (await prisma.mailMessage.count({ where: { mailboxId: mailbox.id, graphId: item.id } })) > 0) continue;
      // Anmeldung oder Berechtigung gestört: kein Fehler dieser Nachricht – Lauf abbrechen, Fortschritt nicht speichern.
      if (err instanceof GraphError && err.mailboxLevel) throw err;
      // Zwischen Abgleich und Abruf endgültig gelöscht: Es gibt nichts zu übernehmen.
      if (isGraphNotFound(err)) {
        counts.fetched--;
        logger.info({ graphId: item.id }, "E-Mail wurde vor der Übernahme aus dem Postfach gelöscht");
        continue;
      }
      counts.failed++;
      logger.warn({ err: describeMailError(err), graphId: item.id }, "E-Mail konnte nicht verarbeitet werden");
      // Betreff und Absender stammen aus der Delta-Abfrage und sind ebenso wenig vertrauenswürdig wie die Nachricht selbst.
      await recordInboundFailure(mailbox, { graphId: item.id, internetMessageId: messageId, subject: cleanSubject(item.subject), from, receivedAt, hasAttachments: item.hasAttachments }, err, now);
      // Mehrere vorübergehende Fehler in Folge: Graph ist gestört – Lauf abbrechen, statt jede Nachricht einzeln scheitern zu lassen.
      consecutiveTransient = err instanceof GraphError && err.transient ? consecutiveTransient + 1 : 0;
      if (consecutiveTransient >= MAX_CONSECUTIVE_TRANSIENT_FAILURES) throw err;
    }
  }

  if (reachedLink) {
    await prisma.mailSyncState.upsert({ where: key, create: { mailboxId: mailbox.id, folder: INBOX, deltaLink: reachedLink }, update: { deltaLink: reachedLink } });
  }
  return { caughtUp: roundComplete };
}

/**
 * Hintergrundjob `mail.sync`: gleicht den Posteingang des Support-Postfachs ab. Ohne konfiguriertes Postfach
 * geschieht nichts. Gleichzeitige Läufe (mehrere Worker) schließt eine Datenbanksperre aus.
 */
export async function syncMailbox(fixedNow?: Date): Promise<MailSyncResult> {
  const config = mailConfig();
  if (!config) return { state: "disabled", counts: emptyCounts() };
  const now = fixedNow ?? new Date();
  const locked = await withAdvisoryLock("mail.sync", async (): Promise<MailSyncResult> => {
    const mailbox = await ensureMailbox(prisma, now);
    if (!mailbox.isActive) return { state: "inactive", counts: emptyCounts() };
    const counts = emptyCounts();
    // Nachrichten eines Laufs erhalten aufsteigende Zeitpunkte, damit ihre Reihenfolge im Ticketverlauf eindeutig ist.
    let sequence = 0;
    const clock = () => (fixedNow ? new Date(fixedNow.getTime() + sequence++) : new Date());
    const deps: SyncDeps = { mailbox, ctx: workerCtx(), now, client: graphClient(config), clock };
    const deadline = Date.now() + RUN_BUDGET_MS;
    try {
      await retryFailedInbound(deps, counts, deadline);
      const { caughtUp } = await pullInbox(deps, counts, deadline);
      // `lastSyncAt` bedeutet: Alles bis zu diesem Zeitpunkt Eingegangene ist verarbeitet oder als fehlgeschlagen festgehalten.
      await prisma.mailbox.update({ where: { id: mailbox.id }, data: { ...(caughtUp ? { lastSyncAt: new Date() } : {}), lastSyncError: null, lastSyncErrorAt: null } });
      return { state: caughtUp ? "ok" : "partial", counts };
    } catch (err) {
      const message = describeMailError(err);
      logger.error({ err: message, mailbox: mailbox.address }, "Synchronisation des Postfachs fehlgeschlagen");
      await prisma.mailbox.update({ where: { id: mailbox.id }, data: { lastSyncError: message.slice(0, 1000), lastSyncErrorAt: new Date() } });
      return { state: "error", error: message, counts };
    }
  });
  return locked.acquired ? locked.result : { state: "locked", counts: emptyCounts() };
}
