import type { z } from "zod";
import type { Prisma } from "@/generated/prisma/client";
import type { AuthorType, CommentForward, CommentVisibility, LinkType, TicketChannel, TicketPriority, TicketStatus } from "@/generated/prisma/enums";
import type { Ctx, PortalContact } from "@/lib/context";
import { inTransaction, prisma, type Db } from "@/lib/db";
import { AppError, ConflictError, ForbiddenError, NotFoundError, ValidationError } from "@/lib/errors";
import { htmlToText, sanitizeRichText } from "@/lib/html";
import { SLA_PAUSING_STATUSES } from "@/lib/labels";
import { hasUnansweredCustomerMessage } from "@/lib/ticket-list-density";
import { audit, type FieldChanges } from "@/modules/audit/audit";
import { assertCan, assertOrgAccess, hasOrgAccess, orgScopeWhere, requireUser } from "@/modules/auth/permissions";
import { currentContractWhere } from "@/modules/contracts/validity";
import { emit } from "@/modules/events/outbox";
import { logoUrlSelect, organizationLogoUrl } from "@/modules/logos/service";
import { avatarUrlOf } from "@/modules/users/avatar";
import { ownSignatureAnchor } from "@/lib/signature";
import { parseStoredRecipients } from "@/modules/mail/addresses";
import { queueOutboundMail } from "@/modules/mail/compose";
import { forwardTargetNames, queueForwardMail, type ForwardQuote } from "@/modules/mail/forward";
import { parseStoredForwardOrigin } from "@/modules/mail/forwarded";
import { indexDocument, markTicketForEmbedding, parseTicketNumber, searchTicketHits } from "@/modules/search/service";
import { recomputeBillingStatus } from "@/modules/time/billing-status";
import { buildTicketOrderBy, buildTicketWhere } from "./filters";
import { loadHolidayCalendar, withHolidays } from "./holiday-service";
import { notifyMentions } from "./mentions";
import { pauseScheduledRepliesForCustomerMessage } from "./scheduled-pause";
import { listScheduledReplies } from "./scheduled-list";
import { missingResolution, ResolutionRequiredError, resolutionRequiredFor, resolutionRequirement } from "./resolution";
import { assertNotInTrash, purgeDate } from "./trash";
import { ticketSurveyView } from "@/modules/survey/view";
import type { bulkUpdateSchema, CommentKind, createCommentSchema, createTicketSchema, forwardTicketSchema, TicketFilter, TicketSortField, updateTicketSchema } from "./schemas";
import { addBusinessMinutes, businessMinutesBetween, slaState, type SlaPolicyLike } from "./sla";

type Tx = Prisma.TransactionClient;

/** Höchstzahl der am Ticket gemerkten CC-Empfänger. */
export const MAX_TICKET_CC_EMAILS = 20;

/** Über die API wählbare Kanäle sind eingeschränkt (`USER_TICKET_CHANNELS`); intern setzt das Monitoring `MONITORING`. */
type CreateTicketData = Omit<z.output<typeof createTicketSchema>, "channel"> & { channel: TicketChannel };
type TicketPatch = z.output<typeof updateTicketSchema>;
type CommentData = z.output<typeof createCommentSchema>;
type BulkData = z.output<typeof bulkUpdateSchema>;
type ForwardData = z.output<typeof forwardTicketSchema>;

// ───────────────────────────── Lesemodelle ─────────────────────────────

const listInclude = {
  organization: { select: { id: true, name: true, ...logoUrlSelect } },
  contact: { select: { id: true, firstName: true, lastName: true, email: true } },
  assignee: { select: { id: true, name: true } },
  category: { select: { id: true, name: true, color: true } },
  tags: { select: { tag: { select: { name: true } } } },
  deletedBy: { select: { id: true, name: true } },
} satisfies Prisma.TicketInclude;

type ListRow = Prisma.TicketGetPayload<{ include: typeof listInclude }>;

function contactName(c: { firstName: string | null; lastName: string } | null): string | null {
  return c ? [c.firstName, c.lastName].filter(Boolean).join(" ") : null;
}

function toListItem(t: ListRow, now: Date) {
  return {
    id: t.id,
    number: t.number,
    subject: t.subject,
    preview: t.description.slice(0, 180),
    status: t.status,
    priority: t.priority,
    channel: t.channel,
    billingStatus: t.billingStatus,
    organization: { id: t.organization.id, name: t.organization.name, logoUrl: organizationLogoUrl(t.organization) },
    contact: t.contact ? { id: t.contact.id, name: contactName(t.contact)!, email: t.contact.email } : null,
    assignee: t.assignee,
    category: t.category,
    tags: t.tags.map((x) => x.tag.name).sort(),
    sla: slaState(t, now),
    dueAt: t.dueAt,
    followUpAt: t.followUpAt,
    mergedIntoId: t.mergedIntoId,
    createdAt: t.createdAt,
    updatedAt: t.updatedAt,
    /** Der Kunde hat nach der letzten öffentlichen Antwort geschrieben (Hinweis „Neue Nachricht“ in der Liste). */
    unansweredCustomerMessage: hasUnansweredCustomerMessage(t),
    /** Papierkorb: Zeitpunkt des Löschens, wer gelöscht hat und wann das Ticket endgültig entfernt wird (sonst null). */
    deletedAt: t.deletedAt,
    deletedBy: t.deletedBy,
    purgeAt: t.deletedAt ? purgeDate(t.deletedAt) : null,
  };
}
/** `tasks`: offene und alle Aufgaben (Checkliste); null ohne Aufgaben. */
export type TicketListItem = ReturnType<typeof toListItem> & { tasks: { open: number; total: number } | null };

const coreInclude = {
  assignee: { select: { id: true, name: true } },
  contact: { select: { id: true, firstName: true, lastName: true } },
  category: { select: { id: true, name: true } },
  contract: { select: { id: true, name: true } },
  resolutionCode: { select: { id: true, name: true } },
  tags: { select: { tag: { select: { id: true, name: true } } } },
} satisfies Prisma.TicketInclude;
type CoreTicket = Prisma.TicketGetPayload<{ include: typeof coreInclude }>;

function ticketRefWhere(ref: string): Prisma.TicketWhereInput {
  return /^\d{1,9}$/.test(ref) ? { number: Number(ref) } : { id: ref };
}

/**
 * Lädt ein Ticket anhand von ID oder Nummer – nur innerhalb des zulässigen Kundenumfangs. Tickets im Papierkorb sind
 * schreibgeschützt: Ohne `includeDeleted` (nur für Lesezugriffe) gibt es eine verständliche Meldung (409).
 */
async function loadTicket(db: Db, ctx: Ctx, ref: string, options: { includeDeleted?: boolean } = {}): Promise<CoreTicket> {
  const ticket = await db.ticket.findFirst({ where: { AND: [ticketRefWhere(ref), orgScopeWhere(ctx)] }, include: coreInclude });
  if (!ticket) throw new NotFoundError("Ticket");
  if (!options.includeDeleted) assertNotInTrash(ticket);
  return ticket;
}

/** SLA-Richtlinie des Vertrags, sonst die Standard-Richtlinie – mit dem Feiertagskalender (Verwaltung → SLA → Feiertage). */
async function loadSlaPolicy(db: Db, contractId: string | null): Promise<SlaPolicyLike | null> {
  let policy: (SlaPolicyLike & { observeHolidays: boolean }) | null = null;
  if (contractId) {
    const contract = await db.supportContract.findUnique({
      where: { id: contractId },
      select: { slaPolicy: { include: { targets: true } } },
    });
    policy = contract?.slaPolicy ?? null;
  }
  policy ??= await db.slaPolicy.findFirst({ where: { isDefault: true }, include: { targets: true } });
  return policy ? withHolidays(policy, await loadHolidayCalendar(db)) : null;
}

const timelineMailSelect = {
  id: true,
  direction: true,
  status: true,
  statusReason: true,
  fromAddress: true,
  fromName: true,
  toRecipients: true,
  ccRecipients: true,
  subject: true,
  receivedAt: true,
  sentAt: true,
  attempts: true,
  lastError: true,
  nextAttemptAt: true,
  isAcknowledgement: true,
  isSurvey: true,
  isForward: true,
  staffForward: true,
  forwardOrigin: true,
} satisfies Prisma.MailMessageSelect;

function staffForwardInfo(m: { staffForward: boolean; forwardOrigin: unknown }) {
  const origin = m.staffForward ? parseStoredForwardOrigin(m.forwardOrigin) : null;
  if (!origin) return null;
  return { staffName: origin.staff.name, staffEmail: origin.staff.email, originalFrom: origin.from, originalSentAt: origin.sentAt, originalSubject: origin.subject };
}

/** E-Mail-Angaben zu einer Nachricht im Verlauf. `messageId` führt zu „Original anzeigen“ (`GET /mail/messages/:id`). */
function toTimelineMail(m: Prisma.MailMessageGetPayload<{ select: typeof timelineMailSelect }>) {
  const to = parseStoredRecipients(m.toRecipients);
  const cc = parseStoredRecipients(m.ccRecipients);
  if (m.direction === "INBOUND") {
    const forwardedBy = staffForwardInfo(m);
    return {
      direction: "INBOUND" as const,
      messageId: m.id,
      subject: m.subject,
      /** Absender; bei einer von einem Mitarbeiter weitergeleiteten E-Mail der ursprüngliche Absender. */
      from: forwardedBy?.originalFrom ? { address: forwardedBy.originalFrom.address, name: forwardedBy.originalFrom.name ?? null } : { address: m.fromAddress, name: m.fromName },
      to,
      cc,
      receivedAt: m.receivedAt,
      /** Antwort eines Weiterleitungsempfängers (Dritter) statt einer E-Mail des Kunden. */
      forward: m.isForward,
      /**
       * Von einem Mitarbeiter an das Postfach weitergeleitete E-Mail des Kunden („per Weiterleitung von … übernommen;
       * ursprünglich gesendet am …“); `from` ist dann der ursprüngliche Absender. Sonst null.
       */
      forwardedBy,
    };
  }
  return {
    direction: "OUTBOUND" as const,
    messageId: m.id,
    subject: m.subject,
    /** QUEUED, SENDING, SENT oder FAILED */
    status: m.status,
    /** Automatische Eingangsbestätigung (Nachricht des Systems) statt Antwort eines Mitarbeiters. */
    acknowledgement: m.isAcknowledgement,
    /** Zufriedenheitsumfrage nach dem Lösen (Nachricht des Systems). */
    survey: m.isSurvey,
    /** Weiterleitung an Dritte (nicht an den Kunden). */
    forward: m.isForward,
    statusReason: m.statusReason,
    to,
    cc,
    sentAt: m.sentAt,
    attempts: m.attempts,
    lastError: m.lastError,
    nextAttemptAt: m.nextAttemptAt,
  };
}
export type TimelineMail = ReturnType<typeof toTimelineMail>;

// ───────────────────────────── Liste & Detail ─────────────────────────────

