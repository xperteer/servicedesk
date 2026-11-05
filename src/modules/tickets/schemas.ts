import { z } from "zod";
import { BillingStatus, LinkType, TicketChannel, TicketPriority, TicketStatus } from "@/generated/prisma/enums";
import { normalizeAddress } from "@/modules/mail/addresses";

/** Eingabe- und Filterschemata des Ticketmoduls – gemeinsam für API, Services und Oberfläche. */

const id = z.string().min(1).max(64);
/** Höchstlänge der Lösung (Beschreibung) eines Tickets. */
export const RESOLUTION_MAX = 5000;
const isoDate = z.iso.datetime({ offset: true });
const tagName = z
  .string()
  .trim()
  .toLowerCase()
  .min(1)
  .max(40)
  .regex(/^[\p{L}\p{N}][\p{L}\p{N}_\-.]*$/u, "Tags dürfen nur Buchstaben, Ziffern, Punkt, Binde- und Unterstrich enthalten.");

/** E-Mail-Adresse: syntaktisch geprüft und klein geschrieben. */
const emailAddress = z
  .string()
  .max(254)
  .transform((value, ctx) => {
    const address = normalizeAddress(value);
    if (!address) {
      ctx.addIssue({ code: "custom", message: `„${value.slice(0, 100)}“ ist keine gültige E-Mail-Adresse.` });
      return z.NEVER;
    }
    return address;
  });
const emailList = (max: number) =>
  z
    .array(emailAddress)
    .max(max)
    .transform((list) => [...new Set(list)]);

export const ticketStatusSchema = z.enum(TicketStatus);
/** Kanäle, die Mitarbeiter wählen können. „MONITORING“ setzt nur das Monitoring selbst (kein Vortäuschen über die API). */
export const USER_TICKET_CHANNELS = ["MANUAL", "PHONE", "EMAIL", "API", "PORTAL"] as const satisfies readonly TicketChannel[];
const userChannelSchema = z.enum(USER_TICKET_CHANNELS);
export const ticketPrioritySchema = z.enum(TicketPriority);

export const createTicketSchema = z.object({
  subject: z.string().trim().min(3, "Der Betreff muss mindestens 3 Zeichen haben.").max(250),
  descriptionHtml: z.string().max(200_000),
  organizationId: id,
  contactId: id.nullish(),
  assigneeId: id.nullish(),
  priority: ticketPrioritySchema.default("NORMAL"),
  channel: userChannelSchema.default("MANUAL"),
  categoryId: id.nullish(),
  /** undefined = Standardvertrag des Kunden, null = ausdrücklich kein Vertrag */
  contractId: id.nullish(),
  tags: z.array(tagName).max(20).default([]),
  dueAt: isoDate.nullish(),
  /** Folgeticket zu einem (z. B. geschlossenen) Ticket – interne ID des Ursprungstickets. */
  followUpOfTicketId: id.optional(),
});
export type CreateTicketInput = z.input<typeof createTicketSchema>;

export const updateTicketSchema = z
  .object({
    subject: z.string().trim().min(3).max(250),
    status: ticketStatusSchema,
    priority: ticketPrioritySchema,
    assigneeId: id.nullable(),
    contactId: id.nullable(),
    categoryId: id.nullable(),
    contractId: id.nullable(),
    channel: userChannelSchema,
    dueAt: isoDate.nullable(),
    followUpAt: isoDate.nullable(),
    followUpNote: z.string().trim().max(500).nullable(),
    tags: z.array(tagName).max(20),
    /** Standard-CC-Empfänger für E-Mail-Antworten. */
    ccEmails: emailList(20),
    /** Lösung: Lösungsart (Verwaltung → Lösungsarten) und Beschreibung als Klartext. */
    resolutionCodeId: id.nullable(),
    resolution: z.string().trim().max(RESOLUTION_MAX, `Die Lösung darf höchstens ${RESOLUTION_MAX} Zeichen haben.`).nullable(),
  })
  .partial();
