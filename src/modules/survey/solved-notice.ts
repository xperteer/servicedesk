import { z } from "zod";
import { withBrandHeader } from "@/modules/mail/signature-style";
import type { Prisma } from "@/generated/prisma/client";
import { systemCtx, type Ctx } from "@/lib/context";
import { inTransaction, prisma } from "@/lib/db";
import { env } from "@/lib/env";
import { effectiveLanguage, pickVariant, type Lang } from "@/lib/language";
import { logger } from "@/lib/logger";
import { audit } from "@/modules/audit/audit";
import { assertCan } from "@/modules/auth/permissions";
import { emit } from "@/modules/events/outbox";
import { ticketReference } from "@/modules/mail/acknowledgement";
import { composeMailHtml, insertOutboundMessage, renderSignature, signatureAgent, signatureFor } from "@/modules/mail/compose";
import { ensureMailbox, mailConfig } from "@/modules/mail/mailbox";
import { ticketToken } from "@/modules/mail/subject";
import { addAcknowledgementComment } from "@/modules/tickets/service";
import { loadSurveySettings, queueSurveyForSolvedTicket, logSurveySkip } from "./service";
import {
  cleanSolvedNoticeHtml,
  DEFAULT_SOLVED_NOTICE_HTML,
  DEFAULT_SOLVED_NOTICE_HTML_EN,
  renderSolvedNoticeHtml,
  SOLVED_NOTICE_PLACEHOLDERS,
  solvedNoticeSkipReason,
  surveyDueAt,
  type SolvedNoticeSkipReason,
} from "./solved-notice-policy";

/**
 * Nach dem Lösen (docs/LOESUNG.md):
 *  1. Lösungsmeldung – sofort, sofern eingeschaltet: öffentliche Nachricht des Systems und E-Mail an den Ansprechpartner,
 *     auf Wunsch mit der Lösung. Eine Antwort darauf öffnet das Ticket wieder (wie jede Kundenantwort).
 *  2. Zufriedenheitsumfrage – sofort oder nach `SurveySettings.delayHours` Stunden (Job `survey.due`).
 */

// ───────────────────────────── Einstellungen ─────────────────────────────

export const solvedNoticeSettingsSchema = z
  .object({
    enabled: z.boolean(),
    includeResolution: z.boolean(),
    bodyHtml: z.string().max(20_000).nullable(),
    bodyHtmlEn: z.string().max(20_000).nullable(),
    /** Verzögerung der Zufriedenheitsumfrage in Stunden (0 = sofort, höchstens 14 Tage). */
    surveyDelayHours: z.number().int().min(0).max(336),
  })
  .partial();
export type SolvedNoticeSettingsInput = z.output<typeof solvedNoticeSettingsSchema>;

async function loadNoticeSettings() {
  const row = await prisma.ticketSettings.findUnique({
    where: { id: "default" },
    select: { solvedNoticeEnabled: true, solvedNoticeIncludeResolution: true, solvedNoticeHtml: true, solvedNoticeHtmlEn: true },
  });
  return {
    enabled: row?.solvedNoticeEnabled ?? false,
    includeResolution: row?.solvedNoticeIncludeResolution ?? true,
    bodyHtml: row?.solvedNoticeHtml ?? null,
    bodyHtmlEn: row?.solvedNoticeHtmlEn ?? null,
  };
}

/** Betreff mit Ticketkennung, damit eine Antwort im Ticket landet. */
export function solvedNoticeSubject(ticket: { number: number; subject: string }, language: Lang = "DE"): string {
  const tag = ticketToken(env().MAIL_TICKET_TAG, ticket.number);
  const text = `${language === "EN" ? "Solved" : "Gelöst"}: ${ticket.subject}`;
  const max = 250 - tag.length - 1;
  return `${text.length > max ? `${text.slice(0, max - 1).trimEnd()}…` : text} ${tag}`;
}

const EXAMPLE = { subject: "Lieferschein wird nicht gedruckt", subjectEn: "Delivery note does not print", resolution: "Im Drucklayout war ein veralteter Drucker hinterlegt. Wir haben die Zuordnung auf den neuen Drucker umgestellt." };

/** Verwaltung → E-Mail → „Lösungsmeldung“. */
export async function getSolvedNoticeSettings(ctx: Ctx) {
  assertCan(ctx, "survey.manage");
  const [settings, survey] = await Promise.all([loadNoticeSettings(), loadSurveySettings()]);
  return {
    ...settings,
    surveyDelayHours: survey.delayHours,
    surveyEnabled: survey.enabled,
    defaultBodyHtml: DEFAULT_SOLVED_NOTICE_HTML,
    defaultBodyHtmlEn: DEFAULT_SOLVED_NOTICE_HTML_EN,
    placeholders: [...SOLVED_NOTICE_PLACEHOLDERS],
    mailEnabled: mailConfig() !== null,
    example: {
      values: { "ticket.number": ticketReference(1042), "ticket.subject": EXAMPLE.subject, "contact.name": "Anna Albrecht", "ticket.resolution": EXAMPLE.resolution },
      subject: solvedNoticeSubject({ number: 1042, subject: EXAMPLE.subject }),
    },
    exampleEn: {
      values: { "ticket.number": ticketReference(1042), "ticket.subject": EXAMPLE.subjectEn, "contact.name": "Anna Albright", "ticket.resolution": "The print layout pointed to an outdated printer. We switched it to the new printer." },
      subject: solvedNoticeSubject({ number: 1042, subject: EXAMPLE.subjectEn }, "EN"),
    },
  };
}
export type SolvedNoticeSettingsView = Awaited<ReturnType<typeof getSolvedNoticeSettings>>;