export async function listTickets(
  ctx: Ctx,
  query: { filter: TicketFilter; sort?: TicketSortField; dir?: "asc" | "desc"; page?: number; pageSize?: number },
) {
  assertCan(ctx, "ticket.read");
  const now = new Date();
  const page = query.page ?? 1;
  const pageSize = query.pageSize ?? 50;
  const where = await ticketWhere(ctx, query.filter, now);
  const [total, rows] = await Promise.all([
    prisma.ticket.count({ where }),
    prisma.ticket.findMany({
      where,
      include: listInclude,
      orderBy: buildTicketOrderBy(query.sort ?? "updatedAt", query.dir ?? "desc"),
      skip: (page - 1) * pageSize,
      take: pageSize,
    }),
  ]);
  // Aufgaben je Ticket (Abzeichen „☑ 2/5“) – eine Abfrage für die ganze Seite.
  const taskRows: { ticketId: string; done: boolean; _count: { _all: number } }[] = rows.length
    ? ((await prisma.ticketTask.groupBy({ by: ["ticketId", "done"], where: { ticketId: { in: rows.map((r) => r.id) } }, _count: { _all: true } })) as unknown as { ticketId: string; done: boolean; _count: { _all: number } }[])
    : [];
  const tasks = new Map<string, { open: number; total: number }>();
  for (const t of taskRows) {
    const entry = tasks.get(t.ticketId) ?? { open: 0, total: 0 };
    entry.total += t._count._all;
    if (!t.done) entry.open += t._count._all;
    tasks.set(t.ticketId, entry);
  }
  return { items: rows.map((r) => ({ ...toListItem(r, now), tasks: tasks.get(r.id) ?? null })), total, page, pageSize };
}

/** Filterbedingung inklusive Volltextsuche – gemeinsam für Liste und Zähler, damit beide übereinstimmen. */
async function ticketWhere(ctx: Ctx, filter: TicketFilter, now: Date): Promise<Prisma.TicketWhereInput> {
  const q = filter.q?.trim();
  const textMatchIds = q ? (await searchTicketHits(ctx, q, 500, prisma, { deleted: filter.trash ? "only" : "exclude" })).map((h) => h.ticketId) : undefined;
  return buildTicketWhere(filter, ctx, { now, textMatchIds, ticketNumber: q ? parseTicketNumber(q) : null });
}

export async function countTickets(ctx: Ctx, filter: TicketFilter, now = new Date()): Promise<number> {
  assertCan(ctx, "ticket.read");
  return prisma.ticket.count({ where: await ticketWhere(ctx, filter, now) });
}

export async function getTicket(ctx: Ctx, ref: string) {
  assertCan(ctx, "ticket.read");
  const now = new Date();
  const t = await prisma.ticket.findFirst({
    where: { AND: [ticketRefWhere(ref), orgScopeWhere(ctx)] },
    include: {
      organization: { select: { id: true, name: true, customerNumber: true, phone: true, technicalNotes: true, notes: true, isVip: true, signatureMarker: true, signatureAnchor: true, signatureAnchorOffset: true, ...logoUrlSelect } },
      contact: { select: { id: true, firstName: true, lastName: true, email: true, phone: true, mobile: true, position: true } },
      assignee: { select: { id: true, name: true, email: true } },
      createdBy: { select: { id: true, name: true } },
      category: { select: { id: true, name: true, color: true } },
      resolutionCode: { select: { id: true, name: true, isActive: true } },
      contract: {
        select: { id: true, name: true, contractNumber: true, hourlyRateCents: true, includedMinutes: true, quotaPeriod: true, roundingMode: true, roundingIncrementMinutes: true, minimumMinutes: true, status: true },
      },
      slaPolicy: { select: { id: true, name: true } },
      tags: { select: { tag: { select: { name: true } } } },
      // Tickets im Papierkorb erscheinen weder als Ziel einer Zusammenführung noch als Verknüpfung.
      mergedInto: { select: { id: true, number: true, subject: true, deletedAt: true } },
      mergedFrom: { where: { deletedAt: null }, select: { id: true, number: true, subject: true } },
      linksOut: { where: { target: { deletedAt: null } }, include: { target: { select: { id: true, number: true, subject: true, status: true, organizationId: true, organization: { select: { name: true } } } } } },
      linksIn: { where: { source: { deletedAt: null } }, include: { source: { select: { id: true, number: true, subject: true, status: true, organizationId: true, organization: { select: { name: true } } } } } },
      deletedBy: { select: { id: true, name: true } },
      survey: true,
    },
  });
  if (!t) throw new NotFoundError("Ticket");

  const totals = await prisma.timeEntry.aggregate({ where: { ticketId: t.id }, _sum: { durationMinutes: true, billableMinutes: true, amountCents: true } });
  // Tickets aus dem Monitoring: der zugehörige Ausfall (Prüfung bzw. Agent) für den Hinweis „aus Monitoring“.
  const incident = await prisma.monitorIncident.findFirst({
    where: { ticketId: t.id },
    orderBy: { startedAt: "desc" },
    select: { id: true, kind: true, title: true, checkId: true, agentId: true, startedAt: true, endedAt: true },
  });
  const linked = (x: { id: string; number: number; subject: string; status: TicketStatus; organization: { name: string } }) => ({
    id: x.id,
    number: x.number,
    subject: x.subject,
    status: x.status,
    organizationName: x.organization.name,
  });
  // Verknüpfungen zu Tickets fremder (nicht zugänglicher) Kunden werden nicht ausgeliefert.
  const links = [
    ...t.linksOut.filter((l) => hasOrgAccess(ctx.scope, l.target.organizationId)).map((l) => ({ id: l.id, type: l.type, direction: "out" as const, ticket: linked(l.target) })),
    ...t.linksIn.filter((l) => hasOrgAccess(ctx.scope, l.source.organizationId)).map((l) => ({ id: l.id, type: l.type, direction: "in" as const, ticket: linked(l.source) })),
  ];

  return {
    id: t.id,
    number: t.number,
    subject: t.subject,
    description: t.description,
    status: t.status,
    priority: t.priority,
    /** Dringlichkeit laut Kunde (nur bei Tickets aus dem Kundenportal, sonst null). */
    requestedPriority: t.requestedPriority,
    channel: t.channel,
    billingStatus: t.billingStatus,
    staffSignatureAnchor: ownSignatureAnchor((await prisma.mailbox.findFirst({ orderBy: { createdAt: "asc" }, select: { signatureHtml: true } }))?.signatureHtml),
    organization: {
      id: t.organization.id,
      name: t.organization.name,
      customerNumber: t.organization.customerNumber,
      phone: t.organization.phone,
      technicalNotes: t.organization.technicalNotes,
      notes: t.organization.notes,
      /** VIP-Kunde (Kennzeichen; Bedingung in Regeln). */
      isVip: t.organization.isVip,
      logoUrl: organizationLogoUrl(t.organization),
      /** Gelerntes Signatur-Muster des Kunden (Ticketverlauf klappt Signaturen danach ein). */
      signatureRule: { marker: t.organization.signatureMarker, anchor: t.organization.signatureAnchor, anchorOffset: t.organization.signatureAnchorOffset },
    },
    contact: t.contact ? { ...t.contact, name: contactName(t.contact)! } : null,
    assignee: t.assignee,
    createdBy: t.createdBy,
    category: t.category,
    contract: t.contract,
    slaPolicy: t.slaPolicy,
    tags: t.tags.map((x) => x.tag.name).sort(),
    sla: slaState(t, now),
    firstResponseDueAt: t.firstResponseDueAt,
    firstRespondedAt: t.firstRespondedAt,
    resolutionDueAt: t.resolutionDueAt,
    slaPausedAt: t.slaPausedAt,
    solvedAt: t.solvedAt,
    closedAt: t.closedAt,
    dueAt: t.dueAt,
    followUpAt: t.followUpAt,
    followUpNote: t.followUpNote,
    /** Lösung (intern; je nach Einstellung Teil der Lösungsmeldung). */
    resolutionCode: t.resolutionCode,
    resolution: t.resolution,
    /** Standard-CC-Empfänger für E-Mail-Antworten. */
    ccEmails: t.ccEmails,
    /** Ausfall aus dem Monitoring, aus dem das Ticket entstand (sonst null). */
    monitoring: incident,
    mergedInto: t.mergedInto && !t.mergedInto.deletedAt ? { id: t.mergedInto.id, number: t.mergedInto.number, subject: t.mergedInto.subject } : null,
    mergedFrom: t.mergedFrom,
    links,
    /** Papierkorb: gesetzt, solange das Ticket gelöscht ist – dann ist es schreibgeschützt. */
    deletedAt: t.deletedAt,
    deletedBy: t.deletedBy,
    purgeAt: t.deletedAt ? purgeDate(t.deletedAt) : null,
    timeTotals: {
      durationMinutes: totals._sum.durationMinutes ?? 0,
      billableMinutes: totals._sum.billableMinutes ?? 0,
      amountCents: totals._sum.amountCents ?? 0,
    },
    lastCustomerMessageAt: t.lastCustomerMessageAt,
    lastAgentReplyAt: t.lastAgentReplyAt,
    /** Zufriedenheitsumfrage (nur intern): Bewertung, Kommentar des Kunden und Zeitpunkte; null ohne Umfrage. */
    survey: ticketSurveyView(t.survey),
    /** Wie oft das Ticket aus „Gelöst“ wieder geöffnet wurde (Auswertung). */
    reopenCount: t.reopenCount,
    createdAt: t.createdAt,
    updatedAt: t.updatedAt,
  };
}
export type TicketDetail = Awaited<ReturnType<typeof getTicket>>;

