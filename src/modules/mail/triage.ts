import type { z } from "zod";
import type { MailMessage, Prisma } from "@/generated/prisma/client";
import type { Ctx } from "@/lib/context";
import { prisma } from "@/lib/db";
import { ConflictError, ForbiddenError, MailServiceError, NotFoundError, ValidationError } from "@/lib/errors";
import { audit } from "@/modules/audit/audit";
import { assertCan, canTriageMail, hasOrgAccess, orgScopeWhere, requireUser } from "@/modules/auth/permissions";
import { logoFieldsOnDomainChange } from "@/modules/logos/service";
import { assertNotInTrash } from "@/modules/tickets/trash";
import { domainOf, isPublicMailDomain, normalizeAddress, parseStoredRecipients } from "./addresses";
import { htmlToText } from "@/lib/html";
import { limitHtml, MAX_COMMENT_HTML_CHARS, parseGraphMessage, referencedContentIds, renderMailBody, replyCommentHtml, type ParsedMail } from "./content";
import { parseStoredForwardOrigin } from "./forwarded";
import { GraphError, isGraphNotFound, type GraphMailClient } from "./graph";
import { headerMapFromSummary } from "./headers";
import { acceptMail, limitStored, priorMailTexts, processParsedMail, type AcceptTarget, type AuthorSpec, type ExistingRow, type InboundDeps, type StaffForward } from "./inbound";
import { graphClient, mailConfig } from "./mailbox";
import type { assignMailSchema, ignoreMailSchema, TriageStatus } from "./schemas";

/**
 * Manuelle Bearbeitung eingegangener E-Mails, die nicht automatisch zu einem Ticket wurden: zuordnen,
 * als irrelevant markieren, erneut verarbeiten. Solche E-Mails gehören (noch) zu keinem Kunden – bearbeiten
 * darf sie nur, wer alle Kunden sehen darf.
 */

type Tx = Prisma.TransactionClient;
type AssignInput = z.output<typeof assignMailSchema>;

function assertTriage(ctx: Ctx): void {
  requireUser(ctx);
  if (!canTriageMail(ctx)) throw new ForbiddenError("Nicht zugeordnete E-Mails dürfen nur Benutzer mit Zugriff auf alle Kunden bearbeiten.");
}

function wrapGraphError(err: unknown): never {
  if (err instanceof GraphError) throw new MailServiceError(err.message);
  throw err;
}

/** Zuordnungsliste: eingegangene E-Mails ohne Ticket im gewählten Status, neueste zuerst. */
export async function listTriageMessages(ctx: Ctx, query: { status: TriageStatus; cursor?: string; limit: number }) {
  assertTriage(ctx);
  const rows = await prisma.mailMessage.findMany({
    // Reste von E-Mails endgültig gelöschter Tickets (`purgedAt`) erscheinen nie in der Liste.
    where: { direction: "INBOUND", status: query.status, ticketId: null, purgedAt: null },
    orderBy: [{ receivedAt: "desc" }, { id: "desc" }],
    take: query.limit + 1,
    ...(query.cursor ? { cursor: { id: query.cursor }, skip: 1 } : {}),
    select: { id: true, fromAddress: true, fromName: true, subject: true, receivedAt: true, bodyText: true, hasAttachments: true, status: true, statusReason: true, attempts: true, nextAttemptAt: true, staffForward: true, forwardOrigin: true },
  });
  const page = rows.slice(0, query.limit);
  return {
    items: page.map((m) => ({
      id: m.id,
      from: { address: m.fromAddress, name: m.fromName },
      subject: m.subject,
      receivedAt: m.receivedAt,
      preview: m.bodyText.replace(/\s+/g, " ").trim().slice(0, 200),
      hasAttachments: m.hasAttachments,
      status: m.status,
      statusReason: m.statusReason,
      /** Nur bei FAILED: bisherige Verarbeitungsversuche und der nächste automatische Versuch (null = keiner mehr). */
      attempts: m.attempts,
      nextAttemptAt: m.nextAttemptAt,
      /** Von einem Mitarbeiter weitergeleitet: erkannter ursprünglicher Absender (nur bei bestätigtem Absender). */
      originalFrom: assignableForward(m)?.from ?? null,
    })),
    nextCursor: rows.length > query.limit ? (page.at(-1)?.id ?? null) : null,
  };
}
export type TriageList = Awaited<ReturnType<typeof listTriageMessages>>;