export async function updateSolvedNoticeSettings(ctx: Ctx, patch: SolvedNoticeSettingsInput) {
  assertCan(ctx, "survey.manage");
  const before = await getSolvedNoticeSettings(ctx);
  const data: Prisma.TicketSettingsUpdateInput = {};
  if (patch.enabled !== undefined) data.solvedNoticeEnabled = patch.enabled;
  if (patch.includeResolution !== undefined) data.solvedNoticeIncludeResolution = patch.includeResolution;
  if (patch.bodyHtml !== undefined) data.solvedNoticeHtml = cleanSolvedNoticeHtml(patch.bodyHtml);
  if (patch.bodyHtmlEn !== undefined) data.solvedNoticeHtmlEn = cleanSolvedNoticeHtml(patch.bodyHtmlEn);
  // Einschalten übernimmt den Vorschlag, wenn noch kein eigener Text gespeichert ist.
  const enabled = patch.enabled ?? before.enabled;
  const body = data.solvedNoticeHtml !== undefined ? data.solvedNoticeHtml : before.bodyHtml;
  if (enabled && !body) data.solvedNoticeHtml = DEFAULT_SOLVED_NOTICE_HTML;
  await prisma.$transaction(async (tx) => {
    await tx.ticketSettings.upsert({ where: { id: "default" }, create: { id: "default", ...(data as Prisma.TicketSettingsCreateInput) }, update: data });
    if (patch.surveyDelayHours !== undefined) {
      await loadSurveySettings(tx);
      await tx.surveySettings.update({ where: { id: "default" }, data: { delayHours: patch.surveyDelayHours, updatedById: ctx.user?.id ?? null } });
    }
    await audit(tx, ctx, {
      action: "ticket.settings_update",
      entityType: "ticket_settings",
      entityId: "default",
      metadata: {
        ...(patch.enabled !== undefined && patch.enabled !== before.enabled ? { solvedNoticeEnabled: patch.enabled } : {}),
        ...(patch.includeResolution !== undefined && patch.includeResolution !== before.includeResolution ? { solvedNoticeIncludeResolution: patch.includeResolution } : {}),
        ...(data.solvedNoticeHtml !== undefined && data.solvedNoticeHtml !== before.bodyHtml ? { solvedNoticeTextChanged: true } : {}),
        ...(data.solvedNoticeHtmlEn !== undefined && data.solvedNoticeHtmlEn !== before.bodyHtmlEn ? { solvedNoticeTextEnChanged: true } : {}),
        ...(patch.surveyDelayHours !== undefined && patch.surveyDelayHours !== before.surveyDelayHours ? { surveyDelayHours: patch.surveyDelayHours } : {}),
      },
    });
  });
  return getSolvedNoticeSettings(ctx);
}

// ───────────────────────────── Versand ─────────────────────────────

export type SolvedNoticeResult = { sent: true; mailMessageId: string } | { sent: false; reason: SolvedNoticeSkipReason | "mail_unavailable" };

