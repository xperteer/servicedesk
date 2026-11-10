import { Prisma } from "@/generated/prisma/client";
import type { TicketPriority } from "@/generated/prisma/enums";
import type { Ctx, PortalContact } from "@/lib/context";
import { avatarUrlOf } from "@/modules/users/avatar";
import { inTransaction, prisma, type Db } from "@/lib/db";
import { env } from "@/lib/env";
import { ForbiddenError, NotFoundError, ValidationError } from "@/lib/errors";
import { portalMessageHtml, replaceInlineImages, sanitizeRichText, textToHtml } from "@/lib/html";
import { portalStatus, type PortalStatus } from "@/lib/labels";
import type { Lang } from "@/lib/language";
import { audit } from "@/modules/audit/audit";
import { attachStoredFiles, blockedUploadReason, detectMimeType, discardStoredFiles, INLINE_MIME_TYPES, storeInboundFile, type StoredFile } from "@/modules/attachments/service";
import { storage } from "@/modules/attachments/storage";
import { notify, usersWithOrganizationAccess } from "@/modules/notifications/service";
import { toPrefixTsQuery } from "@/modules/search/service";
import { addContactReply, contactTicketWhere, createTicketForContact, markSolvedByContact } from "@/modules/tickets/service";
import { createPortalSurvey, getPortalSurvey, type SurveyPublicView } from "@/modules/survey/service";
import { slaPromise } from "@/modules/tickets/sla-promise";
import { portalRemoteSessions } from "@/modules/teamviewer/service";
import { MAX_PORTAL_FILES } from "./schemas";
import { contactDisplayName } from "./session";

/**
 * Kundenportal: was ein angemeldeter Ansprechpartner sieht und tun kann.
 *
 * Sichtbar sind nur Tickets seiner Firma, die nicht im Papierkorb liegen – eigene (auch solche, in die ein eigenes Ticket
 * zusammengeführt wurde) bzw. mit „Sieht alle Tickets der Firma“ alle. Von einem Ticket sieht er nur: Nummer, Betreff,
 * Status aus Kundensicht, Eröffnung, letzte Aktivität sowie die öffentlichen Nachrichten (Kundennachrichten, öffentliche
 * Antworten, Eingangsbestätigung) mit ihren Anhängen. Nie: interne Notizen, Weiterleitungen an Dritte und deren
 * Antworten, KI-Analysen, Zeiten, Bearbeiter, Kategorie, Tags, Vertrag, SLA, interne Status. Fremde Tickets verhalten
 * sich wie nicht vorhanden (404).
 *
 * Die Filter stehen im SQL (Prisma-Bedingungen), nicht erst in der Ausgabe.
 */

type Tx = Prisma.TransactionClient;

const PAGE_SIZE = 25;

/**
 * Nachrichten, die der Kunde sehen darf: öffentlich, keine Weiterleitung, von Kunde, Mitarbeiter oder System
 * (Eingangsbestätigung). Die E-Mail der Zufriedenheitsumfrage nicht – das Portal zeigt die Umfrage selbst an.
 */
export const PORTAL_VISIBLE_COMMENT: Prisma.CommentWhereInput = { visibility: "PUBLIC", forward: null, authorType: { in: ["CONTACT", "AGENT", "SYSTEM"] }, survey: { is: null } };

function contactOf(ctx: Ctx): PortalContact {
  if (ctx.actorType !== "CONTACT" || !ctx.contact) throw new ForbiddenError();
  return ctx.contact;
}

/** Bedingung für „sichtbare Tickets“ – mit dem Kundenumfang des Kontexts als zweite Sicherung. */
export function portalTicketWhere(contact: PortalContact): Prisma.TicketWhereInput {
  return contactTicketWhere(contact);
}

// ───────────────────────────── Lesen ─────────────────────────────

export async function getPortalMe(ctx: Ctx, organizationName: string) {
  const contact = contactOf(ctx);
  return { name: contact.name, email: contact.email, organizationName, seesAllCompanyTickets: contact.seesAllCompanyTickets };
}