export type UpdateTicketInput = z.input<typeof updateTicketSchema>;

export const commentKindSchema = z.enum(["PUBLIC_REPLY", "INTERNAL_NOTE", "CUSTOMER_MESSAGE"]);
export type CommentKind = z.infer<typeof commentKindSchema>;

export const createCommentSchema = z.object({
  kind: commentKindSchema,
  bodyHtml: z.string().min(1).max(500_000),
  attachmentIds: z.array(id).max(20).default([]),
  /** Optional: Ticketstatus mit dem Absenden setzen („Senden als …“). */
  setStatus: ticketStatusSchema.optional(),
  /** Nur bei CUSTOMER_MESSAGE: von welchem Ansprechpartner die Nachricht stammt. */
  contactId: id.optional(),
  /**
   * Nur bei PUBLIC_REPLY: Antwort zusätzlich per E-Mail senden. `to` und `cc` sind genau die Empfänger,
   * die der Mitarbeiter im Editor sieht und bestätigt. Für interne Notizen wird `send: true` abgelehnt.
   */
  email: z
    .object({
      send: z.boolean(),
      to: emailList(10).default([]),
      cc: emailList(20).default([]),
    })
    .optional(),
  /**
   * Nur bei PUBLIC_REPLY – Kollisionserkennung: seit wann der Mitarbeiter an dieser Antwort schreibt. Hat seither ein
   * anderer Mitarbeiter öffentlich geantwortet, lehnt der Server mit 409 `reply_collision` ab, bis `confirmCollision`.
   */
  composeStartedAt: z.iso.datetime({ offset: true }).optional(),
  confirmCollision: z.boolean().optional(),
});
export type CreateCommentInput = z.input<typeof createCommentSchema>;

/**
 * „Später senden“ (`POST /tickets/:id/scheduled-replies`): eine öffentliche Antwort mit Sendezeitpunkt. Wie eine
 * Antwort – nur ohne Kollisionsprüfung und ohne „Neu“/„Geschlossen“ als Folgestatus.
 */
export const scheduleReplySchema = z.object({
  bodyHtml: z.string().min(1).max(500_000),
  attachmentIds: z.array(id).max(20).default([]),
  setStatus: z.enum(["OPEN", "PENDING", "WAITING_THIRD_PARTY", "ON_HOLD", "SOLVED"]).optional(),
  email: z
    .object({
      send: z.boolean(),
      to: emailList(10).default([]),
      cc: emailList(20).default([]),
    })
    .optional(),
  sendAt: isoDate,
});
export type ScheduleReplyInput = z.input<typeof scheduleReplySchema>;

/**
 * Weiterleitung an Dritte (`POST /tickets/:id/forward`). `to`/`cc` sind genau die Empfänger, die der Mitarbeiter sieht
 * und bestätigt; der Kunde des Tickets ist als Empfänger ausgeschlossen (Service und Datenbank).
 */
export const forwardTicketSchema = z.object({
  to: emailList(10).refine((list) => list.length > 0, "Für die Weiterleitung fehlt ein Empfänger im Feld „An“."),
  cc: emailList(20).default([]),
  /** Eigener Text (freiwillig). */
  bodyHtml: z.string().max(500_000).default(""),
  /** Zitierte Nachrichten: Kundennachrichten bzw. öffentliche Antworten dieses Tickets. */
  quoteCommentIds: z.array(id).max(20).default([]),
  /** Mitgesendete Anhänge dieses Tickets. */
  attachmentIds: z.array(id).max(30).default([]),
  /** Status auf „Wartet auf Dritte“ setzen (Lösungsfrist pausiert, bis der Dritte antwortet). */
  setWaitingThirdParty: z.boolean().default(false),
});
export type ForwardTicketInput = z.input<typeof forwardTicketSchema>;

