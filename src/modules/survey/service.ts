import { randomBytes } from "node:crypto";
import { withBrandHeader } from "@/modules/mail/signature-style";
import type { Prisma, SatisfactionSurvey } from "@/generated/prisma/client";
import { systemCtx, type Ctx } from "@/lib/context";
import { inTransaction, prisma, type Db } from "@/lib/db";
import { env } from "@/lib/env";
import { ConflictError, ForbiddenError, NotFoundError } from "@/lib/errors";
import { SATISFACTION_LABEL } from "@/lib/labels";
import { effectiveLanguage, pickVariant, type Lang } from "@/lib/language";
import { logger } from "@/lib/logger";
import { audit } from "@/modules/audit/audit";
import { assertCan } from "@/modules/auth/permissions";
import { emit } from "@/modules/events/outbox";
import { ticketReference } from "@/modules/mail/acknowledgement";
import { composeMailHtml, insertOutboundMessage, renderSignature, signatureAgent, signatureFor } from "@/modules/mail/compose";
import { ensureMailbox, mailConfig } from "@/modules/mail/mailbox";
import { ticketToken } from "@/modules/mail/subject";
import { assigneeOrAdmins, notify } from "@/modules/notifications/service";
import { addAcknowledgementComment, contactTicketWhere } from "@/modules/tickets/service";
import { cleanFeedback, SURVEY_CHANGE_DAYS, SURVEY_VALID_DAYS, surveyExpiry, surveySkipReason, surveyWindow, throttleSince, type SurveySkipReason } from "./policy";
import type { SurveyResponseInput, SurveySettingsInput } from "./schemas";
import { cleanSurveyHtml, DEFAULT_SURVEY_HTML, DEFAULT_SURVEY_HTML_EN, injectSurveyToken, renderSurveyHtml, SURVEY_PLACEHOLDERS } from "./template";
import { signSurveyToken, verifySurveyToken } from "./token";

/**
 * Zufriedenheitsumfrage (CSAT) nach dem Lösen eines Tickets – docs/AUSWERTUNG.md, Abschnitt „Zufriedenheitsumfrage“.
 *
 *  - Per E-Mail: Wird ein Ticket „Gelöst“ (Mitarbeiter, Regel, Kundenportal), merkt der Worker auf das Ereignis
 *    `ticket.status_changed` hin die Umfrage vor – als öffentliche Nachricht des Systems (Verlauf: „Zufriedenheitsumfrage
 *    gesendet“) und ausgehende E-Mail über den gewohnten Versand mit Signatur und `X-Auto-Response-Suppress`.
 *  - Im Kundenportal: „Problem gelöst“ legt die Umfrage ohne E-Mail an; die Ticketseite zeigt sie direkt an.
 *  - Ein Klick auf einen Link der E-Mail ändert nichts (E-Mail-Programme rufen Links vorab auf): Die Seite zeigt die
 *    Auswahl vorbelegt, gespeichert wird erst mit „Bewertung senden“ (POST).
 */

type Tx = Prisma.TransactionClient;

// ───────────────────────────── Einstellungen ─────────────────────────────

export type SurveySettingsRow = { enabled: boolean; intervalDays: number; delayHours: number; bodyHtml: string | null; bodyHtmlEn: string | null; tokenSecret: string };

/** Einstellungen lesen; die Zeile (mit zufälligem Schlüssel) entsteht beim ersten Zugriff. */
export async function loadSurveySettings(db: Db = prisma): Promise<SurveySettingsRow> {
  const existing = await db.surveySettings.findUnique({ where: { id: "default" } });
  if (existing) return existing;
  try {
    return await db.surveySettings.create({ data: { id: "default", tokenSecret: randomBytes(32).toString("base64url") } });
  } catch (err) {
    // Zwei Prozesse gleichzeitig: Der andere hat die Zeile angelegt – deren Schlüssel gilt.
    if ((err as { code?: string }).code !== "P2002") throw err;
    return db.surveySettings.findUniqueOrThrow({ where: { id: "default" } });
  }
}