/** Verlauf eines Tickets: Nachrichten (öffentlich und intern, klar gekennzeichnet) und Änderungsprotokoll. */
export async function getTimeline(ctx: Ctx, ref: string) {
  assertCan(ctx, "ticket.read");
  const ticket = await loadTicket(prisma, ctx, ref, { includeDeleted: true });
  const [comments, events] = await Promise.all([
    prisma.comment.findMany({
      where: { ticketId: ticket.id },
      orderBy: { createdAt: "asc" },
      include: {
        authorUser: { select: { id: true, name: true, avatarSha256: true } },
        authorContact: { select: { id: true, firstName: true, lastName: true } },
        attachments: { select: { id: true, fileName: true, mimeType: true, sizeBytes: true }, orderBy: { createdAt: "asc" } },
        mailMessages: { select: timelineMailSelect, take: 1 },
      },
    }),
    prisma.auditLog.findMany({
      where: {
        ticketId: ticket.id,
        action: { in: ["ticket.create", "ticket.update", "ticket.merge", "ticket.link", "ticket.unlink", "ticket.followup_due", "ticket.auto_close", "ticket.delete", "ticket.restore", "time_entry.create", "time_entry.approve", "mail.assign", "mail.retry", "mail.delivery_failed", "rule.notify", "macro.apply", "survey.respond", "remote.create", "remote.close", "remote.connected", "remote.ended", "task.add", "task.done", "task.reopen"] },
      },
      orderBy: { at: "asc" },
      include: { actor: { select: { id: true, name: true } }, actorContact: { select: { firstName: true, lastName: true } } },
    }),
  ]);
  // Weiterleitungen: Empfänger bzw. Absender nach Möglichkeit mit dem Namen des gespeicherten Weiterleitungsziels.
  const forwardAddresses = comments.flatMap((c) => {
    const m = c.forward ? c.mailMessages[0] : undefined;
    if (!m) return [];
    return m.direction === "INBOUND" ? [m.fromAddress] : [...parseStoredRecipients(m.toRecipients), ...parseStoredRecipients(m.ccRecipients)].map((r) => r.address);
  });
  const targetNames = await forwardTargetNames(prisma, forwardAddresses);
  // Geplante, noch nicht gesendete Antworten („Später senden“) – keine Nachrichten, nur für das Team sichtbar.
  const scheduled = await listScheduledReplies(prisma, ticket.id, ctx.user?.id ?? null);
  return {
    scheduled,
    comments: comments.map((c) => {
      const mail = c.mailMessages[0] ? toTimelineMail(c.mailMessages[0]) : null;
      // Kundennachricht per E-Mail von einem Absender ohne Ansprechpartner: Name bzw. Adresse aus der E-Mail.
      const mailSender = mail?.direction === "INBOUND" ? (mail.from.name ?? mail.from.address) : null;
      const forward = c.forward ? { kind: c.forward, label: forwardLabel(c.forward, mail, targetNames) } : null;
      return {
        id: c.id,
        visibility: c.visibility,
        authorType: c.authorType,
        authorName:
          c.authorType === "SYSTEM"
            ? "System"
            : c.authorType === "CONTACT"
              ? (contactName(c.authorContact) ?? mailSender ?? "Kunde")
              : c.authorType === "THIRD_PARTY"
                ? (forward?.label ?? mailSender ?? "Dritter")
                : (c.authorUser?.name ?? "Unbekannt"),
        authorUserId: c.authorUserId,
        /** Profilbild des Mitarbeiters, der geantwortet hat (sonst null). */
        authorAvatarUrl: c.authorUser ? avatarUrlOf(c.authorUser) : null,
        /** Von einer Regel geschrieben (interne Notiz oder automatische Erinnerung an den Kunden); sonst null. */
        rule: c.ruleName ? { id: c.ruleId, name: c.ruleName } : null,
        /**
         * Weiterleitung an Dritte (`FORWARD`, „Weitergeleitet an …“) bzw. Antwort darauf (`FORWARD_REPLY`, „Antwort von …
         * (Weiterleitung)“); `label`: Name des Weiterleitungsziels, sonst Adresse(n). `null` bei allen anderen Nachrichten.
         */
        forward,
        bodyHtml: c.bodyHtml,
        attachments: c.attachments,
        /** E-Mail zu dieser Nachricht (eingegangen bzw. als Antwort versendet); `null` ohne E-Mail. */
        mail,
        createdAt: c.createdAt,
      };
    }),
    events: events.flatMap((e) => {
      const metadata = e.metadata as Record<string, unknown> | null;
      // Verknüpfungen zu Tickets nicht zugänglicher Kunden erscheinen nicht im Verlauf
      // (sonst wären deren Ticketnummern sichtbar).
      if ((e.action === "ticket.link" || e.action === "ticket.unlink") && typeof metadata?.otherOrganizationId === "string" && !hasOrgAccess(ctx.scope, metadata.otherOrganizationId)) {
        return [];
      }
      return [
        {
          id: e.id,
          at: e.at,
          action: e.action,
          actorType: e.actorType,
          actorName:
            metadata?.source === "rule" && typeof metadata.ruleName === "string"
              ? `Regel „${metadata.ruleName}“`
              : (e.actor?.name ?? (e.actorType === "CONTACT" ? `${contactName(e.actorContact) ?? "Kunde"} (Kundenportal)` : e.actorType === "USER" ? "Unbekannt" : "System")),
          changes: e.changes as FieldChanges | null,
          metadata,
        },
      ];
    }),
  };
}
export type TicketTimeline = Awaited<ReturnType<typeof getTimeline>>;

/** Bezeichnung einer Weiterleitung bzw. ihrer Antwort: Namen der Weiterleitungsziele, sonst Anzeigename bzw. Adresse. */
function forwardLabel(kind: CommentForward, mail: TimelineMail | null, targetNames: Map<string, string>): string {
  if (!mail) return kind === "FORWARD" ? "Dritte" : "Dritter";
  if (mail.direction === "INBOUND") return targetNames.get(mail.from.address) ?? mail.from.name ?? mail.from.address;
  const names = [...new Set([...mail.to, ...mail.cc].map((r) => targetNames.get(r.address) ?? r.address))];
  return names.length <= 2 ? names.join(" und ") : `${names[0]} und ${names.length - 1} weitere`;
}

// ───────────────────────────── Anlegen ─────────────────────────────

async function resolveTagIds(tx: Tx, names: string[]): Promise<string[]> {
  const unique = [...new Set(names)];
  if (unique.length === 0) return [];
  await tx.tag.createMany({ data: unique.map((name) => ({ name })), skipDuplicates: true });
  const tags = await tx.tag.findMany({ where: { name: { in: unique } }, select: { id: true } });
  return tags.map((t) => t.id);
}

export async function assertAssignable(db: Db, assigneeId: string, organizationId: string) {
  const user = await db.user.findUnique({ where: { id: assigneeId }, include: { organizationAccess: { select: { organizationId: true } } } });
  if (!user || !user.isActive) throw new ValidationError("Der gewählte Bearbeiter existiert nicht oder ist deaktiviert.");
  if (user.role !== "ADMIN" && user.restrictedToOrganizations && !user.organizationAccess.some((a) => a.organizationId === organizationId)) {
    throw new ValidationError("Der gewählte Bearbeiter hat keinen Zugriff auf diesen Kunden.");
  }
  return user;
}

/** Ein Vertrag kann einem Ticket nur zugeordnet werden, wenn er zum Kunden gehört, aktiv ist und läuft. */
async function assertUsableContract(tx: Tx, contractId: string, organizationId: string, now: Date) {
  const contract = await tx.supportContract.findFirst({ where: { id: contractId, organizationId } });
  if (!contract) throw new ValidationError("Der Supportvertrag gehört nicht zu diesem Kunden.");
  const usable = await tx.supportContract.count({ where: { id: contractId, ...currentContractWhere(now) } });
  if (!usable) throw new ValidationError(`Der Supportvertrag „${contract.name}“ ist beendet oder außerhalb seiner Laufzeit.`);
  return contract;
}

async function indexTicket(tx: Tx, t: { id: string; number: number; subject: string; organizationId: string }) {
  await indexDocument(tx, {
    sourceType: "TICKET",
    sourceId: t.id,
    organizationId: t.organizationId,
    ticketId: t.id,
    visibility: "PUBLIC",
    title: `#${t.number} ${t.subject}`,
    content: "",
  });
}

async function insertComment(
  tx: Tx,
  ticket: { id: string; subject: string; organizationId: string },
  data: { visibility: CommentVisibility; authorType: AuthorType; authorUserId?: string | null; authorContactId?: string | null; bodyHtml: string; createdAt?: Date; forward?: CommentForward | null; mentions?: boolean },
) {
  // Erwähnungen nur in internen Notizen von Mitarbeitern – sonst bleibt nur der Text „@Name“.
  const bodyHtml = sanitizeRichText(data.bodyHtml, { mentions: data.mentions === true && data.visibility === "INTERNAL" && data.authorType === "AGENT" && !data.forward });
  const bodyText = htmlToText(bodyHtml);
  if (!bodyText) throw new ValidationError("Die Nachricht ist leer.");
  const comment = await tx.comment.create({
    data: {
      ticketId: ticket.id,
      organizationId: ticket.organizationId,
      visibility: data.visibility,
      authorType: data.authorType,
      authorUserId: data.authorUserId ?? null,
      authorContactId: data.authorContactId ?? null,
      bodyHtml,
      bodyText,
      forward: data.forward ?? null,
      ...(data.createdAt ? { createdAt: data.createdAt } : {}),
    },
  });
  await indexDocument(tx, {
    sourceType: "COMMENT",
    sourceId: comment.id,
    organizationId: ticket.organizationId,
    ticketId: ticket.id,
    visibility: data.visibility,
    title: ticket.subject,
    content: bodyText,
  });
  return comment;
}

/**
 * Interne Optionen für den E-Mail-Eingang (nicht über die API erreichbar):
 *  - `db`: läuft in der Transaktion des Aufrufers;
 *  - `fromCustomer`: Die erste Nachricht stammt vom Kunden, auch wenn (noch) kein Ansprechpartner bekannt ist;
 *  - `ccEmails`: CC-Empfänger der E-Mail als Vorgabe für Antworten;
 *  - `internalSource`: Tickets aus dem Monitoring – die Beschreibung wird zur internen Systemnotiz (nichts davon ist
 *    für den Kunden bestimmt; es gibt weder Ansprechpartner noch E-Mail).
 */
export type CreateTicketInternal = { db?: Db; fromCustomer?: boolean; ccEmails?: string[]; internalSource?: boolean };

export async function createTicket(ctx: Ctx, input: CreateTicketData, now = new Date(), internal: CreateTicketInternal = {}) {
  assertCan(ctx, "ticket.write");
  return createTicketCore(ctx, input, now, internal);
}

/** Gemeinsamer Kern für das Anlegen (Mitarbeiter, E-Mail-Eingang, Kundenportal) – die Berechtigung prüft der Aufrufer. */
async function createTicketCore(ctx: Ctx, input: CreateTicketData & { requestedPriority?: TicketPriority | null }, now: Date, internal: CreateTicketInternal) {
  assertOrgAccess(ctx, input.organizationId, "Kunde");
  const fromCustomer = !internal.internalSource && (Boolean(input.contactId) || internal.fromCustomer === true);
  if (internal.internalSource && input.contactId) throw new ValidationError("Interne Tickets haben keinen Ansprechpartner.");

  return inTransaction(internal.db ?? prisma, async (tx) => {
    const organization = await tx.organization.findUnique({ where: { id: input.organizationId } });
    if (!organization) throw new NotFoundError("Kunde");
    if (!organization.isActive) throw new ValidationError("Für deaktivierte Kunden können keine Tickets angelegt werden.");

    if (input.contactId) {
      const contact = await tx.contact.findFirst({ where: { id: input.contactId, organizationId: organization.id } });
      if (!contact) throw new ValidationError("Der Ansprechpartner gehört nicht zu diesem Kunden.");
    }
    if (input.assigneeId) await assertAssignable(tx, input.assigneeId, organization.id);
    if (input.categoryId && !(await tx.category.findUnique({ where: { id: input.categoryId } }))) {
      throw new ValidationError("Die gewählte Kategorie existiert nicht.");
    }

    let contractId: string | null = null;
    if (input.contractId) {
      contractId = (await assertUsableContract(tx, input.contractId, organization.id, now)).id;
    } else if (input.contractId === undefined) {
      // Standardvertrag nur, wenn er aktiv ist und heute innerhalb seiner Laufzeit liegt.
      const fallback = await tx.supportContract.findFirst({ where: { organizationId: organization.id, isDefault: true, ...currentContractWhere(now) } });
      contractId = fallback?.id ?? null;
    }

    const policy = await loadSlaPolicy(tx, contractId);
    const target = policy?.targets.find((t) => t.priority === input.priority);
    const descriptionHtml = sanitizeRichText(input.descriptionHtml);
    const description = htmlToText(descriptionHtml);
    if (!description) throw new ValidationError("Die Beschreibung darf nicht leer sein.");

    const ticket = await tx.ticket.create({
      data: {
        subject: input.subject,
        description,
        organizationId: organization.id,
        contactId: input.contactId ?? null,
        assigneeId: input.assigneeId ?? null,
        createdById: ctx.user?.id ?? null,
        status: input.assigneeId ? "OPEN" : "NEW",
        priority: input.priority,
        channel: input.channel,
        requestedPriority: input.requestedPriority ?? null,
        categoryId: input.categoryId ?? null,
        contractId,
        slaPolicyId: policy?.id ?? null,
        firstResponseDueAt: policy && target ? addBusinessMinutes(now, target.firstResponseMinutes, policy) : null,
        resolutionDueAt: policy && target ? addBusinessMinutes(now, target.resolutionMinutes, policy) : null,
        dueAt: input.dueAt ? new Date(input.dueAt) : null,
        lastCustomerMessageAt: fromCustomer ? now : null,
        ccEmails: internal.ccEmails ?? [],
        statusChangedAt: now,
        createdAt: now,
      },
    });

    const tagIds = await resolveTagIds(tx, input.tags);
    if (tagIds.length) await tx.ticketTag.createMany({ data: tagIds.map((tagId) => ({ ticketId: ticket.id, tagId })) });

    // Die Anfrage ist zugleich die erste Nachricht im Verlauf (aus dem Monitoring: als interne Systemnotiz).
    const firstComment = internal.internalSource
      ? await insertComment(tx, ticket, { visibility: "INTERNAL", authorType: "SYSTEM", bodyHtml: descriptionHtml, createdAt: now })
      : await insertComment(tx, ticket, {
          visibility: "PUBLIC",
          authorType: fromCustomer ? "CONTACT" : "AGENT",
          authorContactId: input.contactId ?? null,
          authorUserId: fromCustomer ? null : (ctx.user?.id ?? null),
          bodyHtml: descriptionHtml,
          createdAt: now,
        });
    await indexTicket(tx, ticket);

    if (input.followUpOfTicketId) {
      const origin = await tx.ticket.findFirst({ where: { AND: [{ id: input.followUpOfTicketId, organizationId: organization.id, deletedAt: null }, orgScopeWhere(ctx)] } });
      if (!origin) throw new ValidationError("Das Ursprungsticket wurde nicht gefunden oder gehört zu einem anderen Kunden.");
      await tx.ticketLink.create({ data: { sourceId: ticket.id, targetId: origin.id, type: "FOLLOW_UP_OF", createdById: ctx.user?.id ?? null } });
    }

    await audit(tx, ctx, {
      action: "ticket.create",
      entityType: "ticket",
      entityId: ticket.id,
      organizationId: ticket.organizationId,
      ticketId: ticket.id,
      metadata: { number: ticket.number, channel: ticket.channel, priority: ticket.priority },
    });
    await emit(tx, { type: "ticket.created", ticketId: ticket.id, organizationId: ticket.organizationId });
    if (ticket.assigneeId) {
      await emit(tx, { type: "ticket.assigned", ticketId: ticket.id, organizationId: ticket.organizationId, assigneeId: ticket.assigneeId, actorUserId: ctx.user?.id ?? null });
    }
    return { id: ticket.id, number: ticket.number, firstCommentId: firstComment.id };
  });
}