/** Weiterleitung eines Mitarbeiters, die beim Zuordnen dem ursprünglichen Absender zugeordnet wird; sonst `null`. */
function assignableForward(row: { staffForward: boolean; forwardOrigin: unknown }): StaffForward | null {
  if (!row.staffForward) return null;
  const origin = parseStoredForwardOrigin(row.forwardOrigin);
  return origin?.verified && origin.from ? { ...origin, from: origin.from, verified: true } : null;
}

/** Kunden, zu denen der Absender passen könnte – als Vorschlag für die manuelle Zuordnung. */
async function suggestOrganizations(address: string) {
  const domain = domainOf(address);
  const publicDomain = isPublicMailDomain(domain);
  const [contacts, byDomain] = await Promise.all([
    prisma.contact.findMany({
      where: { email: { equals: address, mode: "insensitive" } },
      select: { id: true, firstName: true, lastName: true, isActive: true, organization: { select: { id: true, name: true, isActive: true } } },
      take: 10,
    }),
    publicDomain ? Promise.resolve([]) : prisma.organization.findMany({ where: { domains: { has: domain } }, select: { id: true, name: true, isActive: true }, take: 10 }),
  ]);
  const organizations = [
    ...contacts.map((c) => ({ id: c.organization.id, name: c.organization.name, isActive: c.organization.isActive, match: "contact" as const, contact: { id: c.id, name: [c.firstName, c.lastName].filter(Boolean).join(" "), isActive: c.isActive } })),
    ...byDomain.filter((o) => !contacts.some((c) => c.organization.id === o.id)).map((o) => ({ id: o.id, name: o.name, isActive: o.isActive, match: "domain" as const, contact: null })),
  ];
  return { senderDomain: domain, senderDomainIsPublic: publicDomain, organizations };
}

/**
 * Einzelne E-Mail mit vollständigem (bereinigtem) Inhalt – für „Original anzeigen“ und die Zuordnung.
 * E-Mails eines Tickets sieht, wer den Kunden des Tickets sehen darf; E-Mails ohne Ticket nur, wer sie bearbeiten darf.
 * In beiden Fällen gilt sonst „nicht gefunden“.
 */