export const bulkUpdateSchema = z.object({
  ticketIds: z.array(id).min(1).max(200),
  changes: z
    .object({
      status: ticketStatusSchema,
      priority: ticketPrioritySchema,
      assigneeId: id.nullable(),
      categoryId: id.nullable(),
      addTags: z.array(tagName).max(10),
      removeTags: z.array(tagName).max(10),
    })
    .partial()
    .refine((c) => Object.keys(c).length > 0, "Mindestens eine Änderung angeben."),
});
export type BulkUpdateInput = z.input<typeof bulkUpdateSchema>;

export const mergeSchema = z.object({ targetTicketId: id });
/** Papierkorb-Massenaktionen: Löschen, Wiederherstellen, endgültig Löschen. */
export const ticketIdsSchema = z.object({ ticketIds: z.array(id).min(1).max(200) });
export const linkSchema = z.object({ targetTicketId: id, type: z.enum(LinkType) });

// ───────────── Filter & Ansichten ─────────────

export const ticketFilterSchema = z
  .object({
    q: z.string().trim().max(200),
    status: z.array(ticketStatusSchema),
    priority: z.array(ticketPrioritySchema),
    /** Benutzer-IDs sowie die Sonderwerte "me" und "none" */
    assignee: z.array(z.string().min(1).max(64)),
    organizationId: z.array(id),
    /** Kategorie-IDs sowie der Sonderwert "none" */
    categoryId: z.array(z.string().min(1).max(64)),
    tags: z.array(tagName),
    billingStatus: z.array(z.enum(BillingStatus)),
    sla: z.enum(["breached", "atRisk"]),
    followUp: z.enum(["due", "scheduled"]),
    /** Manuelles Fälligkeitsdatum: überschritten bzw. in den nächsten sieben Tagen */
    due: z.enum(["overdue", "upcoming"]),
    createdFrom: isoDate,
    createdTo: isoDate,
    /** Kanal (Auswertung → Tickets je Kanal). */
    channel: z.array(z.enum(TicketChannel)),
    /** Gelöst im Zeitraum (Auswertung → „Gelöst“). */
    solvedFrom: isoDate,
    solvedTo: isoDate,
    /** Nur Tickets, die mindestens einmal wieder geöffnet wurden (Auswertung → Wiederöffnungsquote). */
    reopened: z.boolean(),
    /** Seit mindestens N Tagen ohne Änderung */
    inactiveDays: z.number().int().min(1).max(3650),
    /** Zusammengeführte Tickets einschließen (Standard: ausgeblendet) */
    includeMerged: z.boolean(),
    /** Papierkorb: nur gelöschte Tickets (Standard: gelöschte sind überall ausgeblendet) */
    trash: z.boolean(),
  })
  .partial();
export type TicketFilter = z.infer<typeof ticketFilterSchema>;

export const TICKET_SORT_FIELDS = ["number", "subject", "status", "priority", "updatedAt", "createdAt", "resolutionDueAt", "organization", "assignee", "deletedAt"] as const;
export const ticketSortFieldSchema = z.enum(TICKET_SORT_FIELDS);
export type TicketSortField = z.infer<typeof ticketSortFieldSchema>;
export const sortDirSchema = z.enum(["asc", "desc"]);

export const listTicketsQuerySchema = z.object({
  filter: ticketFilterSchema.default({}),
  viewId: id.optional(),
  sort: ticketSortFieldSchema.optional(),
  dir: sortDirSchema.optional(),
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(200).default(50),
});

// Ohne `.default()`: Diese Felder werden auch für Teiländerungen verwendet (siehe Zod-4-Verhalten
// von Standardwerten in `.partial()`); die Vorgaben setzt der Service.
const viewFields = {
  name: z.string().trim().min(1).max(80),
  shared: z.boolean(),
  filter: ticketFilterSchema,
  sortField: ticketSortFieldSchema,
  sortDir: sortDirSchema,
};
export const viewSchema = z.object(viewFields).partial().required({ name: true, filter: true });
export const updateViewSchema = z.object({ ...viewFields, position: z.number().int().min(0).max(10_000) }).partial();