// ───────────────────────────── Ändern ─────────────────────────────

/** Ereignisse aus Änderungen einer Regel tragen deren Kennung – sie lösen keine weiteren Regeln aus (Schleifenschutz). */
function causedBy(ctx: Ctx): { causedByRuleId?: string } {
  return ctx.rule ? { causedByRuleId: ctx.rule.id } : {};
}

/**
 * Kern aller Ticketänderungen (Einzeländerung, Massenaktion, „Senden als …“, Worker, Regeln, Makros).
 * Wendet Statusregeln, SLA-Neuberechnung, Audit und Ereignisse einheitlich an.
 */
async function applyTicketPatch(tx: Tx, ctx: Ctx, ticket: CoreTicket, patch: TicketPatch, now = new Date(), auditMetadata?: Record<string, unknown>): Promise<string[]> {
  if (ticket.status === "CLOSED") {
    throw new ConflictError(`Ticket #${ticket.number} ist geschlossen und kann nicht mehr geändert werden. Legen Sie bei Bedarf ein Folgeticket an.`);
  }
  const data: Prisma.TicketUncheckedUpdateInput = {};
  const changes: FieldChanges = {};
  let assigneeId = ticket.assigneeId;
  let contractId = ticket.contractId;
  let priority = ticket.priority;
  let pausedMinutes = ticket.slaPausedMinutes;
  let recomputeSla = false;

  if (patch.subject !== undefined && patch.subject !== ticket.subject) {
    data.subject = patch.subject;
    changes.subject = { from: ticket.subject, to: patch.subject };
  }

  if (patch.assigneeId !== undefined && patch.assigneeId !== ticket.assigneeId) {
    const user = patch.assigneeId ? await assertAssignable(tx, patch.assigneeId, ticket.organizationId) : null;
    assigneeId = patch.assigneeId;
    data.assigneeId = assigneeId;
    changes.assigneeId = { from: ticket.assignee?.name ?? null, to: user?.name ?? null };
  }

  if (patch.contactId !== undefined && patch.contactId !== ticket.contactId) {
    let name: string | null = null;
    if (patch.contactId) {
      const contact = await tx.contact.findFirst({ where: { id: patch.contactId, organizationId: ticket.organizationId } });
      if (!contact) throw new ValidationError("Der Ansprechpartner gehört nicht zu diesem Kunden.");
      name = contactName(contact);
    }
    data.contactId = patch.contactId;
    changes.contactId = { from: contactName(ticket.contact), to: name };
  }

  if (patch.categoryId !== undefined && patch.categoryId !== ticket.categoryId) {
    let name: string | null = null;
    if (patch.categoryId) {
      const category = await tx.category.findUnique({ where: { id: patch.categoryId } });
      if (!category) throw new ValidationError("Die gewählte Kategorie existiert nicht.");
      name = category.name;
    }
    data.categoryId = patch.categoryId;
    changes.categoryId = { from: ticket.category?.name ?? null, to: name };
  }

  if (patch.contractId !== undefined && patch.contractId !== ticket.contractId) {
    let name: string | null = null;
    if (patch.contractId) name = (await assertUsableContract(tx, patch.contractId, ticket.organizationId, now)).name;
    contractId = patch.contractId;
    data.contractId = contractId;
    changes.contractId = { from: ticket.contract?.name ?? null, to: name };
    recomputeSla = true;
  }

  // ── Lösung ──
  let resolutionCodeId = ticket.resolutionCodeId;
  let resolution = ticket.resolution;
  if (patch.resolutionCodeId !== undefined && patch.resolutionCodeId !== ticket.resolutionCodeId) {
    let name: string | null = null;
    if (patch.resolutionCodeId) {
      const code = await tx.resolutionCode.findUnique({ where: { id: patch.resolutionCodeId } });
      // Eine inzwischen abgeschaltete Lösungsart bleibt am Ticket stehen, ist aber nicht neu wählbar.
      if (!code || !code.isActive) throw new ValidationError("Die gewählte Lösungsart existiert nicht oder ist abgeschaltet.");
      name = code.name;
    }
    resolutionCodeId = patch.resolutionCodeId;
    data.resolutionCodeId = resolutionCodeId;
    changes.resolutionCodeId = { from: ticket.resolutionCode?.name ?? null, to: name };
  }
  if (patch.resolution !== undefined && (patch.resolution || null) !== ticket.resolution) {
    resolution = patch.resolution || null;
    data.resolution = resolution;
    changes.resolution = { from: ticket.resolution, to: resolution };
  }

  if (patch.channel !== undefined && patch.channel !== ticket.channel) {
    data.channel = patch.channel;
    changes.channel = { from: ticket.channel, to: patch.channel };
  }

  const dateField = (field: "dueAt" | "followUpAt") => {
    const next = patch[field];
    if (next === undefined) return;
    const nextDate = next ? new Date(next) : null;
    if ((ticket[field]?.getTime() ?? null) === (nextDate?.getTime() ?? null)) return;
    data[field] = nextDate;
    changes[field] = { from: ticket[field]?.toISOString() ?? null, to: nextDate?.toISOString() ?? null };
  };
  dateField("dueAt");
  dateField("followUpAt");

  if (patch.followUpNote !== undefined && (patch.followUpNote || null) !== ticket.followUpNote) {
    data.followUpNote = patch.followUpNote || null;
    changes.followUpNote = { from: ticket.followUpNote, to: patch.followUpNote || null };
  }

  if (patch.ccEmails !== undefined) {
    const next = [...new Set(patch.ccEmails.map((address) => address.toLowerCase()))];
    if (JSON.stringify(next) !== JSON.stringify(ticket.ccEmails)) {
      data.ccEmails = next;
      changes.ccEmails = { from: ticket.ccEmails, to: next };
    }
  }

  if (patch.priority !== undefined && patch.priority !== ticket.priority) {
    priority = patch.priority;
    data.priority = priority;
    changes.priority = { from: ticket.priority, to: priority };
    recomputeSla = true;
  }

  // ── Status ──
  let status: TicketStatus = patch.status ?? ticket.status;
  if (patch.status === "NEW" && ticket.status !== "NEW") {
    throw new ValidationError("Ein Ticket kann nicht auf „Neu“ zurückgesetzt werden.");
  }
  if (patch.status === undefined && ticket.status === "NEW" && assigneeId && !ticket.assigneeId) status = "OPEN";
  if ((status === "SOLVED" || status === "CLOSED") && !assigneeId && ctx.user) {
    // Wer ein nicht zugewiesenes Ticket löst, übernimmt es.
    assigneeId = ctx.user.id;
    data.assigneeId = assigneeId;
    changes.assigneeId = { from: ticket.assignee?.name ?? null, to: ctx.user.name };
    if (ticket.assigneeId === assigneeId) {
      // Die Anfrage wollte die Zuweisung entfernen, das Lösen weist aber wieder demselben Benutzer zu: keine Änderung.
      delete data.assigneeId;
      delete changes.assigneeId;
    }
  }
  if (status !== ticket.status) {
    // Pflicht beim Lösen (Verwaltung → Lösungsarten) – nur für Mitarbeiter, nicht für Regeln, Worker und Kundenportal.
    if ((status === "SOLVED" || (status === "CLOSED" && ticket.status !== "SOLVED")) && resolutionRequiredFor(ctx)) {
      const missing = missingResolution(await resolutionRequirement(), { codeId: resolutionCodeId, text: resolution });
      if (missing) throw new ResolutionRequiredError(missing, ticket.number);
    }
    data.status = status;
    data.statusChangedAt = now;
    changes.status = { from: ticket.status, to: status };
    const wasPaused = SLA_PAUSING_STATUSES.includes(ticket.status);
    const willPause = SLA_PAUSING_STATUSES.includes(status);
    if (wasPaused && !willPause && ticket.slaPausedAt) {
      // SLA-Pause beenden: pausierte Geschäftszeit verlängert die Lösungsfrist.
      const current = ticket.slaPolicyId ? await tx.slaPolicy.findUnique({ where: { id: ticket.slaPolicyId }, include: { targets: true } }) : null;
      if (current) pausedMinutes += businessMinutesBetween(ticket.slaPausedAt, now, withHolidays(current, await loadHolidayCalendar(tx)));
      data.slaPausedAt = null;
      data.slaPausedMinutes = pausedMinutes;
      recomputeSla = true;
    }
    if (!wasPaused && willPause) data.slaPausedAt = now;
    // Auswertung: Die Lösungszeit in Geschäftsminuten berechnet der Job `reports.metrics` neu, sobald sich `solvedAt` ändert.
    if (status === "SOLVED") {
      data.solvedAt = now;
      data.resolutionBusinessMinutes = null;
    }
    if (status === "CLOSED") {
      data.closedAt = now;
      if (!ticket.solvedAt) {
        data.solvedAt = now;
        data.resolutionBusinessMinutes = null;
      }
    }
    if (ticket.status === "SOLVED" && status !== "CLOSED") {
      data.solvedAt = null;
      data.resolutionBusinessMinutes = null;
      data.reopenCount = { increment: 1 };
    }
    if ((status === "SOLVED" || status === "CLOSED") && ticket.followUpAt && patch.followUpAt === undefined) {
      data.followUpAt = null;
      data.followUpNote = null;
      changes.followUpAt = { from: ticket.followUpAt.toISOString(), to: null };
    }
  }

  if (recomputeSla) {
    const policy = await loadSlaPolicy(tx, contractId);
    const target = policy?.targets.find((t) => t.priority === priority);
    data.slaPolicyId = policy?.id ?? null;
    if (policy && target) {
      if (!ticket.firstRespondedAt) data.firstResponseDueAt = addBusinessMinutes(ticket.createdAt, target.firstResponseMinutes, policy);
      data.resolutionDueAt = addBusinessMinutes(ticket.createdAt, target.resolutionMinutes + pausedMinutes, policy);
    } else {
      if (!ticket.firstRespondedAt) data.firstResponseDueAt = null;
      data.resolutionDueAt = null;
    }
  }

  // ── Tags ──
  let tagsChanged = false;
  if (patch.tags !== undefined) {
    const before = ticket.tags.map((t) => t.tag.name).sort();
    const after = [...new Set(patch.tags)].sort();
    if (JSON.stringify(before) !== JSON.stringify(after)) {
      tagsChanged = true;
      changes.tags = { from: before, to: after };
      const tagIds = await resolveTagIds(tx, after);
      await tx.ticketTag.deleteMany({ where: { ticketId: ticket.id } });
      if (tagIds.length) await tx.ticketTag.createMany({ data: tagIds.map((tagId) => ({ ticketId: ticket.id, tagId })) });
    }
  }

  const changed = Object.keys(changes);
  if (changed.length === 0) return [];

  // Auch reine Tag-Änderungen aktualisieren `updatedAt`.
  await tx.ticket.update({ where: { id: ticket.id }, data: tagsChanged && Object.keys(data).length === 0 ? { updatedAt: now } : data });

  if (changes.subject) await indexTicket(tx, { ...ticket, subject: String(changes.subject.to) });

  await audit(tx, ctx, { action: "ticket.update", entityType: "ticket", entityId: ticket.id, organizationId: ticket.organizationId, ticketId: ticket.id, changes, metadata: auditMetadata ?? null });
  await emit(tx, { type: "ticket.updated", ticketId: ticket.id, organizationId: ticket.organizationId, fields: changed, ...causedBy(ctx) });
  if (changes.assigneeId) {
    await emit(tx, { type: "ticket.assigned", ticketId: ticket.id, organizationId: ticket.organizationId, assigneeId, actorUserId: ctx.user?.id ?? null, ...causedBy(ctx) });
  }
  if (changes.status) {
    await emit(tx, { type: "ticket.status_changed", ticketId: ticket.id, organizationId: ticket.organizationId, from: ticket.status, to: status, by: ctx.actorType, ...causedBy(ctx) });
  }
  return changed;
}