export async function getMailMessage(ctx: Ctx, id: string) {
  assertCan(ctx, "ticket.read");
  const m = await prisma.mailMessage.findUnique({
    where: { id },
    include: {
      ticket: { select: { id: true, number: true, subject: true, status: true, organization: { select: { id: true, name: true } } } },
      comment: { select: { attachments: { select: { id: true, fileName: true, mimeType: true, sizeBytes: true }, orderBy: { createdAt: "asc" } } } },
    },
  });
  if (!m || m.purgedAt) throw new NotFoundError("E-Mail");
  if (m.ticketId ? !hasOrgAccess(ctx.scope, m.organizationId ?? "") : !canTriageMail(ctx)) throw new NotFoundError("E-Mail");
  // Weiterleitung eines Mitarbeiters: Vorschläge und Zuordnung beziehen sich auf den ursprünglichen Absender.
  const origin = m.direction === "INBOUND" ? parseStoredForwardOrigin(m.forwardOrigin) : null;
  const assignable = m.direction === "INBOUND" ? assignableForward(m) : null;
  const sender = assignable?.from.address ?? normalizeAddress(m.fromAddress);
  // Weiterleitungen senden gewählte Anhänge des Tickets mit (nicht die der Nachricht selbst).
  const forwardedAttachments =
    m.isForward && m.direction === "OUTBOUND" && m.ticketId && m.forwardAttachmentIds.length
      ? await prisma.attachment.findMany({ where: { id: { in: m.forwardAttachmentIds }, ticketId: m.ticketId }, select: { id: true, fileName: true, mimeType: true, sizeBytes: true } })
      : null;
  return {
    id: m.id,
    direction: m.direction,
    /** Ausgang: automatische Eingangsbestätigung statt Antwort eines Mitarbeiters. */
    acknowledgement: m.isAcknowledgement,
    /** Ausgang: Zufriedenheitsumfrage nach dem Lösen (die Links enthalten hier nur einen Platzhalter, nie das Token). */
    survey: m.isSurvey,
    /** Weiterleitung an Dritte bzw. Antwort eines Weiterleitungsempfängers (gehört nicht zum Verlauf mit dem Kunden). */
    forward: m.isForward,
    status: m.status,
    statusReason: m.statusReason,
    subject: m.subject,
    from: { address: m.fromAddress, name: m.fromName },
    to: parseStoredRecipients(m.toRecipients),
    cc: parseStoredRecipients(m.ccRecipients),
    replyTo: m.replyToAddress,
    receivedAt: m.receivedAt,
    sentAt: m.sentAt,
    /** Bereinigtes HTML ohne entfernte Inhalte; eingebettete Bilder verweisen auf gespeicherte Anhänge. */
    bodyHtml: m.bodyHtml,
    hasAttachments: m.hasAttachments,
    /** Anhänge der zugehörigen Ticketnachricht (leer, solange die E-Mail keinem Ticket zugeordnet ist). */
    attachments: forwardedAttachments ? m.forwardAttachmentIds.flatMap((aid) => forwardedAttachments.filter((a) => a.id === aid)) : (m.comment?.attachments ?? []),
    /** Auswahl der Kopfzeilen (Kleinbuchstaben), z. B. `auto-submitted`, `return-path`, `message-id`. */
    headers: (m.headers ?? {}) as Record<string, string>,
    internetMessageId: m.internetMessageId,
    attempts: m.attempts,
    lastError: m.lastError,
    nextAttemptAt: m.nextAttemptAt,
    ticket: m.ticket ? { id: m.ticket.id, number: m.ticket.number, subject: m.ticket.subject, status: m.ticket.status, organization: m.ticket.organization } : null,
    commentId: m.commentId,
    /**
     * Eingang: von einem Mitarbeiter weitergeleitete E-Mail. `assignable`: Der Absender (Mitarbeiter) ist bestätigt –
     * Zuordnung und Vorschläge gelten dem ursprünglichen Absender `from`. Sonst nur ein Hinweis (`verification` nennt den
     * Grund); zugeordnet wird dann wie jede andere E-Mail. `null`, wenn keine Weiterleitung erkannt wurde.
     */
    forwardOrigin: origin
      ? { staffName: origin.staff.name, staffEmail: origin.staff.email, from: origin.from, fromText: origin.fromText, sentAt: origin.sentAt, subject: origin.subject, verified: origin.verified, verification: origin.verification, assignable: assignable !== null }
      : null,
    /** Nur für eingegangene E-Mails ohne Ticket: mögliche Kunden und Hinweise zur Absenderdomain (bei Weiterleitungen: des ursprünglichen Absenders). */
    suggestions: m.direction === "INBOUND" && !m.ticketId && sender ? await suggestOrganizations(sender) : null,
  };
}
export type MailMessageDetail = Awaited<ReturnType<typeof getMailMessage>>;

// ───────────────────────────── Zuordnen ─────────────────────────────

function parsedFromRow(row: MailMessage): ParsedMail {
  const address = normalizeAddress(row.fromAddress);
  return {
    graphId: row.graphId,
    internetMessageId: row.internetMessageId,
    conversationId: row.conversationId,
    inReplyTo: row.inReplyTo,
    references: row.references,
    from: address ? { address, name: row.fromName } : null,
    to: parseStoredRecipients(row.toRecipients),
    cc: parseStoredRecipients(row.ccRecipients),
    replyTo: normalizeAddress(row.replyToAddress) ? { address: normalizeAddress(row.replyToAddress)!, name: null } : null,
    subject: row.subject,
    receivedAt: row.receivedAt ?? row.createdAt,
    hasAttachments: row.hasAttachments,
    headers: headerMapFromSummary(row.headers),
    body: { html: row.bodyHtml, text: null },
    uniqueBody: null,
  };
}

const GONE_NOTE = "Die E-Mail ist im Postfach nicht mehr vorhanden; ihre Anhänge konnten nicht geladen werden.";
const DETACHED_NOTE = "Das Postfach dieser E-Mail ist nicht (mehr) angebunden; ihre Anhänge konnten nicht geladen werden.";

/**
 * Holt die Nachricht für die Übernahme frisch aus dem Postfach (Anhänge, eingebettete Bilder). Existiert sie dort
 * nicht mehr, wird der gespeicherte Inhalt verwendet und ein Hinweis auf die fehlenden Anhänge ergänzt.
 */