/** Letzte für den Kunden sichtbare Aktivität je Ticket: jüngste sichtbare Nachricht, Lösung oder Abschluss. */
async function lastActivity(db: Db, tickets: { id: string; createdAt: Date; solvedAt: Date | null; closedAt: Date | null }[]): Promise<Map<string, Date>> {
  const latest = tickets.length
    ? await db.comment.groupBy({ by: ["ticketId"], where: { ticketId: { in: tickets.map((t) => t.id) }, ...PORTAL_VISIBLE_COMMENT }, _max: { createdAt: true } })
    : [];
  const byTicket = new Map(latest.map((l) => [l.ticketId, l._max.createdAt]));
  return new Map(
    tickets.map((t) => {
      const times = [t.createdAt, byTicket.get(t.id), t.solvedAt, t.closedAt].filter((d): d is Date => d instanceof Date);
      return [t.id, new Date(Math.max(...times.map((d) => d.getTime())))];
    }),
  );
}

export async function listPortalTickets(ctx: Ctx, query: { status: "open" | "done" | "all"; q?: string; page: number }) {
  const contact = contactOf(ctx);
  const filters: Prisma.TicketWhereInput[] = [portalTicketWhere(contact), { mergedIntoId: null }];
  if (query.status === "open") filters.push({ status: { notIn: ["SOLVED", "CLOSED"] } });
  if (query.status === "done") filters.push({ status: { in: ["SOLVED", "CLOSED"] } });
  const q = query.q?.trim();
  if (q) {
    const number = /^#?(\d{1,9})$/.exec(q);
    filters.push(number ? { number: Number(number[1]) } : { subject: { contains: q, mode: "insensitive" } });
  }
  const where: Prisma.TicketWhereInput = { AND: filters };
  const [total, rows, counts] = await Promise.all([
    prisma.ticket.count({ where }),
    prisma.ticket.findMany({
      where,
      orderBy: { number: "desc" },
      skip: (query.page - 1) * PAGE_SIZE,
      take: PAGE_SIZE,
      select: { id: true, number: true, subject: true, status: true, createdAt: true, solvedAt: true, closedAt: true, contact: { select: { id: true, firstName: true, lastName: true } } },
    }),
    prisma.ticket.groupBy({ by: ["status"], where: { AND: [portalTicketWhere(contact), { mergedIntoId: null }] }, _count: { _all: true } }),
  ]);
  const activity = await lastActivity(prisma, rows);
  const countOf = (statuses: string[]) => counts.filter((c) => statuses.includes(c.status)).reduce((sum, c) => sum + c._count._all, 0);
  return {
    items: rows.map((t) => ({
      number: t.number,
      subject: t.subject,
      status: portalStatus(t.status),
      createdAt: t.createdAt,
      lastActivityAt: activity.get(t.id)!,
      /** Nur mit „Sieht alle Tickets der Firma“: wer das Ticket eröffnet hat. */
      openedBy: contact.seesAllCompanyTickets && t.contact ? (t.contact.id === contact.id ? "Sie" : contactDisplayName(t.contact)) : null,
      /** Vom angemeldeten Ansprechpartner selbst eröffnet (das Portal zeigt dann „Sie“ bzw. „You“). */
      openedByYou: contact.seesAllCompanyTickets && t.contact?.id === contact.id,
    })),
    total,
    page: query.page,
    pageSize: PAGE_SIZE,
    counts: { open: countOf(["NEW", "OPEN", "PENDING", "WAITING_THIRD_PARTY", "ON_HOLD"]), waitingForYou: countOf(["PENDING"]), done: countOf(["SOLVED", "CLOSED"]) },
  };
}
export type PortalTicketList = Awaited<ReturnType<typeof listPortalTickets>>;