/**
 * `options.auditMetadata`: Zusatzangaben im Audit-Eintrag, z. B. `{ source: "ai_suggestion", analysisId }`, wenn ein
 * Mitarbeiter einen KI-Vorschlag übernimmt (nicht über die API erreichbar). `options.db`: in der Transaktion des Aufrufers.
 */
export async function updateTicket(ctx: Ctx, ref: string, patch: TicketPatch, now = new Date(), options: { auditMetadata?: Record<string, unknown>; db?: Db } = {}) {
  assertCan(ctx, "ticket.write");
  return inTransaction(options.db ?? prisma, async (tx) => {
    const ticket = await loadTicket(tx, ctx, ref);
    const changed = await applyTicketPatch(tx, ctx, ticket, patch, now, options.auditMetadata);
    return { id: ticket.id, number: ticket.number, changed };
  });
}

/** Massenaktion: jedes Ticket in eigener Transaktion, damit einzelne Fehler die übrigen nicht blockieren. */
export async function bulkUpdateTickets(ctx: Ctx, input: BulkData) {
  assertCan(ctx, "ticket.write");
  const updated: string[] = [];
  const skipped: { id: string; number?: number; reason: string }[] = [];
  const { addTags, removeTags, ...direct } = input.changes;
  for (const ticketId of [...new Set(input.ticketIds)]) {
    try {
      await inTransaction(prisma, async (tx) => {
        const ticket = await loadTicket(tx, ctx, ticketId);
        const patch: TicketPatch = { ...direct };
        if (addTags?.length || removeTags?.length) {
          const tags = new Set(ticket.tags.map((t) => t.tag.name));
          addTags?.forEach((t) => tags.add(t));
          removeTags?.forEach((t) => tags.delete(t));
          patch.tags = [...tags];
        }
        await applyTicketPatch(tx, ctx, ticket, patch);
      });
      updated.push(ticketId);
    } catch (err) {
      if (err instanceof ConflictError || err instanceof ValidationError || err instanceof NotFoundError) {
        skipped.push({ id: ticketId, reason: err.message });
      } else {
        throw err;
      }
    }
  }
  return { updated: updated.length, skipped };
}

// ───────────────────────────── Nachrichten ─────────────────────────────

/**
 * Arten des Nachrichtenkerns: die drei der API sowie – nur intern erreichbar – die Weiterleitung an Dritte (`FORWARD`)
 * und die per E-Mail eingegangene Antwort eines Weiterleitungsempfängers (`FORWARD_REPLY`). Beide sind intern.
 */
type CoreKind = CommentKind | "FORWARD" | "FORWARD_REPLY";

type CommentCoreInput = {
  kind: CoreKind;
  bodyHtml: string;
  setStatus?: TicketStatus;
  authorUserId: string | null;
  authorContactId: string | null;
  /** Vorab hochgeladene, noch nicht zugeordnete Anhänge des Verfassers. */
  attachmentIds?: string[];
  /** Anzahl der Anhänge für das Protokoll, wenn sie der Aufrufer selbst anlegt (E-Mail-Eingang). */
  attachmentCount?: number;
  /** Öffentliche Antwort zusätzlich per E-Mail senden (Empfänger wie vom Mitarbeiter bestätigt). */
  email?: { to: string[]; cc: string[] };
  /** Nur bei FORWARD: E-Mail an die Weiterleitungsempfänger (Dritte) – zitierte Nachrichten und Anhänge des Tickets. */
  forwardMail?: { to: string[]; cc: string[]; ownHtml: string; quotes: ForwardQuote[]; attachmentIds: string[] };
  /** Weitere Ticketänderungen in derselben Protokollzeile (z. B. CC-Empfänger aus einer eingegangenen E-Mail). */
  extraPatch?: TicketPatch;
  /** Zusätzliche Angaben im Audit-Eintrag der Nachricht (z. B. die geplante Antwort, aus der sie entstand). */
  auditExtra?: Record<string, unknown>;
};

const INTERNAL_KINDS: ReadonlySet<CoreKind> = new Set(["INTERNAL_NOTE", "FORWARD", "FORWARD_REPLY"]);

function authorTypeFor(kind: CoreKind): AuthorType {
  if (kind === "CUSTOMER_MESSAGE") return "CONTACT";
  if (kind === "FORWARD_REPLY") return "THIRD_PARTY";
  return "AGENT";
}

/**
 * Kern für alle Nachrichten – öffentliche Antwort, interne Notiz, Kundennachricht und Weiterleitung, egal ob ein
 * Mitarbeiter sie erfasst oder der E-Mail-Eingang sie liefert: Statusregeln, SLA, Zeitstempel, Suchindex, Audit und
 * Ereignisse gelten einheitlich.
 */
async function addCommentCore(tx: Tx, ctx: Ctx, ticket: CoreTicket, input: CommentCoreInput, now: Date) {
  const internal = INTERNAL_KINDS.has(input.kind);
  // Geschlossene Tickets: nur noch interne Notizen – und Antworten Dritter, die eingehen, ohne etwas zu ändern.
  if (ticket.status === "CLOSED" && input.kind !== "INTERNAL_NOTE" && input.kind !== "FORWARD_REPLY") {
    throw new ConflictError(
      input.kind === "FORWARD"
        ? "Geschlossene Tickets können nicht weitergeleitet werden. Legen Sie ein Folgeticket an."
        : "Geschlossene Tickets können nicht mehr beantwortet werden. Legen Sie ein Folgeticket an.",
    );
  }
  if (ticket.status === "CLOSED" && input.setStatus) {
    throw new ConflictError("Der Status eines geschlossenen Tickets kann nicht geändert werden.");
  }
  if (input.email && input.kind !== "PUBLIC_REPLY") {
    // Zweite Sicherung neben der Datenbank (Trigger "MailMessage_guard"): Nur öffentliche Antworten verlassen das System –
    // Weiterleitungen nur über ihren eigenen Weg an Dritte (`forwardMail`).
    throw new ValidationError(input.kind === "INTERNAL_NOTE" ? "Interne Notizen können nicht per E-Mail versendet werden." : "Nur öffentliche Antworten können per E-Mail versendet werden.");
  }
  if (Boolean(input.forwardMail) !== (input.kind === "FORWARD")) {
    throw new ValidationError("Nur Weiterleitungen gehen per E-Mail an Dritte.");
  }

  const comment = await insertComment(tx, ticket, {
    visibility: internal ? "INTERNAL" : "PUBLIC",
    authorType: authorTypeFor(input.kind),
    authorUserId: input.kind === "CUSTOMER_MESSAGE" || input.kind === "FORWARD_REPLY" ? null : input.authorUserId,
    authorContactId: input.authorContactId,
    bodyHtml: input.bodyHtml,
    createdAt: now,
    forward: input.kind === "FORWARD" ? "FORWARD" : input.kind === "FORWARD_REPLY" ? "FORWARD_REPLY" : null,
    mentions: input.kind === "INTERNAL_NOTE",
  });
  // @Erwähnungen: Benachrichtigung in derselben Transaktion (nur erwähnte Mitarbeiter mit Zugriff auf das Ticket).
  const mentioned = input.kind === "INTERNAL_NOTE" && ctx.user ? await notifyMentions(tx, { ticket, commentId: comment.id, bodyHtml: comment.bodyHtml, author: ctx.user }) : [];

  const attachmentIds = input.attachmentIds ?? [];
  if (attachmentIds.length) {
    // Nur eigene, noch nicht zugeordnete Uploads dieses Tickets dürfen angehängt werden.
    const result = await tx.attachment.updateMany({
      where: { id: { in: attachmentIds }, ticketId: ticket.id, commentId: null, uploadedById: input.authorUserId },
      data: { commentId: comment.id },
    });
    if (result.count !== new Set(attachmentIds).size) {
      throw new ValidationError("Mindestens ein Anhang konnte nicht zugeordnet werden.");
    }
  }

  // E-Mail in derselben Transaktion vormerken: Was hier gespeichert wird, ist genau das, was der Mitarbeiter bestätigt hat.
  const mail = input.email ? await queueOutboundMail(tx, { ticket, comment, author: requireUser(ctx), recipients: input.email, now }) : null;
  const forwardMail = input.forwardMail
    ? await queueForwardMail(tx, { ticket, comment, author: requireUser(ctx), recipients: { to: input.forwardMail.to, cc: input.forwardMail.cc }, ownHtml: input.forwardMail.ownHtml, quotes: input.forwardMail.quotes, attachmentIds: input.forwardMail.attachmentIds, now })
    : null;

  // Zeitstempel und Folgeänderungen. Weiterleitungen und Antworten Dritter sind keine Antworten an den Kunden:
  // erste Reaktion (SLA), letzte Antwort und Kundennachricht bleiben unverändert.
  const stamps: Prisma.TicketUncheckedUpdateInput = { updatedAt: now };
  const patch: TicketPatch = { ...input.extraPatch };
  if (input.setStatus) patch.status = input.setStatus;
  if (input.kind === "PUBLIC_REPLY") {
    stamps.lastAgentReplyAt = now;
    if (!ticket.firstRespondedAt) stamps.firstRespondedAt = now;
    if (!ticket.assigneeId && input.authorUserId) patch.assigneeId = input.authorUserId; // Wer antwortet, übernimmt.
    if (!input.setStatus && ticket.status === "NEW") patch.status = "OPEN";
    // Die verwendeten CC-Empfänger sind die Vorgabe für die nächste Antwort.
    if (mail) patch.ccEmails = mail.recipients.cc;
  }
  if (input.kind === "CUSTOMER_MESSAGE") {
    stamps.lastCustomerMessageAt = now;
    // Geplante Antworten nicht mehr automatisch senden: Der Kunde hat inzwischen geschrieben (scheduled.ts).
    await pauseScheduledRepliesForCustomerMessage(tx, ctx, ticket, now);
    if (!input.setStatus && (SLA_PAUSING_STATUSES.includes(ticket.status) || ticket.status === "SOLVED")) patch.status = "OPEN";
  }
  // Der Dritte hat geantwortet: Das Warten ist vorbei, die Lösungsfrist läuft weiter.
  if (input.kind === "FORWARD_REPLY" && !input.setStatus && ticket.status === "WAITING_THIRD_PARTY") patch.status = "OPEN";
  await tx.ticket.update({ where: { id: ticket.id }, data: stamps });

  if (forwardMail) {
    // Protokoll der Weiterleitung: Empfänger und Umfang, nicht der Text.
    await audit(tx, ctx, {
      action: "ticket.forward",
      entityType: "comment",
      entityId: comment.id,
      organizationId: ticket.organizationId,
      ticketId: ticket.id,
      metadata: {
        mailMessageId: forwardMail.id,
        mailTo: forwardMail.recipients.to,
        mailCc: forwardMail.recipients.cc,
        subject: forwardMail.subject,
        quotedMessages: input.forwardMail!.quotes.length,
        attachments: input.forwardMail!.attachmentIds.length,
      },
    });
  } else {
    await audit(tx, ctx, {
      action: "comment.create",
      entityType: "comment",
      entityId: comment.id,
      organizationId: ticket.organizationId,
      ticketId: ticket.id,
      metadata: {
        kind: input.kind,
        visibility: comment.visibility,
        attachments: input.attachmentCount ?? attachmentIds.length,
        ...(mail ? { mailTo: mail.recipients.to, mailCc: mail.recipients.cc } : {}),
        ...(mentioned.length ? { mentioned: mentioned.length } : {}),
        ...input.auditExtra,
      },
    });
  }
  await emit(tx, {
    type: "comment.created",
    ticketId: ticket.id,
    organizationId: ticket.organizationId,
    commentId: comment.id,
    visibility: comment.visibility,
    authorType: comment.authorType,
  });
  // Weiterleitung sofort senden lassen (der Handler für `comment.created` sendet nur öffentliche Antworten).
  if (forwardMail) await emit(tx, { type: "mail.queued", ticketId: ticket.id, organizationId: ticket.organizationId, mailMessageId: forwardMail.id });

  if (Object.keys(patch).length) {
    const fresh = await loadTicket(tx, ctx, ticket.id);
    await applyTicketPatch(tx, ctx, fresh, patch, now);
  }
  return { comment, mailMessageId: mail?.id ?? forwardMail?.id ?? null };
}