async function loadForProcessing(row: MailMessage & { mailbox: { address: string } }, now: Date): Promise<{ mail: ParsedMail; client: GraphMailClient | null; notes: string[] }> {
  const config = mailConfig();
  if (!config || !row.graphId || row.mailbox.address !== config.mailbox) return { mail: parsedFromRow(row), client: null, notes: [DETACHED_NOTE] };
  const client = graphClient(config);
  try {
    return { mail: parseGraphMessage(await client.getMessage(row.graphId), row.receivedAt ?? now), client, notes: [] };
  } catch (err) {
    if (isGraphNotFound(err)) return { mail: parsedFromRow(row), client: null, notes: [GONE_NOTE] };
    return wrapGraphError(err);
  }
}

async function buildAssignTarget(ctx: Ctx, input: AssignInput, sender: string): Promise<{ target: AcceptTarget; addDomain: { organizationId: string; domain: string } | null }> {
  if ("ticketId" in input) {
    const ticket = await prisma.ticket.findFirst({
      where: { AND: [/^\d{1,9}$/.test(input.ticketId) ? { number: Number(input.ticketId) } : { id: input.ticketId }, orgScopeWhere(ctx)] },
      select: { id: true, number: true, status: true, organizationId: true, mergedIntoId: true, deletedAt: true },
    });
    if (!ticket) throw new NotFoundError("Ticket");
    assertNotInTrash(ticket);
    if (ticket.mergedIntoId) throw new ConflictError(`Ticket #${ticket.number} wurde zusammengeführt. Bitte das Zielticket wählen.`);
    if (ticket.status === "CLOSED") throw new ConflictError(`Ticket #${ticket.number} ist geschlossen. Ordnen Sie die E-Mail dem Kunden zu, um ein neues Ticket anzulegen.`);
    const contact = await prisma.contact.findFirst({ where: { organizationId: ticket.organizationId, isActive: true, email: { equals: sender, mode: "insensitive" } }, select: { id: true } });
    // CC-Empfänger der E-Mail werden nur übernommen, wenn der Absender als Ansprechpartner dieses Kunden bekannt ist.
    return { target: { kind: "reply", ticketId: ticket.id, organizationId: ticket.organizationId, author: contact ? { contactId: contact.id } : null, trusted: contact !== null, matchedBy: "manuell" }, addDomain: null };
  }

  const organization = await prisma.organization.findUnique({ where: { id: input.organizationId }, select: { id: true, name: true, isActive: true, domains: true } });
  if (!organization) throw new NotFoundError("Kunde");
  if (!organization.isActive) throw new ValidationError("Für deaktivierte Kunden können keine Tickets angelegt werden.");

  let author: AuthorSpec = null;
  if (input.contactId) {
    const contact = await prisma.contact.findFirst({ where: { id: input.contactId, organizationId: organization.id }, select: { id: true } });
    if (!contact) throw new ValidationError("Der Ansprechpartner gehört nicht zu diesem Kunden.");
    author = { contactId: contact.id };
  } else if (input.newContact) {
    assertCan(ctx, "customer.write");
    author = { create: { firstName: input.newContact.firstName ?? null, lastName: input.newContact.lastName, phone: input.newContact.phone, mobile: input.newContact.mobile, position: input.newContact.position } };
  } else {
    const contact = await prisma.contact.findFirst({ where: { organizationId: organization.id, isActive: true, email: { equals: sender, mode: "insensitive" } }, select: { id: true } });
    if (contact) author = { contactId: contact.id };
  }

  let addDomain: { organizationId: string; domain: string } | null = null;
  if (input.addDomain) {
    // Dieselbe Regel wie beim Bearbeiten eines Kunden: E-Mail-Domains wirken kundenübergreifend und setzen
    // Schreibrecht auf Kunden sowie vollen Kundenumfang voraus (letzteres verlangt die Zuordnung ohnehin).
    assertCan(ctx, "customer.write");
    const domain = domainOf(sender);
    if (isPublicMailDomain(domain)) {
      throw new ValidationError(`${domain} ist eine öffentliche E-Mail-Domain (Freemail) und kann keinem Kunden als Domain hinterlegt werden. Legen Sie stattdessen den Absender als Ansprechpartner an.`);
    }
    const other = await prisma.organization.findFirst({ where: { id: { not: organization.id }, domains: { has: domain } }, select: { name: true } });
    if (other) throw new ConflictError(`Die Domain ${domain} ist bereits beim Kunden „${other.name}“ hinterlegt.`);
    if (!organization.domains.includes(domain)) addDomain = { organizationId: organization.id, domain };
  }
  return { target: { kind: "newTicket", organizationId: organization.id, author, trusted: true, matchedBy: "manuell" }, addDomain };
}