/** Basis der öffentlichen Umfrageseite: der Ursprung des Kundenportals (eigener Host bzw. <APP_URL>/portal). */
export function surveyPageBase(): string {
  const portal = env().portal;
  return `${portal.origin}${portal.pathPrefix}`;
}

/** Verwaltung → E-Mail → „Zufriedenheitsumfrage“. */
export async function getSurveySettings(ctx: Ctx) {
  assertCan(ctx, "survey.manage");
  const settings = await loadSurveySettings();
  const excluded = await prisma.organization.findMany({ where: { surveyOptOut: true }, select: { id: true, name: true }, orderBy: { name: "asc" } });
  const subject = "Lieferschein wird nicht gedruckt";
  const subjectEn = "Delivery note does not print";
  return {
    enabled: settings.enabled,
    intervalDays: settings.intervalDays,
    /** Verzögerung nach dem Lösen (Stunden; einstellbar bei der Lösungsmeldung). */
    delayHours: settings.delayHours,
    bodyHtml: settings.bodyHtml,
    /** Englische Fassung (optional; ohne sie erhalten englischsprachige Ansprechpartner die deutsche). */
    bodyHtmlEn: settings.bodyHtmlEn,
    defaultBodyHtml: DEFAULT_SURVEY_HTML,
    defaultBodyHtmlEn: DEFAULT_SURVEY_HTML_EN,
    placeholders: [...SURVEY_PLACEHOLDERS],
    /** Ohne eingerichtete E-Mail-Anbindung gibt es nur die Umfrage im Kundenportal. */
    mailEnabled: mailConfig() !== null,
    validDays: SURVEY_VALID_DAYS,
    changeDays: SURVEY_CHANGE_DAYS,
    excludedOrganizations: excluded,
    example: {
      values: { "ticket.number": ticketReference(1042), "ticket.subject": subject, "contact.name": "Anna Albrecht" },
      subject: surveySubject({ number: 1042, subject }),
      /** Vorschau des festen Teils (Bewertungslinks ohne Token, Hinweis „automatisch gesendet“). */
      footerHtml: renderSurveyHtml("", { ticketReference: ticketReference(1042), ticketSubject: subject, contactName: "Anna Albrecht" }, surveyPageBase()),
    },
    exampleEn: {
      values: { "ticket.number": ticketReference(1042), "ticket.subject": subjectEn, "contact.name": "Anna Albright" },
      subject: surveySubject({ number: 1042, subject: subjectEn }, "EN"),
      footerHtml: renderSurveyHtml("", { ticketReference: ticketReference(1042), ticketSubject: subjectEn, contactName: "Anna Albright" }, surveyPageBase(), "EN"),
    },
  };
}
export type SurveySettingsView = Awaited<ReturnType<typeof getSurveySettings>>;

export async function updateSurveySettings(ctx: Ctx, patch: SurveySettingsInput) {
  assertCan(ctx, "survey.manage");
  const current = await loadSurveySettings();
  const data: Prisma.SurveySettingsUpdateInput = {};
  if (patch.bodyHtml !== undefined) data.bodyHtml = cleanSurveyHtml(patch.bodyHtml);
  if (patch.bodyHtmlEn !== undefined) data.bodyHtmlEn = cleanSurveyHtml(patch.bodyHtmlEn);
  if (patch.intervalDays !== undefined) data.intervalDays = patch.intervalDays;
  if (patch.enabled !== undefined) data.enabled = patch.enabled;
  const enabled = data.enabled ?? current.enabled;
  const body = data.bodyHtml !== undefined ? data.bodyHtml : current.bodyHtml;
  // Einschalten übernimmt den Vorschlag, wenn noch kein eigener Text gespeichert ist.
  if (enabled && !body) data.bodyHtml = DEFAULT_SURVEY_HTML;
  data.updatedById = ctx.user?.id ?? null;
  await prisma.surveySettings.update({ where: { id: "default" }, data });
  await audit(prisma, ctx, {
    action: "survey.settings_update",
    entityType: "survey_settings",
    entityId: "default",
    metadata: {
      ...(patch.enabled !== undefined && patch.enabled !== current.enabled ? { enabled: patch.enabled } : {}),
      ...(patch.intervalDays !== undefined && patch.intervalDays !== current.intervalDays ? { intervalDays: patch.intervalDays } : {}),
      ...(data.bodyHtml !== undefined && data.bodyHtml !== current.bodyHtml ? { textChanged: true } : {}),
      ...(data.bodyHtmlEn !== undefined && data.bodyHtmlEn !== current.bodyHtmlEn ? { textEnChanged: true } : {}),
    },
  });
  return getSurveySettings(ctx);
}