export type PortalTicketDetail = {
  number: number;
  subject: string;
  status: PortalStatus;
  createdAt: Date;
  lastActivityAt: Date;
  openedBy: string | null;
  /** Vom angemeldeten Ansprechpartner selbst eröffnet. */
  openedByYou: boolean;
  requestedPriority: TicketPriority | null;
  canReply: boolean;
  canMarkSolved: boolean;
  /**
   * Antwortzeit-Versprechen, solange noch keine Antwort des Supports vorliegt: Frist der ersten Reaktion (aus der SLA,
   * Geschäftszeiten und Feiertage berücksichtigt) und die übliche Reaktionszeit in Worten. Sonst null.
   */
  expectedResponse: { dueAt: Date; firstResponse: string | null; businessHours: string | null } | null;
  /** Zufriedenheitsumfrage zu diesem Ticket (nur die des angemeldeten Ansprechpartners); null ohne Umfrage. */
  survey: SurveyPublicView | null;
  /** Offene Fernwartung (TeamViewer), die der Support im Portal freigegeben hat: Link zum Verbinden. */
  remoteSupport: { id: string; link: string; createdAt: Date }[];
  messages: {
    id: string;
    from: "customer" | "support";
    authorName: string;
    authorAvatarUrl: string | null;
    /** Die eigene Nachricht des angemeldeten Ansprechpartners. */
    own: boolean;
    bodyHtml: string;
    createdAt: Date;
    attachments: { id: string; fileName: string; mimeType: string; sizeBytes: number; inline: boolean }[];
  }[];
};

/** Antwortzeit-Versprechen: nur für offene Tickets ohne Antwort des Supports und mit Reaktionsfrist. */
function expectedResponse(t: { status: string; firstRespondedAt: Date | null; firstResponseDueAt: Date | null; priority: TicketPriority; slaPolicy: Parameters<typeof slaPromise>[0] }, language: Lang) {
  if (t.firstRespondedAt || !t.firstResponseDueAt || !["NEW", "OPEN", "PENDING", "WAITING_THIRD_PARTY", "ON_HOLD"].includes(t.status)) return null;
  const promise = slaPromise(t.slaPolicy, t.priority, language);
  return { dueAt: t.firstResponseDueAt, firstResponse: promise?.firstResponse ?? null, businessHours: promise?.businessHours ?? null };
}

/**
 * Ein Ticket mit seinem öffentlichen Verlauf. Zusammengeführte Tickets verweisen auf ihr Zielticket. `language`: Sprache
 * des Antwortzeit-Versprechens („4 Stunden“ bzw. „4 hours“).
 */