/** Lösungsmeldung zu einem eben gelösten Ticket vormerken. `by`: ActorType der Statusänderung (aus dem Ereignis). */
export async function queueSolvedNotice(ticketId: string, by: string | undefined, now = new Date()): Promise<SolvedNoticeResult> {
  const settings = await loadNoticeSettings();
  if (!settings.enabled) return { sent: false, reason: "disabled" };
  if (!mailConfig()) return { sent: false, reason: "mail_unavailable" };
  return inTransaction(prisma, async (tx) => {
    await tx.$queryRaw`SELECT 1 FROM "Ticket" WHERE "id" = ${ticketId} FOR UPDATE`;
    const ticket = await tx.ticket.findUnique({
      where: { id: ticketId },
      select: {
        id: true,
        number: true,
        subject: true,
        status: true,
        channel: true,
        deletedAt: true,
        mergedIntoId: true,
        organizationId: true,
        solvedAt: true,
        resolution: true,
        lastCustomerMessageAt: true,
        lastAgentReplyAt: true,
        organization: { select: { isActive: true, defaultLanguage: true } },
        contact: { select: { id: true, firstName: true, lastName: true, email: true, isActive: true, language: true } },
        assignee: { select: { name: true, email: true } },
      },
    });
    if (!ticket) return { sent: false, reason: "trash" } as const;
    // Schon gesendet seit dem letzten Lösen (Ereignis erneut verarbeitet)?
    const alreadySent = ticket.solvedAt ? (await tx.auditLog.count({ where: { ticketId: ticket.id, action: "ticket.solved_notice", at: { gte: ticket.solvedAt } } })) > 0 : false;
    const reason = solvedNoticeSkipReason({ enabled: settings.enabled, ticket: { ...ticket, channel: String(ticket.channel) }, byContact: by === "CONTACT", alreadySent }, now);
    if (reason) return { sent: false, reason } as const;
    const mailbox = await ensureMailbox(tx, now);
    if (!mailbox.isActive) return { sent: false, reason: "mail_unavailable" } as const;
    const contact = ticket.contact!;
    const to = contact.email!.toLowerCase();
    if (to === mailbox.address) return { sent: false, reason: "no_email" } as const;

    const variant = pickVariant(settings.bodyHtml ?? DEFAULT_SOLVED_NOTICE_HTML, settings.bodyHtmlEn, effectiveLanguage(contact.language, ticket.organization.defaultLanguage));
    const bodyHtml = renderSolvedNoticeHtml(
      variant.text,
      { ticketReference: ticketReference(ticket.number), ticketSubject: ticket.subject, contactName: [contact.firstName, contact.lastName].filter(Boolean).join(" "), resolution: settings.includeResolution ? ticket.resolution : null },
      variant.language,
    );
    const comment = await addAcknowledgementComment(tx, ticket, bodyHtml, now, "der Lösungsmeldung");
    const signer = ticket.assignee ?? { name: mailbox.displayName ?? "xperteer Support", email: mailbox.address };
    const message = await insertOutboundMessage(tx, {
      mailbox,
      ticket,
      commentId: comment.id,
      recipients: { to: [to], cc: [] },
      subject: solvedNoticeSubject(ticket, variant.language),
      bodyHtml: withBrandHeader(composeMailHtml(comment.bodyHtml, renderSignature(signatureFor(mailbox, variant.language), await signatureAgent(tx, signer)))),
      hasAttachments: false,
      now,
    });
    await audit(tx, systemCtx(), { action: "ticket.solved_notice", entityType: "ticket", entityId: ticket.id, organizationId: ticket.organizationId, ticketId: ticket.id, metadata: { to, mailMessageId: message.id, language: variant.language, withResolution: Boolean(settings.includeResolution && ticket.resolution) } });
    await emit(tx, { type: "mail.queued", ticketId: ticket.id, organizationId: ticket.organizationId, mailMessageId: message.id });
    return { sent: true, mailMessageId: message.id } as const;
  });
}

/**
 * Worker, Ereignis „Gelöst“: Lösungsmeldung, dann die Umfrage – sofort oder als fällig vorgemerkt.
 * Die Umfrage folgt der Meldung immer in einem eigenen Schritt; scheitert sie, wiederholt der Worker das Ereignis, und
 * die Meldung wird nicht doppelt gesendet (siehe `already_sent`).
 */
export async function afterTicketSolved(ticketId: string, by: string | undefined, now = new Date()): Promise<void> {
  const notice = await queueSolvedNotice(ticketId, by, now);
  if (!notice.sent && notice.reason !== "disabled") logger.debug({ ticketId, reason: notice.reason }, "Keine Lösungsmeldung");
  const survey = await loadSurveySettings();
  const due = surveyDueAt(now, survey.delayHours);
  if (survey.enabled && due) {
    // Nur vormerken – senden wird der Job `survey.due`, sofern das Ticket dann noch gelöst ist.
    await prisma.ticket.updateMany({ where: { id: ticketId, status: "SOLVED", survey: { is: null } }, data: { surveyDueAt: due } });
    return;
  }
  logSurveySkip(ticketId, await queueSurveyForSolvedTicket(ticketId, now));
}

/** Job `survey.due`: fällige verzögerte Umfragen senden (das Ticket muss noch gelöst oder inzwischen geschlossen sein). */
export async function processDueSurveys(now = new Date()): Promise<number> {
  const due = await prisma.ticket.findMany({ where: { surveyDueAt: { lte: now } }, select: { id: true }, orderBy: { surveyDueAt: "asc" }, take: 100 });
  let queued = 0;
  for (const { id } of due) {
    // Zuerst austragen: Ein Fehler beim Versand führt nicht zu endlosen Wiederholungen.
    const claimed = await prisma.ticket.updateMany({ where: { id, surveyDueAt: { lte: now } }, data: { surveyDueAt: null } });
    if (claimed.count === 0) continue;
    try {
      const result = await queueSurveyForSolvedTicket(id, now, { acceptClosed: true });
      logSurveySkip(id, result);
      if (result.queued) queued++;
    } catch (err) {
      logger.error({ err, ticketId: id }, "Verzögerte Zufriedenheitsumfrage konnte nicht vorgemerkt werden");
    }
  }
  return queued;
}