export async function addComment(ctx: Ctx, ref: string, input: CommentData, now = new Date()) {
  assertCan(ctx, "ticket.write");
  return inTransaction(prisma, (tx) => addCommentInTransaction(tx, ctx, ref, input, now));
}

/**
 * Wie `addComment`, aber in der Transaktion des Aufrufers – für das Senden einer geplanten Antwort
 * (scheduled.ts: Nachricht anlegen und geplante Antwort als gesendet markieren in einem Schritt).
 * `options.scheduledReplyId` steht dann im Audit-Eintrag der Nachricht.
 */
export async function addCommentInTransaction(tx: Tx, ctx: Ctx, ref: string, input: CommentData, now = new Date(), options: { scheduledReplyId?: string } = {}) {
  assertCan(ctx, "ticket.write");
  const user = requireUser(ctx);
  const ticket = await loadTicket(tx, ctx, ref);
  if (input.kind === "PUBLIC_REPLY" && input.composeStartedAt && !input.confirmCollision) await assertNoReplyCollision(tx, ticket.id, user.id, new Date(input.composeStartedAt));

  let authorContactId: string | null = null;
  if (input.kind === "CUSTOMER_MESSAGE") {
    authorContactId = input.contactId ?? ticket.contactId;
    if (!authorContactId) throw new ValidationError("Für eine Kundennachricht muss ein Ansprechpartner am Ticket hinterlegt sein.");
    const contact = await tx.contact.findFirst({ where: { id: authorContactId, organizationId: ticket.organizationId } });
    if (!contact) throw new ValidationError("Der Ansprechpartner gehört nicht zu diesem Kunden.");
  }

  const { comment, mailMessageId } = await addCommentCore(
    tx,
    ctx,
    ticket,
    {
      kind: input.kind,
      bodyHtml: input.bodyHtml,
      setStatus: input.setStatus,
      authorUserId: user.id,
      authorContactId,
      attachmentIds: input.attachmentIds,
      email: input.email?.send ? { to: input.email.to, cc: input.email.cc } : undefined,
      auditExtra: options.scheduledReplyId ? { scheduledReplyId: options.scheduledReplyId } : undefined,
    },
    now,
  );
  return { id: comment.id, visibility: comment.visibility, mailMessageId };
}

/**
 * Kollisionserkennung: Hat ein anderer Mitarbeiter öffentlich geantwortet, seit der Aufrufer begonnen hat zu schreiben?
 * Dann 409 `reply_collision` mit Name und Zeitpunkt – die Oberfläche fragt „trotzdem senden?“ und sendet erneut mit
 * `confirmCollision`. Geplante, noch nicht gesendete Antworten zählen nicht (sie sind noch keine Nachricht).
 */
async function assertNoReplyCollision(tx: Tx, ticketId: string, userId: string, since: Date) {
  const other = await tx.comment.findFirst({
    where: { ticketId, visibility: "PUBLIC", authorType: "AGENT", authorUserId: { not: userId }, createdAt: { gt: since } },
    orderBy: { createdAt: "desc" },
    select: { createdAt: true, authorUser: { select: { name: true } } },
  });
  if (!other) return;
  const name = other.authorUser?.name ?? "einem Kollegen";
  throw new AppError("reply_collision", `Neue Antwort von ${name} seit Sie begonnen haben – trotzdem senden?`, 409, { authorName: name, at: other.createdAt.toISOString() });
}

/**
 * E-Mail-Eingang: Kundennachricht zu einem bestehenden Ticket – in der Transaktion des Aufrufers und mit dessen
 * Kontext (Worker bei der Synchronisation, Mitarbeiter bei der manuellen Zuordnung). Anders als bei der manuellen
 * Erfassung darf der Verfasser unbekannt sein (`authorContactId: null`); die Absenderangaben stehen dann an der E-Mail.
 */
export async function addInboundCustomerMessage(
  tx: Tx,
  ctx: Ctx,
  ticketId: string,
  input: { bodyHtml: string; authorContactId: string | null; attachmentCount: number; addCcEmails?: string[] },
  now: Date,
) {
  assertCan(ctx, "ticket.write");
  const ticket = await loadTicket(tx, ctx, ticketId);
  if (input.authorContactId && !(await tx.contact.findFirst({ where: { id: input.authorContactId, organizationId: ticket.organizationId }, select: { id: true } }))) {
    throw new ValidationError("Der Ansprechpartner gehört nicht zu diesem Kunden.");
  }
  const ccEmails = input.addCcEmails?.length ? [...new Set([...ticket.ccEmails, ...input.addCcEmails])].slice(0, MAX_TICKET_CC_EMAILS) : undefined;
  const { comment } = await addCommentCore(
    tx,
    ctx,
    ticket,
    { kind: "CUSTOMER_MESSAGE", bodyHtml: input.bodyHtml, authorUserId: null, authorContactId: input.authorContactId, attachmentCount: input.attachmentCount, extraPatch: ccEmails ? { ccEmails } : undefined },
    now,
  );
  return { commentId: comment.id, ticket: { id: ticket.id, number: ticket.number, subject: ticket.subject, organizationId: ticket.organizationId, assigneeId: ticket.assigneeId } };
}

/**
 * Weiterleitung an Dritte (z. B. Hersteller-Support): eine interne Nachricht mit dem eigenen Text des Mitarbeiters und
 * eine E-Mail ausschließlich an die angegebenen Empfänger – mit den gewählten Nachrichten des Tickets als Zitat und den
 * gewählten Anhängen des Tickets. Keine Antwort an den Kunden: erste Reaktion, letzte Antwort und Bearbeiter bleiben
 * unverändert; auf Wunsch wechselt der Status auf „Wartet auf Dritte“ (Lösungsfrist pausiert).
 */
export async function forwardTicket(ctx: Ctx, ref: string, input: ForwardData, now = new Date()) {
  assertCan(ctx, "ticket.write");
  const user = requireUser(ctx);
  return inTransaction(prisma, async (tx) => {
    const ticket = await loadTicket(tx, ctx, ref);

    // Zitiert werden nur öffentliche Nachrichten dieses Tickets (Kundennachrichten und Antworten) – nie interne Notizen.
    const quoteIds = [...new Set(input.quoteCommentIds)];
    const quoted = quoteIds.length
      ? await tx.comment.findMany({
          where: { id: { in: quoteIds }, ticketId: ticket.id, visibility: "PUBLIC", authorType: { in: ["CONTACT", "AGENT"] } },
          orderBy: [{ createdAt: "asc" }, { id: "asc" }],
          select: {
            bodyHtml: true,
            createdAt: true,
            authorType: true,
            authorUser: { select: { name: true } },
            authorContact: { select: { firstName: true, lastName: true, email: true } },
            mailMessages: { select: { direction: true, fromAddress: true, fromName: true, staffForward: true, forwardOrigin: true }, take: 1 },
          },
        })
      : [];
    if (quoted.length !== quoteIds.length) throw new ValidationError("Zitiert werden können nur Kundennachrichten und öffentliche Antworten dieses Tickets.");
    const quotes: ForwardQuote[] = quoted.map((c) => {
      const row = c.mailMessages[0]?.direction === "INBOUND" ? c.mailMessages[0] : null;
      // Von einem Mitarbeiter weitergeleitete E-Mail: Absender im Zitat ist der ursprüngliche Absender.
      const original = row?.staffForward ? parseStoredForwardOrigin(row.forwardOrigin)?.from : null;
      const inbound = row ? (original ? { fromAddress: original.address, fromName: original.name ?? null } : row) : null;
      const name = c.authorType === "CONTACT" ? (contactName(c.authorContact) ?? inbound?.fromName ?? null) : (c.authorUser?.name ?? null);
      const address = c.authorType === "CONTACT" ? (inbound?.fromAddress ?? c.authorContact?.email ?? null) : null;
      return { from: { name, address }, sentAt: c.createdAt, bodyHtml: c.bodyHtml };
    });

    // Eigener Text ist freiwillig; im Ticket steht dann ein Hinweis statt einer leeren Nachricht.
    const ownHtml = sanitizeRichText(input.bodyHtml ?? "");
    const hasOwnText = htmlToText(ownHtml).trim().length > 0;
    const { comment, mailMessageId } = await addCommentCore(
      tx,
      ctx,
      ticket,
      {
        kind: "FORWARD",
        bodyHtml: hasOwnText ? ownHtml : "<p><em>Ohne eigenen Text weitergeleitet.</em></p>",
        setStatus: input.setWaitingThirdParty ? "WAITING_THIRD_PARTY" : undefined,
        authorUserId: user.id,
        authorContactId: null,
        forwardMail: { to: input.to, cc: input.cc, ownHtml: hasOwnText ? ownHtml : "", quotes, attachmentIds: [...new Set(input.attachmentIds)] },
      },
      now,
    );
    return { id: comment.id, visibility: comment.visibility, mailMessageId: mailMessageId! };
  });
}