export async function getPortalTicket(ctx: Ctx, number: number, language: Lang = "DE"): Promise<PortalTicketDetail | { mergedInto: number }> {
  const contact = contactOf(ctx);
  const ticket = await prisma.ticket.findFirst({
    where: { AND: [{ number }, portalTicketWhere(contact)] },
    select: {
      id: true,
      number: true,
      subject: true,
      status: true,
      createdAt: true,
      solvedAt: true,
      closedAt: true,
      requestedPriority: true,
      priority: true,
      firstRespondedAt: true,
      firstResponseDueAt: true,
      slaPolicy: { include: { targets: true } },
      mergedInto: { select: { number: true, deletedAt: true } },
      contact: { select: { id: true, firstName: true, lastName: true } },
    },
  });
  if (!ticket) throw new NotFoundError("Ticket");
  if (ticket.mergedInto) {
    // Ziel nur nennen, wenn der Ansprechpartner es sehen darf – sonst wie nicht vorhanden.
    const target = await prisma.ticket.findFirst({ where: { AND: [{ number: ticket.mergedInto.number }, portalTicketWhere(contact)] }, select: { number: true } });
    if (!target) throw new NotFoundError("Ticket");
    return { mergedInto: target.number };
  }
  const comments = await prisma.comment.findMany({
    where: { ticketId: ticket.id, ...PORTAL_VISIBLE_COMMENT },
    orderBy: [{ createdAt: "asc" }, { id: "asc" }],
    select: {
      id: true,
      authorType: true,
      bodyHtml: true,
      createdAt: true,
      authorContactId: true,
      authorUser: { select: { id: true, name: true, avatarSha256: true } },
      authorContact: { select: { firstName: true, lastName: true } },
      mailMessages: { select: { direction: true, fromName: true, fromAddress: true }, take: 1 },
      attachments: { select: { id: true, fileName: true, mimeType: true, sizeBytes: true }, orderBy: { createdAt: "asc" } },
    },
  });
  const visibleAttachmentIds = new Set(comments.flatMap((c) => c.attachments.map((a) => a.id)));
  const activity = await lastActivity(prisma, [ticket]);
  return {
    number: ticket.number,
    subject: ticket.subject,
    status: portalStatus(ticket.status),
    createdAt: ticket.createdAt,
    lastActivityAt: activity.get(ticket.id)!,
    openedBy: ticket.contact ? (ticket.contact.id === contact.id ? "Sie" : contactDisplayName(ticket.contact)) : null,
    openedByYou: ticket.contact?.id === contact.id,
    requestedPriority: ticket.requestedPriority,
    canReply: ticket.status !== "CLOSED",
    canMarkSolved: ticket.status !== "SOLVED" && ticket.status !== "CLOSED",
    expectedResponse: expectedResponse(ticket, language),
    survey: await getPortalSurvey(ctx, ticket.number),
    remoteSupport: ticket.status === "CLOSED" ? [] : await portalRemoteSessions(ticket.id),
    messages: comments.map((c) => {
      const customer = c.authorType === "CONTACT";
      const inbound = c.mailMessages[0]?.direction === "INBOUND" ? c.mailMessages[0] : null;
      return {
        id: c.id,
        from: customer ? ("customer" as const) : ("support" as const),
        authorName: customer
          ? (c.authorContact ? contactDisplayName(c.authorContact) : (inbound?.fromName ?? inbound?.fromAddress ?? "Kunde"))
          : c.authorType === "SYSTEM"
            ? "xperteer Support"
            : (c.authorUser?.name ?? "xperteer Support"),
        /** Profilbild des Mitarbeiters (nur Support-Nachrichten); sonst null. */
        authorAvatarUrl: !customer && c.authorUser ? avatarUrlOf(c.authorUser, "/api/portal/agents") : null,
        own: customer && c.authorContactId === contact.id,
        bodyHtml: portalMessageHtml(c.bodyHtml, visibleAttachmentIds),
        createdAt: c.createdAt,
        attachments: c.attachments.map((a) => ({ ...a, inline: INLINE_MIME_TYPES.has(a.mimeType) })),
      };
    }),
  };
}

/** Anhang zum Herunterladen: nur an sichtbaren Nachrichten sichtbarer Tickets – sonst „nicht vorhanden“. */
export async function getPortalAttachment(ctx: Ctx, id: string) {
  const contact = contactOf(ctx);
  const attachment = await prisma.attachment.findFirst({
    where: { id, organizationId: contact.organizationId, comment: { is: PORTAL_VISIBLE_COMMENT }, ticket: portalTicketWhere(contact) },
  });
  if (!attachment) throw new NotFoundError("Anhang");
  return { attachment, stream: await storage().stream(attachment.storageKey) };
}

// ───────────────────────────── Schreiben ─────────────────────────────

/** Klartext des Kunden als sicheres HTML. Formulare übertragen Zeilenumbrüche als CRLF – vereinheitlicht vor der Umwandlung. */
function plainTextHtml(text: string): string {
  return textToHtml(text.replace(/\r\n?/g, "\n").trim());
}

export type UploadedFile = { name: string; data: Buffer };

/** Prüft die Dateien eines Formulars (Anzahl, leer, Größe) – die Typerkennung folgt beim Ablegen. */
export function checkPortalFiles(files: UploadedFile[]): void {
  if (files.length > MAX_PORTAL_FILES) throw new ValidationError(`Höchstens ${MAX_PORTAL_FILES} Dateien je Nachricht.`);
  const maxMb = env().MAX_UPLOAD_MB;
  let total = 0;
  for (const file of files) {
    if (file.data.length === 0) throw new ValidationError(`Die Datei „${file.name.slice(0, 100)}“ ist leer.`);
    total += file.data.length;
  }
  if (total > maxMb * 1024 * 1024) throw new ValidationError(`Die Dateien sind zusammen größer als ${maxMb} MB.`);
}