/** Betreff der Umfrage-E-Mail – mit Ticketkennung, damit eine Antwort darauf im Ticket landet; deutsch oder englisch. */
export function surveySubject(ticket: { number: number; subject: string }, language: Lang = "DE"): string {
  const tag = ticketToken(env().MAIL_TICKET_TAG, ticket.number);
  const text = `${language === "EN" ? "How satisfied were you?" : "Wie zufrieden waren Sie?"} – ${ticket.subject}`;
  const max = 250 - tag.length - 1;
  return `${text.length > max ? `${text.slice(0, max - 1).trimEnd()}…` : text} ${tag}`;
}

// ───────────────────────────── Vormerken ─────────────────────────────

const ticketFactsSelect = {
  id: true,
  number: true,
  subject: true,
  status: true,
  channel: true,
  deletedAt: true,
  mergedIntoId: true,
  organizationId: true,
  contactId: true,
  assigneeId: true,
  lastCustomerMessageAt: true,
  lastAgentReplyAt: true,
  organization: { select: { isActive: true, surveyOptOut: true, defaultLanguage: true } },
  contact: { select: { id: true, firstName: true, lastName: true, email: true, isActive: true, language: true } },
  assignee: { select: { name: true, email: true } },
  survey: { select: { id: true } },
} satisfies Prisma.TicketSelect;

export type QueueSurveyResult = { queued: true; surveyId: string; mailMessageId: string } | { queued: false; reason: SurveySkipReason | "mail_unavailable" };

/**
 * Umfrage per E-Mail zu einem eben gelösten Ticket vormerken (Worker, Ereignis `ticket.status_changed` → SOLVED).
 * Alle Bedingungen werden in der Transaktion mit dem aktuellen Stand geprüft – ein inzwischen wieder geöffnetes Ticket
 * erhält keine Umfrage. Höchstens eine Umfrage je Ticket (eindeutiger Index), auch bei wiederholter Verarbeitung.
 */