/**
 * E-Mail-Eingang: Antwort eines Weiterleitungsempfängers (Dritter) – als interne Nachricht, nicht als Kundennachricht.
 * Am Kundenstand ändert sich nichts (keine Kundennachricht, keine Wiedereröffnung, keine Eingangsbestätigung); nur ein
 * Ticket im Status „Wartet auf Dritte“ wird wieder „Offen“. Auch geschlossene Tickets nehmen die Antwort auf.
 */
export async function addInboundForwardReply(tx: Tx, ctx: Ctx, ticketId: string, input: { bodyHtml: string; attachmentCount: number }, now: Date) {
  assertCan(ctx, "ticket.write");
  const ticket = await loadTicket(tx, ctx, ticketId);
  const { comment } = await addCommentCore(tx, ctx, ticket, { kind: "FORWARD_REPLY", bodyHtml: input.bodyHtml, authorUserId: null, authorContactId: null, attachmentCount: input.attachmentCount }, now);
  return { commentId: comment.id, ticket: { id: ticket.id, number: ticket.number, subject: ticket.subject, organizationId: ticket.organizationId, assigneeId: ticket.assigneeId } };
}

/**
 * E-Mail-Eingang: interne Notiz eines Mitarbeiters aus einer E-Mail, die er an das Postfach weitergeleitet hat (sein
 * eigener Text über der weitergeleiteten Nachricht bzw. die ganze Weiterleitung, siehe modules/mail/forwarded.ts) –
 * in der Transaktion des Aufrufers. Verfasser ist der weiterleitende Mitarbeiter, nicht der Handelnde des Kontexts.
 */
export async function addInboundStaffNote(tx: Tx, ctx: Ctx, ticketId: string, input: { bodyHtml: string; authorUserId: string; attachmentCount: number }, now: Date) {
  assertCan(ctx, "ticket.write");
  const ticket = await loadTicket(tx, ctx, ticketId);
  // Erwähnungen gibt es in E-Mails nicht: Der Text wird vorab ohne sie bereinigt.
  const { comment } = await addCommentCore(tx, ctx, ticket, { kind: "INTERNAL_NOTE", bodyHtml: sanitizeRichText(input.bodyHtml), authorUserId: input.authorUserId, authorContactId: null, attachmentCount: input.attachmentCount, auditExtra: { source: "E-Mail-Weiterleitung" } }, now);
  return { commentId: comment.id, ticket: { id: ticket.id, number: ticket.number, subject: ticket.subject, organizationId: ticket.organizationId, assigneeId: ticket.assigneeId } };
}

/** Interne Systemnotiz (z. B. „E-Mail konnte nicht zugestellt werden“) – in der Transaktion des Aufrufers. */
export async function addSystemNote(tx: Tx, ticket: { id: string; subject: string; organizationId: string }, text: string, now = new Date(), options: { createdAt?: Date } = {}) {
  const comment = await systemNote(tx, ticket, text, options.createdAt);
  await tx.ticket.update({ where: { id: ticket.id }, data: { updatedAt: now } });
  return { commentId: comment.id };
}

/**
 * Automatische Eingangsbestätigung als öffentliche Nachricht des Systems – in der Transaktion des E-Mail-Eingangs.
 * Sie ist keine Antwort eines Mitarbeiters: Erste Reaktion (SLA), letzte Antwort, Status und Bearbeiter bleiben
 * unverändert. Der Standardtext kommt nicht in den Suchindex – er stünde sonst in jedem Ticket.
 */
export async function addAcknowledgementComment(tx: Tx, ticket: { id: string; organizationId: string }, bodyHtml: string, now: Date, what = "der Eingangsbestätigung") {
  const clean = sanitizeRichText(bodyHtml);
  const bodyText = htmlToText(clean);
  if (!bodyText) throw new ValidationError(`Der Text ${what} ist leer.`);
  return tx.comment.create({
    data: { ticketId: ticket.id, organizationId: ticket.organizationId, visibility: "PUBLIC", authorType: "SYSTEM", bodyHtml: clean, bodyText, createdAt: now },
    select: { id: true, bodyHtml: true },
  });
}

// ───────────────────────────── Kundenportal ─────────────────────────────
//
// Der Ansprechpartner handelt mit eigenem Kontext (`contactCtx`, actorType CONTACT): ohne Mitarbeiterrechte, Kundenumfang
// = seine Firma. Welche Tickets er sehen darf, prüft modules/portal (eigene bzw. alle der Firma) – hier wird es für
// jeden schreibenden Zugriff erneut erzwungen. Statusregeln, SLA, Suchindex, Audit und Ereignisse gelten wie für eine
// Kundennachricht per E-Mail.

function requireContact(ctx: Ctx): PortalContact {
  if (ctx.actorType !== "CONTACT" || !ctx.contact) throw new ForbiddenError();
  return ctx.contact;
}

/** Tickets, die ein Ansprechpartner im Portal sehen darf (siehe docs/PORTAL.md, „Was Kunden sehen“). */
export function contactTicketWhere(contact: PortalContact): Prisma.TicketWhereInput {
  return {
    organizationId: contact.organizationId,
    deletedAt: null,
    // Eigene Tickets – auch solche, in die ein eigenes Ticket zusammengeführt wurde (dorthin sind seine Nachrichten gewandert).
    ...(contact.seesAllCompanyTickets ? {} : { OR: [{ contactId: contact.id }, { mergedFrom: { some: { contactId: contact.id } } }] }),
  };
}

async function loadContactTicket(tx: Tx, ctx: Ctx, contact: PortalContact, number: number): Promise<CoreTicket> {
  const ticket = await tx.ticket.findFirst({ where: { AND: [{ number }, contactTicketWhere(contact), orgScopeWhere(ctx)] }, include: coreInclude });
  if (!ticket) throw new NotFoundError("Ticket");
  return ticket;
}

/** Kundenportal: neues Ticket des angemeldeten Ansprechpartners (Kanal „Kundenportal“). In der Transaktion des Aufrufers. */
export async function createTicketForContact(
  tx: Tx,
  ctx: Ctx,
  input: { subject: string; descriptionHtml: string; requestedPriority: TicketPriority | null },
  now = new Date(),
) {
  const contact = requireContact(ctx);
  return createTicketCore(
    ctx,
    {
      subject: input.subject,
      descriptionHtml: input.descriptionHtml,
      organizationId: contact.organizationId,
      contactId: contact.id,
      // Die Priorität legt das Support-Team fest; der Wunsch des Kunden steht daneben.
      priority: "NORMAL",
      requestedPriority: input.requestedPriority,
      channel: "PORTAL",
      tags: [],
    } as CreateTicketData & { requestedPriority: TicketPriority | null },
    now,
    { db: tx, fromCustomer: true },
  );
}

/**
 * Kundenportal: Antwort des Ansprechpartners – eine Kundennachricht wie per E-Mail. Sie öffnet wartende, zurückgestellte
 * und gelöste Tickets wieder; geschlossene Tickets nehmen keine Antwort mehr an. In der Transaktion des Aufrufers.
 */
export async function addContactReply(tx: Tx, ctx: Ctx, number: number, input: { bodyHtml: string; attachmentCount: number }, now = new Date()) {
  const contact = requireContact(ctx);
  const ticket = await loadContactTicket(tx, ctx, contact, number);
  if (ticket.mergedIntoId) throw new ConflictError("Dieses Ticket wurde mit einem anderen zusammengeführt. Bitte antworten Sie dort.");
  if (ticket.status === "CLOSED") throw new ConflictError("Dieses Ticket ist abgeschlossen. Bitte eröffnen Sie für Ihr Anliegen ein neues Ticket.");
  const { comment } = await addCommentCore(tx, ctx, ticket, { kind: "CUSTOMER_MESSAGE", bodyHtml: input.bodyHtml, authorUserId: null, authorContactId: contact.id, attachmentCount: input.attachmentCount }, now);
  return { commentId: comment.id, ticket: { id: ticket.id, number: ticket.number, subject: ticket.subject, organizationId: ticket.organizationId, assigneeId: ticket.assigneeId } };
}

/** Kundenportal: „Problem gelöst“ – setzt den Status „Gelöst“ (protokolliert mit dem Ansprechpartner als Handelndem). */
export async function markSolvedByContact(tx: Tx, ctx: Ctx, number: number, now = new Date()) {
  const contact = requireContact(ctx);
  const ticket = await loadContactTicket(tx, ctx, contact, number);
  if (ticket.mergedIntoId) throw new ConflictError("Dieses Ticket wurde mit einem anderen zusammengeführt.");
  if (ticket.status === "SOLVED" || ticket.status === "CLOSED") throw new ConflictError("Dieses Ticket ist bereits erledigt.");
  await applyTicketPatch(tx, ctx, ticket, { status: "SOLVED" }, now, { source: "portal" });
  return { id: ticket.id, number: ticket.number, subject: ticket.subject, organizationId: ticket.organizationId, assigneeId: ticket.assigneeId };
}

// ───────────────────────────── Zusammenführen & Verknüpfen ─────────────────────────────

async function systemNote(tx: Tx, ticket: { id: string; subject: string; organizationId: string }, text: string, createdAt?: Date) {
  return insertComment(tx, ticket, { visibility: "INTERNAL", authorType: "SYSTEM", bodyHtml: `<p>${text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;")}</p>`, createdAt });
}

/**
 * Führt `sourceRef` in `targetRef` zusammen: Nachrichten, Anhänge und Zeitbuchungen wandern
 * zum Zielticket, das Quellticket wird geschlossen. Nur innerhalb desselben Kunden möglich.
 */