/** Lehnt Programme, Skripte und Verknüpfungen ab (nach Endung und Inhalt) – vor dem Ablegen. */
async function assertSafePortalFiles(files: UploadedFile[]): Promise<void> {
  for (const file of files) {
    const reason = blockedUploadReason(file.name, await detectMimeType(file.data));
    if (reason) throw new ValidationError(reason);
  }
}

async function storeFiles(organizationId: string, ticketId: string | null, files: UploadedFile[]): Promise<StoredFile[]> {
  await assertSafePortalFiles(files);
  const stored: StoredFile[] = [];
  try {
    for (const file of files) stored.push(await storeInboundFile({ organizationId, ticketId, fileName: file.name, data: file.data, folder: "portal" }));
  } catch (err) {
    await discardStoredFiles(stored);
    throw err;
  }
  return stored;
}

async function attachAndAudit(tx: Tx, ctx: Ctx, target: { organizationId: string; ticketId: string; commentId: string }, files: StoredFile[]): Promise<void> {
  await attachStoredFiles(tx, target, files);
  for (const f of files) {
    await audit(tx, ctx, {
      action: "attachment.upload",
      entityType: "attachment",
      entityId: f.id,
      organizationId: target.organizationId,
      ticketId: target.ticketId,
      metadata: { fileName: f.fileName, mimeType: f.mimeType, sizeBytes: f.sizeBytes, source: "portal" },
    });
  }
}

/** Mitarbeiter, die eine Meldung erhalten: bei einer Antwort der Bearbeiter (falls er Zugriff hat), sonst alle mit Zugriff auf den Kunden. */
async function recipients(tx: Tx, organizationId: string, assigneeId: string | null): Promise<string[]> {
  const withAccess = await usersWithOrganizationAccess(tx, organizationId);
  return assigneeId && withAccess.includes(assigneeId) ? [assigneeId] : withAccess;
}

export async function createPortalTicket(ctx: Ctx, input: { subject: string; description: string; priority: TicketPriority | null }, files: UploadedFile[], now = new Date()) {
  const contact = contactOf(ctx);
  checkPortalFiles(files);
  const stored = await storeFiles(contact.organizationId, null, files);
  try {
    return await inTransaction(prisma, async (tx) => {
      const created = await createTicketForContact(tx, ctx, { subject: input.subject, descriptionHtml: plainTextHtml(input.description), requestedPriority: input.priority }, now);
      await attachAndAudit(tx, ctx, { organizationId: contact.organizationId, ticketId: created.id, commentId: created.firstCommentId }, stored);
      for (const userId of await usersWithOrganizationAccess(tx, contact.organizationId)) {
        await notify(tx, { userId, type: "TICKET_CREATED_BY_PORTAL", title: "Neues Ticket im Kundenportal", body: `Von ${contact.name}: ${input.subject}`, ticketId: created.id, dedupeKey: `portal-new:${created.id}:${userId}` });
      }
      return { number: created.number };
    });
  } catch (err) {
    await discardStoredFiles(stored);
    throw err;
  }
}

export async function replyInPortal(ctx: Ctx, number: number, message: string, files: UploadedFile[], now = new Date()) {
  const contact = contactOf(ctx);
  checkPortalFiles(files);
  const stored = await storeFiles(contact.organizationId, null, files);
  try {
    return await inTransaction(prisma, async (tx) => {
      const { commentId, ticket } = await addContactReply(tx, ctx, number, { bodyHtml: plainTextHtml(message), attachmentCount: stored.length }, now);
      await attachAndAudit(tx, ctx, { organizationId: ticket.organizationId, ticketId: ticket.id, commentId }, stored);
      for (const userId of await recipients(tx, ticket.organizationId, ticket.assigneeId)) {
        await notify(tx, { userId, type: "CUSTOMER_REPLY", title: "Neue Kundenantwort im Kundenportal", body: `Von ${contact.name}`, ticketId: ticket.id, dedupeKey: `portal-reply:${commentId}:${userId}` });
      }
      return { id: commentId };
    });
  } catch (err) {
    await discardStoredFiles(stored);
    throw err;
  }
}