export async function queueSurveyForSolvedTicket(ticketId: string, now = new Date(), options: { acceptClosed?: boolean } = {}): Promise<QueueSurveyResult> {
  const settings = await loadSurveySettings();
  if (!settings.enabled) return { queued: false, reason: "disabled" };
  if (!mailConfig()) return { queued: false, reason: "mail_unavailable" };
  try {
    return await inTransaction(prisma, async (tx) => {
      // Zeile sperren: Ein gleichzeitiges Wiederöffnen oder eine zweite Verarbeitung warten auf diese Transaktion.
      await tx.$queryRaw`SELECT 1 FROM "Ticket" WHERE "id" = ${ticketId} FOR UPDATE`;
      const ticket = await tx.ticket.findUnique({ where: { id: ticketId }, select: ticketFactsSelect });
      if (!ticket) return { queued: false, reason: "trash" } as const;
      const recent = ticket.contactId
        ? await tx.satisfactionSurvey.count({ where: { contactId: ticket.contactId, channel: "EMAIL", sentAt: { gte: throttleSince(now, settings.intervalDays) } } })
        : 0;
      const reason = surveySkipReason({ enabled: settings.enabled, ticket, hasSurvey: Boolean(ticket.survey), recentEmailSurvey: recent > 0, acceptClosed: options.acceptClosed }, "EMAIL");
      if (reason) return { queued: false, reason } as const;
      const mailbox = await ensureMailbox(tx, now);
      if (!mailbox.isActive) return { queued: false, reason: "mail_unavailable" } as const;
      const contact = ticket.contact!;
      const to = contact.email!.toLowerCase();
      if (to === mailbox.address) return { queued: false, reason: "no_email" } as const;

      const survey = await tx.satisfactionSurvey.create({
        data: { ticketId: ticket.id, organizationId: ticket.organizationId, contactId: contact.id, channel: "EMAIL", sentAt: now, expiresAt: surveyExpiry(now) },
      });
      const contactName = [contact.firstName, contact.lastName].filter(Boolean).join(" ");
      // Sprache des Ansprechpartners; ohne englische Fassung bleibt die ganze Umfrage deutsch (Betreff, Links, Hinweis).
      const variant = pickVariant(settings.bodyHtml ?? DEFAULT_SURVEY_HTML, settings.bodyHtmlEn, effectiveLanguage(contact.language, ticket.organization.defaultLanguage));
      const bodyHtml = renderSurveyHtml(variant.text, { ticketReference: ticketReference(ticket.number), ticketSubject: ticket.subject, contactName }, surveyPageBase(), variant.language);
      const comment = await addAcknowledgementComment(tx, ticket, bodyHtml, now, "der Zufriedenheitsumfrage");
      await tx.satisfactionSurvey.update({ where: { id: survey.id }, data: { commentId: comment.id } });
      // Signatur wie bei Antworten – im Namen des Bearbeiters, sonst des Postfachs.
      const signer = ticket.assignee ?? { name: mailbox.displayName ?? "xperteer Support", email: mailbox.address };
      const message = await insertOutboundMessage(tx, {
        mailbox,
        ticket,
        commentId: comment.id,
        recipients: { to: [to], cc: [] },
        subject: surveySubject(ticket, variant.language),
        bodyHtml: withBrandHeader(composeMailHtml(comment.bodyHtml, renderSignature(signatureFor(mailbox, variant.language), await signatureAgent(tx, signer)))),
        hasAttachments: false,
        now,
        isSurvey: true,
      });
      await audit(tx, systemCtx(), { action: "survey.send", entityType: "satisfaction_survey", entityId: survey.id, organizationId: ticket.organizationId, ticketId: ticket.id, metadata: { to, mailMessageId: message.id, language: variant.language } });
      await emit(tx, { type: "mail.queued", ticketId: ticket.id, organizationId: ticket.organizationId, mailMessageId: message.id });
      return { queued: true, surveyId: survey.id, mailMessageId: message.id } as const;
    });
  } catch (err) {
    // Zwei Läufe gleichzeitig: Der andere hat die Umfrage angelegt (eindeutiger Index auf ticketId).
    if ((err as { code?: string }).code === "P2002") return { queued: false, reason: "already_surveyed" };
    throw err;
  }
}

/**
 * Kundenportal: „Problem gelöst“ legt die Umfrage ohne E-Mail an (in der Transaktion des Lösens). Kein Abstand je
 * Ansprechpartner – der Kunde ist gerade selbst auf der Seite; ausgeschaltet oder Kunde ausgenommen: nichts.
 */
export async function createPortalSurvey(tx: Tx, ticketId: string, now: Date): Promise<string | null> {
  const settings = await loadSurveySettings(tx);
  const ticket = await tx.ticket.findUnique({ where: { id: ticketId }, select: ticketFactsSelect });
  if (!ticket) return null;
  const reason = surveySkipReason({ enabled: settings.enabled, ticket, hasSurvey: Boolean(ticket.survey), recentEmailSurvey: false }, "PORTAL");
  if (reason) return null;
  const survey = await tx.satisfactionSurvey.create({
    data: { ticketId: ticket.id, organizationId: ticket.organizationId, contactId: ticket.contact!.id, channel: "PORTAL", sentAt: now, expiresAt: surveyExpiry(now) },
  });
  return survey.id;
}

// ───────────────────────────── Versand ─────────────────────────────

/**
 * Inhalt der Umfrage-E-Mail zum Senden: das gespeicherte HTML mit dem Token in den Links. Ohne zugehörige Umfrage (z. B.
 * gelöscht) bleibt es beim gespeicherten Text – die Links führen dann auf „ungültig“.
 */