export async function mergeTickets(ctx: Ctx, sourceRef: string, targetRef: string, now = new Date()) {
  assertCan(ctx, "ticket.write");
  return inTransaction(prisma, async (tx) => {
    const source = await loadTicket(tx, ctx, sourceRef);
    const target = await loadTicket(tx, ctx, targetRef);
    if (source.id === target.id) throw new ValidationError("Ein Ticket kann nicht mit sich selbst zusammengeführt werden.");
    if (source.organizationId !== target.organizationId) {
      throw new ValidationError("Tickets unterschiedlicher Kunden können nicht zusammengeführt werden.");
    }
    if (source.mergedIntoId) throw new ConflictError(`Ticket #${source.number} wurde bereits zusammengeführt.`);
    if (source.status === "CLOSED") throw new ConflictError(`Ticket #${source.number} ist geschlossen und kann nicht zusammengeführt werden.`);
    if (target.status === "CLOSED" || target.mergedIntoId) throw new ConflictError(`Zielticket #${target.number} ist geschlossen.`);
    await moveTimers(tx, source.id, target.id, now);

    // Nachrichten umhängen; Anhänge an Nachrichten folgen über den zusammengesetzten Fremdschlüssel.
    await tx.comment.updateMany({ where: { ticketId: source.id }, data: { ticketId: target.id } });
    // E-Mails folgen ihrer Nachricht über den zusammengesetzten Fremdschlüssel; das Update erfasst die übrigen.
    await tx.mailMessage.updateMany({ where: { ticketId: source.id }, data: { ticketId: target.id } });
    await tx.attachment.updateMany({ where: { ticketId: source.id }, data: { ticketId: target.id } });
    await tx.timeEntry.updateMany({ where: { ticketId: source.id }, data: { ticketId: target.id } });
    // Geplante Antworten („Später senden“) gehen mit – sie würden sonst am geschlossenen Quellticket scheitern.
    await tx.scheduledReply.updateMany({ where: { ticketId: source.id }, data: { ticketId: target.id } });
    await tx.searchDocument.updateMany({ where: { ticketId: source.id, sourceType: "COMMENT" }, data: { ticketId: target.id, title: target.subject } });
    // Das Zielticket hat jetzt mehr Inhalt: Embedding neu berechnen.
    await markTicketForEmbedding(tx, target.id);

    const tagIds = new Set([...target.tags, ...source.tags].map((t) => t.tag.id));
    await tx.ticketTag.createMany({ data: [...tagIds].map((tagId) => ({ ticketId: target.id, tagId })), skipDuplicates: true });

    await tx.ticket.update({
      where: { id: source.id },
      data: { status: "CLOSED", statusChangedAt: now, mergedIntoId: target.id, closedAt: now, solvedAt: source.solvedAt ?? now, followUpAt: null, followUpNote: null, slaPausedAt: null },
    });
    const ccEmails = [...new Set([...target.ccEmails, ...source.ccEmails])].slice(0, MAX_TICKET_CC_EMAILS);
    await tx.ticket.update({ where: { id: target.id }, data: { updatedAt: now, ccEmails } });

    await systemNote(tx, source, `Dieses Ticket wurde in Ticket #${target.number} zusammengeführt.`);
    await systemNote(tx, target, `Ticket #${source.number} „${source.subject}“ wurde in dieses Ticket zusammengeführt.`);
    await recomputeBillingStatus(tx, source.id);
    await recomputeBillingStatus(tx, target.id);

    for (const t of [source, target]) {
      await audit(tx, ctx, {
        action: "ticket.merge",
        entityType: "ticket",
        entityId: t.id,
        organizationId: t.organizationId,
        ticketId: t.id,
        metadata: { sourceNumber: source.number, targetNumber: target.number, role: t.id === source.id ? "source" : "target" },
      });
    }
    await emit(tx, { type: "ticket.merged", ticketId: source.id, organizationId: source.organizationId, intoTicketId: target.id });
    return { sourceId: source.id, targetId: target.id, targetNumber: target.number };
  });
}

/**
 * Timer wandern beim Zusammenführen mit. Hat ein Benutzer auf beiden Tickets einen Timer,
 * wird die bisher gemessene Zeit im Timer des Zieltickets zusammengefasst.
 */
async function moveTimers(tx: Tx, sourceId: string, targetId: string, now: Date) {
  const timers = await tx.timer.findMany({ where: { ticketId: sourceId } });
  for (const timer of timers) {
    const measured = timer.accumulatedSeconds + (timer.state === "RUNNING" && timer.lastResumedAt ? Math.max(0, Math.floor((now.getTime() - timer.lastResumedAt.getTime()) / 1000)) : 0);
    const existing = await tx.timer.findUnique({ where: { userId_ticketId: { userId: timer.userId, ticketId: targetId } } });
    if (!existing) {
      await tx.timer.update({ where: { id: timer.id }, data: { ticketId: targetId } });
      continue;
    }
    // Erst löschen (höchstens ein laufender Timer je Benutzer), dann die Zeit übertragen.
    await tx.timer.delete({ where: { id: timer.id } });
    await tx.timer.update({
      where: { id: existing.id },
      data: {
        accumulatedSeconds: existing.accumulatedSeconds + measured,
        startedAt: timer.startedAt < existing.startedAt ? timer.startedAt : existing.startedAt,
        ...(timer.state === "RUNNING" ? { state: "RUNNING" as const, lastResumedAt: now } : {}),
      },
    });
  }
}

export async function linkTickets(ctx: Ctx, sourceRef: string, targetRef: string, type: LinkType) {
  assertCan(ctx, "ticket.write");
  return inTransaction(prisma, async (tx) => {
    // Beide Tickets müssen im Kundenumfang des Benutzers liegen.
    const source = await loadTicket(tx, ctx, sourceRef);
    const target = await loadTicket(tx, ctx, targetRef);
    if (source.id === target.id) throw new ValidationError("Ein Ticket kann nicht mit sich selbst verknüpft werden.");
    const existing = await tx.ticketLink.findFirst({
      where: { type, OR: [{ sourceId: source.id, targetId: target.id }, ...(type === "RELATES_TO" ? [{ sourceId: target.id, targetId: source.id }] : [])] },
    });
    if (existing) throw new ConflictError("Diese Verknüpfung besteht bereits.");
    const link = await tx.ticketLink.create({ data: { sourceId: source.id, targetId: target.id, type, createdById: ctx.user?.id ?? null } });
    for (const [t, other] of [[source, target], [target, source]] as const) {
      await audit(tx, ctx, {
        action: "ticket.link",
        entityType: "ticket",
        entityId: t.id,
        organizationId: t.organizationId,
        ticketId: t.id,
        metadata: { type, otherNumber: other.number, otherOrganizationId: other.organizationId, direction: t.id === source.id ? "out" : "in" },
      });
    }
    return { id: link.id };
  });
}

export async function unlinkTickets(ctx: Ctx, ticketRef: string, linkId: string) {
  assertCan(ctx, "ticket.write");
  return inTransaction(prisma, async (tx) => {
    const ticket = await loadTicket(tx, ctx, ticketRef);
    const link = await tx.ticketLink.findFirst({
      where: { id: linkId, OR: [{ sourceId: ticket.id }, { targetId: ticket.id }] },
      include: { source: { select: { id: true, number: true, organizationId: true } }, target: { select: { id: true, number: true, organizationId: true } } },
    });
    // Beide Enden müssen im Kundenumfang liegen – wie beim Anlegen der Verknüpfung.
    if (!link || !hasOrgAccess(ctx.scope, link.source.organizationId) || !hasOrgAccess(ctx.scope, link.target.organizationId)) {
      throw new NotFoundError("Verknüpfung");
    }
    await tx.ticketLink.delete({ where: { id: link.id } });
    for (const [t, other] of [[link.source, link.target], [link.target, link.source]] as const) {
      await audit(tx, ctx, {
        action: "ticket.unlink",
        entityType: "ticket",
        entityId: t.id,
        organizationId: t.organizationId,
        ticketId: t.id,
        metadata: { type: link.type, otherNumber: other.number, otherOrganizationId: other.organizationId },
      });
    }
  });
}

/**
 * Für Hintergrundprozesse: Änderungen ohne Benutzerkontext (z. B. Wiedervorlage, Auto-Schließen, Regeln).
 * `options.db`: in der Transaktion des Aufrufers; `options.auditMetadata`: z. B. `{ source: "rule", ruleId, ruleName }`.
 */
export async function systemUpdateTicket(ctx: Ctx, ticketId: string, patch: TicketPatch, now = new Date(), options: { db?: Db; auditMetadata?: Record<string, unknown> } = {}): Promise<string[]> {
  return inTransaction(options.db ?? prisma, async (tx) => {
    const ticket = await tx.ticket.findUnique({ where: { id: ticketId }, include: coreInclude });
    if (!ticket) throw new NotFoundError("Ticket");
    assertNotInTrash(ticket);
    return applyTicketPatch(tx, ctx, ticket, patch, now, options.auditMetadata);
  });
}

/**
 * Nachricht einer Regel (modules/automation) – in der Transaktion der Regel: eine interne Notiz oder die öffentliche
 * Nachricht einer automatischen Erinnerung (deren E-Mail merkt `mail/rule-mail.ts` vor). Verfasser ist das System,
 * die Nachricht trägt Kennung und Namen der Regel (CHECK "Comment_rule_is_system"). Wie die Eingangsbestätigung
 * zählt sie nie als Antwort eines Mitarbeiters: Erste Reaktion, letzte Antwort, Status und Bearbeiter bleiben unverändert.
 */
export async function addRuleComment(
  tx: Tx,
  ctx: Ctx,
  ticket: { id: string; subject: string; organizationId: string },
  input: { visibility: CommentVisibility; bodyHtml: string; rule: { id: string; name: string }; now: Date; auditMetadata?: Record<string, unknown> },
) {
  const bodyHtml = sanitizeRichText(input.bodyHtml);
  const bodyText = htmlToText(bodyHtml);
  if (!bodyText) throw new ValidationError("Der Text der Regel ist leer.");
  const comment = await tx.comment.create({
    data: { ticketId: ticket.id, organizationId: ticket.organizationId, visibility: input.visibility, authorType: "SYSTEM", bodyHtml, bodyText, ruleId: input.rule.id, ruleName: input.rule.name, createdAt: input.now },
    select: { id: true, bodyHtml: true, visibility: true },
  });
  // Interne Notizen sind auffindbar wie andere Notizen; der Standardtext einer Erinnerung stünde sonst in vielen Tickets.
  if (input.visibility === "INTERNAL") {
    await indexDocument(tx, { sourceType: "COMMENT", sourceId: comment.id, organizationId: ticket.organizationId, ticketId: ticket.id, visibility: "INTERNAL", title: ticket.subject, content: bodyText });
  }
  await tx.ticket.update({ where: { id: ticket.id }, data: { updatedAt: input.now } });
  await audit(tx, ctx, {
    action: "comment.create",
    entityType: "comment",
    entityId: comment.id,
    organizationId: ticket.organizationId,
    ticketId: ticket.id,
    metadata: { kind: input.visibility === "INTERNAL" ? "INTERNAL_NOTE" : "PUBLIC_REPLY", visibility: input.visibility, attachments: 0, source: "rule", ruleId: input.rule.id, ruleName: input.rule.name, ...input.auditMetadata },
  });
  await emit(tx, { type: "comment.created", ticketId: ticket.id, organizationId: ticket.organizationId, commentId: comment.id, visibility: input.visibility, authorType: "SYSTEM", ...causedBy(ctx) });
  return comment;
}

/**
 * Hebt Zuweisungen offener Tickets auf, auf deren Kunden der Benutzer keinen Zugriff (mehr) hat –
 * z. B. nachdem sein Zugriff auf bestimmte Kunden beschränkt wurde.
 */
export async function unassignOutOfScope(ctx: Ctx, userId: string, allowedOrganizationIds: string[]): Promise<number> {
  const tickets = await prisma.ticket.findMany({
    // Tickets im Papierkorb nicht: Beim Wiederherstellen wird die Zuweisung ohnehin geprüft.
    where: { assigneeId: userId, status: { not: "CLOSED" }, organizationId: { notIn: allowedOrganizationIds }, deletedAt: null },
    select: { id: true },
  });
  for (const ticket of tickets) await systemUpdateTicket(ctx, ticket.id, { assigneeId: null });
  return tickets.length;
}