export async function markSolvedInPortal(ctx: Ctx, number: number, now = new Date()) {
  const contact = contactOf(ctx);
  return inTransaction(prisma, async (tx) => {
    const ticket = await markSolvedByContact(tx, ctx, number, now);
    // Zufriedenheitsumfrage direkt im Portal (ohne E-Mail), sofern eingeschaltet und der Kunde nicht ausgenommen ist.
    await createPortalSurvey(tx, ticket.id, now);
    for (const userId of await recipients(tx, ticket.organizationId, ticket.assigneeId)) {
      await notify(tx, { userId, type: "TICKET_SOLVED_BY_CUSTOMER", title: "Vom Kunden als gelöst markiert", body: `${contact.name}: ${ticket.subject}`, ticketId: ticket.id, dedupeKey: `portal-solved:${ticket.id}:${now.getTime()}:${userId}` });
    }
    return { number: ticket.number };
  });
}

// ───────────────────────────── Wissen ─────────────────────────────

/** Freigegebene Wissensartikel: allgemeine und die der eigenen Firma – nie Entwürfe oder veraltete Artikel. */
function articleWhere(contact: PortalContact): Prisma.KnowledgeArticleWhereInput {
  return { status: "RELEASED", OR: [{ organizationId: null }, { organizationId: contact.organizationId }] };
}

export async function listPortalArticles(ctx: Ctx, query: { q?: string }) {
  const contact = contactOf(ctx);
  const q = query.q?.trim();
  let rankedIds: string[] | null = null;
  if (q) {
    const prefix = toPrefixTsQuery(q);
    rankedIds = prefix
      ? (
          await prisma.$queryRaw<{ id: string }[]>(Prisma.sql`
            SELECT a."id" FROM "KnowledgeArticle" a
              JOIN "SearchDocument" d ON d."sourceType" = 'KNOWLEDGE_ARTICLE' AND d."sourceId" = a."id"
             WHERE a."status" = 'RELEASED' AND (a."organizationId" IS NULL OR a."organizationId" = ${contact.organizationId})
               AND d."tsv" @@ (websearch_to_tsquery('german', ${q}) || to_tsquery('simple', ${prefix}))
             ORDER BY ts_rank_cd(d."tsv", websearch_to_tsquery('german', ${q}) || to_tsquery('simple', ${prefix})) DESC
             LIMIT 50`)
        ).map((r) => r.id)
      : [];
  }
  const rows = await prisma.knowledgeArticle.findMany({
    where: { AND: [articleWhere(contact), ...(rankedIds ? [{ id: { in: rankedIds } }] : [])] },
    orderBy: { updatedAt: "desc" },
    take: 50,
    select: { id: true, number: true, title: true, bodyText: true, tags: true, category: true, organizationId: true, updatedAt: true },
  });
  const order = rankedIds ? new Map(rankedIds.map((id, i) => [id, i])) : null;
  if (order) rows.sort((a, b) => order.get(a.id)! - order.get(b.id)!);
  return {
    items: rows.map((a) => ({ number: a.number, title: a.title, excerpt: a.bodyText.replace(/\s+/g, " ").slice(0, 220), tags: a.tags, category: a.category, forYourCompany: a.organizationId !== null, updatedAt: a.updatedAt })),
  };
}
export type PortalArticleList = Awaited<ReturnType<typeof listPortalArticles>>;

export async function getPortalArticle(ctx: Ctx, number: number) {
  const contact = contactOf(ctx);
  const a = await prisma.knowledgeArticle.findFirst({ where: { AND: [{ number }, articleWhere(contact)] }, select: { number: true, title: true, bodyHtml: true, tags: true, category: true, organizationId: true, updatedAt: true } });
  if (!a) throw new NotFoundError("Artikel");
  // Bilder verweisen auf die Anhang-Route der Mitarbeiter – im Portal stattdessen ihr Alternativtext.
  return { number: a.number, title: a.title, bodyHtml: sanitizeRichText(replaceInlineImages(a.bodyHtml)), tags: a.tags, category: a.category, forYourCompany: a.organizationId !== null, updatedAt: a.updatedAt };
}
export type PortalArticle = Awaited<ReturnType<typeof getPortalArticle>>;