export async function surveyMailBodyForSend(message: { commentId: string | null; bodyHtml: string }): Promise<string> {
  if (!message.commentId) return message.bodyHtml;
  const survey = await prisma.satisfactionSurvey.findUnique({ where: { commentId: message.commentId }, select: { id: true, expiresAt: true } });
  if (!survey) return message.bodyHtml;
  const settings = await loadSurveySettings();
  return injectSurveyToken(message.bodyHtml, surveyPageBase(), signSurveyToken(settings.tokenSecret, survey.id, survey.expiresAt));
}

// ───────────────────────────── Antworten ─────────────────────────────

/** Was die öffentliche Seite bzw. das Portal von einer Umfrage zeigt – nie Interna des Tickets. */
function publicView(survey: Pick<SatisfactionSurvey, "rating" | "feedback" | "expiresAt" | "firstRespondedAt" | "respondedAt">, ticket: { number: number; subject: string }, now: Date, language: Lang = "DE") {
  const window = surveyWindow(survey, now);
  return {
    /** Sprache der öffentlichen Seite: die des Ansprechpartners, an den die Umfrage ging. */
    language,
    state: window.state,
    changeableUntil: window.state === "changeable" ? window.until : null,
    expiresAt: survey.expiresAt,
    rating: survey.rating,
    feedback: survey.feedback,
    respondedAt: survey.respondedAt,
    ticket: { reference: ticketReference(ticket.number), subject: ticket.subject },
  };
}
export type SurveyPublicView = ReturnType<typeof publicView>;

/** Umfrage zu einem Link – ohne jede Änderung (GET, auch beim Vorabruf durch E-Mail-Programme). */
export async function getSurveyByToken(token: string, now = new Date()): Promise<SurveyPublicView | { state: "invalid" }> {
  const settings = await loadSurveySettings();
  const check = verifySurveyToken(settings.tokenSecret, token, now);
  if (!check.ok && check.reason === "invalid") return { state: "invalid" };
  const survey = await prisma.satisfactionSurvey.findUnique({
    where: { id: check.surveyId },
    include: { ticket: { select: { number: true, subject: true, deletedAt: true } }, contact: { select: { language: true } }, organization: { select: { defaultLanguage: true } } },
  });
  // Der Ablauf im Token muss zur Umfrage passen (auf Sekunden genau, wie beim Signieren).
  if (!survey || survey.ticket.deletedAt || Math.floor(survey.expiresAt.getTime() / 1000) * 1000 !== check.expiresAt.getTime()) return { state: "invalid" };
  return publicView(survey, survey.ticket, now, effectiveLanguage(survey.contact.language, survey.organization.defaultLanguage));
}

const respondInclude = {
  ticket: { select: { id: true, number: true, subject: true, assigneeId: true, deletedAt: true, organizationId: true } },
  contact: { select: { firstName: true, lastName: true, language: true } },
  organization: { select: { defaultLanguage: true } },
} satisfies Prisma.SatisfactionSurveyInclude;