async function addOrganizationDomain(tx: Tx, ctx: Ctx, organizationId: string, domain: string): Promise<void> {
  const before = await tx.organization.findUniqueOrThrow({ where: { id: organizationId }, select: { domains: true, logoSource: true, logoAutoFetch: true } });
  if (before.domains.includes(domain)) return;
  const domains = [...before.domains, domain];
  // Die Logosuche wird nur angefordert; der Worker erledigt sie später – die Zuordnung wartet nie auf eine Website.
  await tx.organization.update({ where: { id: organizationId }, data: { domains, ...logoFieldsOnDomainChange(before, domains) } });
  await audit(tx, ctx, { action: "organization.update", entityType: "organization", entityId: organizationId, organizationId, changes: { domains: { from: before.domains, to: domains } } });
}

/**
 * Ordnet eine nicht zugeordnete E-Mail zu: als Kundennachricht eines bestehenden Tickets oder als neues Ticket
 * eines Kunden (optional mit neuem Ansprechpartner und der Absenderdomain als Kundendomain). Die Anhänge werden
 * jetzt aus dem Postfach geholt. Der Aufruf ist wiederholbar: Eine bereits zugeordnete E-Mail liefert ihr Ticket.
 */
export async function assignMailMessage(ctx: Ctx, id: string, input: AssignInput, now = new Date()) {
  assertTriage(ctx);
  assertCan(ctx, "ticket.write");
  const row = await prisma.mailMessage.findUnique({ where: { id }, include: { mailbox: { select: { id: true, address: true } }, ticket: { select: { id: true, number: true, organizationId: true } } } });
  if (!row || row.direction !== "INBOUND" || row.purgedAt) throw new NotFoundError("E-Mail");

  if (row.status === "PROCESSED" && row.ticket && row.commentId) {
    const sameTarget = "ticketId" in input ? input.ticketId === row.ticket.id || input.ticketId === String(row.ticket.number) : input.organizationId === row.ticket.organizationId;
    if (!sameTarget) throw new ConflictError(`Die E-Mail wurde bereits dem Ticket #${row.ticket.number} zugeordnet.`);
    return { mailMessageId: row.id, ticketId: row.ticket.id, ticketNumber: row.ticket.number, commentId: row.commentId, createdTicket: false, alreadyAssigned: true };
  }
  if (row.status !== "UNASSIGNED") throw new ConflictError("Nur E-Mails im Status „Nicht zugeordnet“ lassen sich zuordnen. Aussortierte oder fehlgeschlagene E-Mails bitte zuerst erneut verarbeiten.");
  // Weiterleitung eines Mitarbeiters mit bestätigtem Absender: Es zählt der ursprüngliche Absender.
  const forward = assignableForward(row);
  const sender = forward?.from.address ?? normalizeAddress(row.fromAddress);
  if (!sender) throw new ValidationError("Die E-Mail hat keine gültige Absenderadresse und kann nicht zugeordnet werden.");

  const { target, addDomain } = await buildAssignTarget(ctx, input, sender);
  const { mail, client, notes } = await loadForProcessing(row, now);
  const mailbox = await prisma.mailbox.findUniqueOrThrow({ where: { id: row.mailboxId } });
  try {
    const accepted = await acceptMail({ mailbox, ctx, now, client }, mail, target, {
      existing: { id: row.id, status: "UNASSIGNED" },
      extraNotes: notes,
      forward: forward ?? undefined,
      beforeWrite: async (tx) => {
        if (addDomain) await addOrganizationDomain(tx, ctx, addDomain.organizationId, addDomain.domain);
      },
      afterWrite: async (tx, result) => {
        await audit(tx, ctx, {
          action: "mail.assign",
          entityType: "mail_message",
          entityId: row.id,
          organizationId: target.organizationId,
          ticketId: result.ticketId,
          metadata: { from: sender, subject: row.subject, result: result.createdTicket ? "Neues Ticket" : "Bestehendes Ticket", domainAdded: addDomain?.domain ?? null, ...(forward ? { forwardedBy: forward.staff.email } : {}) },
        });
      },
    });
    return { ...accepted, alreadyAssigned: false };
  } catch (err) {
    return wrapGraphError(err);
  }
}