/** Gemeinsamer Kern: Zeile sperren, Fenster prüfen, speichern, protokollieren, bei „Unzufrieden“ benachrichtigen. */
async function respondCore(tx: Tx, ctx: Ctx, surveyId: string, input: SurveyResponseInput, via: "link" | "portal", now: Date) {
  await tx.$queryRaw`SELECT 1 FROM "SatisfactionSurvey" WHERE "id" = ${surveyId} FOR UPDATE`;
  const survey = await tx.satisfactionSurvey.findUnique({ where: { id: surveyId }, include: respondInclude });
  if (!survey || survey.ticket.deletedAt) throw new NotFoundError("Umfrage");
  const window = surveyWindow(survey, now);
  if (window.state === "expired") throw new ConflictError("Diese Umfrage ist abgelaufen.");
  if (window.state === "final") throw new ConflictError(`Ihre Bewertung ist gespeichert und lässt sich nach ${SURVEY_CHANGE_DAYS} Tagen nicht mehr ändern.`);
  const feedback = cleanFeedback(input.feedback);
  const updated = await tx.satisfactionSurvey.update({
    where: { id: survey.id },
    data: { rating: input.rating, feedback, respondedAt: now, firstRespondedAt: survey.firstRespondedAt ?? now },
  });
  await audit(tx, ctx, {
    action: "survey.respond",
    entityType: "satisfaction_survey",
    entityId: survey.id,
    organizationId: survey.organizationId,
    ticketId: survey.ticketId,
    // Bewertung, nicht der Kommentar: Er gehört dem Kunden und steht nur an der Umfrage.
    metadata: { rating: input.rating, previousRating: survey.rating, via, feedback: feedback !== null, contactId: survey.contactId },
  });
  if (input.rating === "UNSATISFIED") {
    const contactName = [survey.contact.firstName, survey.contact.lastName].filter(Boolean).join(" ");
    for (const userId of await assigneeOrAdmins(tx, survey.ticket.assigneeId, survey.organizationId)) {
      await notify(
        tx,
        {
          userId,
          type: "SURVEY_UNSATISFIED",
          title: "Kunde ist unzufrieden",
          body: feedback ? `${contactName}: „${feedback}“` : `${contactName} hat „${SATISFACTION_LABEL.UNSATISFIED}“ angegeben.`,
          ticketId: survey.ticketId,
          // Je Umfrage und Empfänger nur einmal – auch wenn die Bewertung hin und her geändert wird.
          dedupeKey: `survey-unsatisfied:${survey.id}:${userId}`,
        },
        now,
      );
    }
  }
  return publicView(updated, survey.ticket, now, effectiveLanguage(survey.contact.language, survey.organization.defaultLanguage));
}

/** Öffentliche Seite: Bewertung über den Link speichern (POST „Bewertung senden“). */
export async function respondToSurveyByToken(token: string, input: SurveyResponseInput, meta: { ip?: string; requestId?: string } = {}, now = new Date()) {
  const settings = await loadSurveySettings();
  const check = verifySurveyToken(settings.tokenSecret, token, now);
  if (!check.ok) {
    if (check.reason === "expired") throw new ConflictError("Diese Umfrage ist abgelaufen.");
    throw new NotFoundError("Umfrage");
  }
  const ctx: Ctx = { ...systemCtx(), ip: meta.ip, requestId: meta.requestId };
  return inTransaction(prisma, (tx) => respondCore(tx, ctx, check.surveyId, input, "link", now));
}

/** Kundenportal: Umfrage zu einem sichtbaren Ticket – nur, wenn sie an den angemeldeten Ansprechpartner ging. */
async function findPortalSurvey(db: Db, ctx: Ctx, ticketNumber: number) {
  if (ctx.actorType !== "CONTACT" || !ctx.contact) throw new ForbiddenError();
  const ticket = await db.ticket.findFirst({ where: { AND: [{ number: ticketNumber }, contactTicketWhere(ctx.contact)] }, select: { id: true, number: true, subject: true, survey: true } });
  if (!ticket) throw new NotFoundError("Ticket");
  const survey = ticket.survey && ticket.survey.contactId === ctx.contact.id ? ticket.survey : null;
  return { ticket, survey };
}

export async function getPortalSurvey(ctx: Ctx, ticketNumber: number, now = new Date()): Promise<SurveyPublicView | null> {
  const { ticket, survey } = await findPortalSurvey(prisma, ctx, ticketNumber);
  if (!survey) return null;
  const view = publicView(survey, ticket, now);
  // Abgelaufene, nie beantwortete Umfragen zeigt das Portal nicht mehr an.
  return view.state === "expired" ? null : view;
}

export async function respondToSurveyInPortal(ctx: Ctx, ticketNumber: number, input: SurveyResponseInput, now = new Date()) {
  return inTransaction(prisma, async (tx) => {
    const { survey } = await findPortalSurvey(tx, ctx, ticketNumber);
    if (!survey) throw new NotFoundError("Umfrage");
    return respondCore(tx, ctx, survey.id, input, "portal", now);
  });
}

/** Für die Fehlersuche: warum zu einem gelösten Ticket keine Umfrage ging (nur Protokoll des Workers). */
export function logSurveySkip(ticketId: string, result: QueueSurveyResult): void {
  if (!result.queued && result.reason !== "disabled") logger.debug({ ticketId, reason: result.reason }, "Keine Zufriedenheitsumfrage");
}