// ───────────────────────────── Aussortieren und erneut verarbeiten ─────────────────────────────

/** Markiert eine nicht zugeordnete E-Mail als irrelevant (z. B. Werbung). Im Postfach bleibt sie unverändert. */
export async function ignoreMailMessage(ctx: Ctx, id: string, input: z.output<typeof ignoreMailSchema>, now = new Date()) {
  assertTriage(ctx);
  const user = requireUser(ctx);
  const row = await prisma.mailMessage.findUnique({ where: { id }, select: { id: true, direction: true, status: true, ticketId: true, fromAddress: true, subject: true, purgedAt: true } });
  if (!row || row.direction !== "INBOUND" || row.ticketId || row.purgedAt) throw new NotFoundError("E-Mail");
  if (row.status === "IGNORED") return { id: row.id, status: "IGNORED" as const };
  if (row.status !== "UNASSIGNED") throw new ConflictError("Nur E-Mails im Status „Nicht zugeordnet“ lassen sich aussortieren.");
  const statusReason = `Von ${user.name} aussortiert${input.reason ? `: ${input.reason}` : ""}`;
  await prisma.$transaction(async (tx) => {
    const updated = await tx.mailMessage.updateMany({ where: { id: row.id, status: "UNASSIGNED" }, data: { status: "IGNORED", statusReason } });
    if (updated.count === 0) throw new ConflictError("Die E-Mail wurde inzwischen bereits bearbeitet.");
    await tx.notification.updateMany({ where: { mailMessageId: row.id, readAt: null }, data: { readAt: now } });
    await audit(tx, ctx, { action: "mail.ignore", entityType: "mail_message", entityId: row.id, metadata: { from: row.fromAddress, subject: row.subject, reason: input.reason ?? null } });
  });
  return { id: row.id, status: "IGNORED" as const };
}

/**
 * Verarbeitet eine fehlgeschlagene oder aussortierte E-Mail erneut. Bei aussortierten E-Mails wird die Prüfung
 * auf automatische Nachrichten übersprungen – der Mitarbeiter verlangt ausdrücklich, sie wie eine gewöhnliche
 * E-Mail zu behandeln (Zuordnung zu Ticket oder Kunde nach den üblichen Regeln).
 */
export async function reprocessMailMessage(ctx: Ctx, id: string, now = new Date()) {
  assertTriage(ctx);
  assertCan(ctx, "ticket.write");
  const row = await prisma.mailMessage.findUnique({ where: { id }, include: { mailbox: { select: { id: true, address: true } } } });
  // Reste von E-Mails endgültig gelöschter Tickets lassen sich nie erneut verarbeiten – sonst käme das Ticket zurück.
  if (!row || row.direction !== "INBOUND" || row.ticketId || row.purgedAt) throw new NotFoundError("E-Mail");
  if (row.status !== "FAILED" && row.status !== "IGNORED") throw new ConflictError("Nur fehlgeschlagene oder aussortierte E-Mails lassen sich erneut verarbeiten.");
  const existing: ExistingRow = { id: row.id, status: row.status };

  const { mail, client, notes } = await loadForProcessing(row, now);
  if (!client && !row.bodyHtml) {
    // Fehlgeschlagen, bevor der Inhalt gespeichert werden konnte – und im Postfach nicht mehr vorhanden.
    throw new ConflictError("Die E-Mail ist im Postfach nicht mehr vorhanden und wurde nie vollständig gespeichert; sie kann nicht erneut verarbeitet werden.");
  }
  const mailbox = await prisma.mailbox.findUniqueOrThrow({ where: { id: row.mailboxId } });
  const deps: InboundDeps = { mailbox, ctx, now, client };
  let result: Awaited<ReturnType<typeof processParsedMail>>;
  try {
    result = await processParsedMail(deps, mail, { existing, force: row.status === "IGNORED", extraNotes: notes });
  } catch (err) {
    return wrapGraphError(err);
  }
  await audit(prisma, ctx, { action: "mail.reprocess", entityType: "mail_message", entityId: row.id, ticketId: result.ticketId, metadata: { from: row.fromAddress, subject: row.subject, result: result.outcome } });
  const fresh = await prisma.mailMessage.findUniqueOrThrow({ where: { id: row.id }, select: { status: true, statusReason: true } });
  return { id: row.id, status: fresh.status, statusReason: fresh.statusReason, outcome: result.outcome, ticketId: result.ticketId, ticketNumber: result.ticketNumber };
}

// ───────────────────────────── Darstellung neu laden ─────────────────────────────

const INLINE_IMAGE = /<img src="(\/api\/v1\/attachments\/[A-Za-z0-9_-]{1,64}\?inline=1)"/g;
/** Hinweise des Systems am Ende einer Nachricht (z. B. zu nicht übernommenen Anhängen) bleiben beim Neuladen stehen. */
const TRAILING_NOTES = /(?:<p><em>[^<]*<\/em><\/p>)+$/;

/**
 * Lädt die Darstellung einer bereits einem Ticket zugeordneten E-Mail neu aus dem Postfach – mit dem heutigen Stand
 * der Bereinigung (z. B. farbiger Text, Antworten im zitierten Text). Geändert werden nur das gespeicherte Original
 * und der Text der zugehörigen Nachricht im Verlauf; Zuordnung, Anhänge, Status und Fristen bleiben unberührt.
 *
 * Eingebettete Bilder: Ihre Anhänge sind bereits gespeichert. Sie werden in der Reihenfolge ihres Vorkommens wieder
 * zugeordnet; passt die Anzahl nicht, wird nichts geändert (sonst gingen Bilder verloren).
 */
export async function refreshMailMessage(ctx: Ctx, id: string, now = new Date()): Promise<{ id: string; changed: boolean; commentChanged: boolean }> {
  assertCan(ctx, "ticket.write");
  const row = await prisma.mailMessage.findFirst({ where: { id, ticket: orgScopeWhere(ctx) }, include: { mailbox: { select: { id: true, address: true } }, comment: { select: { id: true, bodyHtml: true } } } });
  if (!row || row.direction !== "INBOUND" || !row.ticketId || row.purgedAt) throw new NotFoundError("E-Mail");
  if (row.forwardOrigin) throw new ConflictError("Weitergeleitete E-Mails lassen sich nicht neu laden: Ihr Inhalt wurde bei der Übernahme aufgeteilt.");

  const { mail, client } = await loadForProcessing(row, now);
  if (!client) throw new ConflictError("Die E-Mail ist im Postfach nicht mehr vorhanden; die gespeicherte Fassung bleibt.");

  const stored = [...new Set([...row.bodyHtml.matchAll(INLINE_IMAGE)].map((m) => m[1]!))];
  const cids = [...referencedContentIds(mail.body)];
  if (stored.length > 0 && stored.length !== cids.length) throw new ConflictError("Die eingebetteten Bilder dieser E-Mail lassen sich nicht sicher wieder zuordnen; die gespeicherte Fassung bleibt.");
  const resolveCid = (cid: string) => (stored.length > 0 ? (stored[cids.indexOf(cid)] ?? null) : null);

  const fullHtml = renderMailBody(mail.body, resolveCid);
  const uniqueHtml = mail.uniqueBody ? renderMailBody(mail.uniqueBody, resolveCid) : null;
  const storedHtml = limitStored(fullHtml);
  let commentHtml: string | null = null;
  if (row.comment) {
    const body = limitHtml(replyCommentHtml(fullHtml, uniqueHtml, await priorMailTexts(row.ticketId, row.id)), MAX_COMMENT_HTML_CHARS, "Die Nachricht wurde gekürzt: Die E-Mail ist sehr lang. Das vollständige Original finden Sie über „Original anzeigen“.");
    commentHtml = body + (TRAILING_NOTES.exec(row.comment.bodyHtml)?.[0] ?? "");
  }
  const changed = storedHtml !== row.bodyHtml;
  const commentChanged = commentHtml !== null && commentHtml !== row.comment!.bodyHtml;
  if (!changed && !commentChanged) return { id: row.id, changed: false, commentChanged: false };

  await prisma.$transaction(async (tx) => {
    if (changed) await tx.mailMessage.update({ where: { id: row.id }, data: { bodyHtml: storedHtml } });
    if (commentChanged) await tx.comment.update({ where: { id: row.comment!.id }, data: { bodyHtml: commentHtml!, bodyText: htmlToText(commentHtml!) } });
    await audit(tx, ctx, { action: "mail.refresh", entityType: "mail_message", entityId: row.id, ticketId: row.ticketId, metadata: { from: row.fromAddress, subject: row.subject, commentChanged } });
  });
  return { id: row.id, changed, commentChanged };
}
