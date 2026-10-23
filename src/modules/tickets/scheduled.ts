import type { z } from "zod";
import type { Prisma } from "@/generated/prisma/client";
import type { ScheduledReplyStatus } from "@/generated/prisma/enums";
import { workerCtx, type Ctx } from "@/lib/context";
import { inTransaction, prisma, type Db } from "@/lib/db";
import { AppError, ConflictError, ForbiddenError, MailDisabledError, NotFoundError, ValidationError } from "@/lib/errors";
import { htmlToText, sanitizeRichText } from "@/lib/html";
import { logger } from "@/lib/logger";
import { audit } from "@/modules/audit/audit";
import { assertCan, hasOrgAccess, orgScopeWhere, requireUser } from "@/modules/auth/permissions";
import { ctxForUser } from "@/modules/auth/session";
import { normalizeRecipients } from "@/modules/mail/compose";
import { mailConfig } from "@/modules/mail/mailbox";
import { notify } from "@/modules/notifications/service";
import { PAUSED_BY_CUSTOMER, pauseScheduledRepliesForCustomerMessage } from "./scheduled-pause";
export { listScheduledReplies, OPEN_SCHEDULED_STATUSES, type ScheduledReplyItem } from "./scheduled-list";
import { createCommentSchema, type scheduleReplySchema } from "./schemas";
import { addCommentInTransaction } from "./service";
import { assertNotInTrash } from "./trash";

/**
 * „Später senden“: Eine öffentliche Antwort mit Sendezeitpunkt. Bis zum Senden ist sie keine Nachricht des Tickets –
 * der Kunde sieht sie nicht (weder per E-Mail noch im Kundenportal), sie zählt nicht als erste Reaktion (SLA) und steht
 * nicht im Suchindex. Der Worker (Job `replies.scheduled`) legt sie zum Zeitpunkt über denselben Kern wie jede Antwort
 * an – mit dem Verfasser als Handelndem; Status, SLA, E-Mail-Versand und Audit gelten dann unverändert.
 * Hat der Kunde inzwischen geschrieben, sendet niemand automatisch: Die Antwort wird pausiert und der Verfasser
 * benachrichtigt (scheduled-pause.ts).
 */

/** Frühester Sendezeitpunkt (sonst „Jetzt senden“) und spätester (Planung, nicht Archiv). */
const MIN_LEAD_MS = 60_000;
const MAX_LEAD_MS = 90 * 86_400_000;
/** Bricht der Worker mitten im Senden ab, gilt die Antwort nach dieser Zeit wieder als geplant (die Nachricht entsteht nur zusammen mit „gesendet“). */
const SENDING_STALE_MS = 10 * 60_000;

type Tx = Prisma.TransactionClient;

async function loadTicketForReply(db: Db, ctx: Ctx, ref: string) {
  const ticket = await db.ticket.findFirst({
    where: { AND: [/^\d{1,9}$/.test(ref) ? { number: Number(ref) } : { id: ref }, orgScopeWhere(ctx)] },
    select: { id: true, number: true, subject: true, organizationId: true, status: true, deletedAt: true, mergedIntoId: true },
  });
  if (!ticket) throw new NotFoundError("Ticket");
  return ticket;
}

export async function scheduleReply(ctx: Ctx, ref: string, input: z.output<typeof scheduleReplySchema>, now = new Date()) {
  assertCan(ctx, "ticket.write");
  const user = requireUser(ctx);
  return inTransaction(prisma, async (tx) => {
    const ticket = await loadTicketForReply(tx, ctx, ref);
    assertNotInTrash(ticket);
    if (ticket.status === "CLOSED" || ticket.mergedIntoId) throw new ConflictError("Geschlossene Tickets können nicht mehr beantwortet werden. Legen Sie ein Folgeticket an.");
    const sendAt = new Date(input.sendAt);
    if (sendAt.getTime() < now.getTime() + MIN_LEAD_MS) throw new ValidationError("Der Sendezeitpunkt liegt in der Vergangenheit oder in weniger als einer Minute – dann bitte direkt senden.");
    if (sendAt.getTime() > now.getTime() + MAX_LEAD_MS) throw new ValidationError("Antworten lassen sich höchstens 90 Tage im Voraus planen.");
    const bodyHtml = sanitizeRichText(input.bodyHtml);
    if (!htmlToText(bodyHtml)) throw new ValidationError("Die Nachricht ist leer.");
    const attachmentIds = [...new Set(input.attachmentIds)];
    if (attachmentIds.length) {
      // Nur eigene, noch nicht zugeordnete Uploads dieses Tickets – wie beim sofortigen Senden.
      const own = await tx.attachment.count({ where: { id: { in: attachmentIds }, ticketId: ticket.id, commentId: null, uploadedById: user.id } });
      if (own !== attachmentIds.length) throw new ValidationError("Mindestens ein Anhang konnte nicht zugeordnet werden.");
    }
    let recipients: { to: string[]; cc: string[] } = { to: [], cc: [] };
    if (input.email?.send) {
      const config = mailConfig();
      if (!config) throw new MailDisabledError("Die Antwort kann nicht per E-Mail gesendet werden: Die E-Mail-Anbindung ist nicht eingerichtet (MAIL_MAILBOX ist nicht gesetzt).");
      recipients = normalizeRecipients({ to: input.email.to, cc: input.email.cc }, config.mailbox);
    }
    const reply = await tx.scheduledReply.create({
      data: {
        ticketId: ticket.id,
        organizationId: ticket.organizationId,
        authorUserId: user.id,
        bodyHtml,
        attachmentIds,
        sendEmail: Boolean(input.email?.send),
        emailTo: recipients.to,
        emailCc: recipients.cc,
        setStatus: input.setStatus ?? null,
        sendAt,
        plannedAt: now,
      },
    });
    await audit(tx, ctx, { action: "scheduled_reply.create", entityType: "scheduled_reply", entityId: reply.id, organizationId: ticket.organizationId, ticketId: ticket.id, metadata: { sendAt: sendAt.toISOString(), mailTo: recipients.to, attachments: attachmentIds.length } });
    return { id: reply.id, sendAt };
  });
}

async function loadOwnReply(ctx: Ctx, ref: string, id: string, options: { allowAdmin?: boolean } = {}) {
  const user = requireUser(ctx);
  const ticket = await loadTicketForReply(prisma, ctx, ref);
  const reply = await prisma.scheduledReply.findFirst({ where: { id, ticketId: ticket.id } });
  if (!reply) throw new NotFoundError("Geplante Antwort");
  if (reply.authorUserId !== user.id && !(options.allowAdmin && user.role === "ADMIN")) throw new ForbiddenError("Nur der Verfasser kann diese geplante Antwort senden oder bearbeiten.");
  return { ticket, reply };
}

/**
 * Abbrechen – oder „Bearbeiten“ (`edit`): Die Antwort wird abgebrochen und mit Text, Empfängern und Anhängen in den
 * Editor zurückgeholt; geplant wird sie dort neu.
 */
export async function cancelScheduledReply(ctx: Ctx, ref: string, id: string, options: { edit?: boolean } = {}) {
  assertCan(ctx, "ticket.write");
  const { ticket, reply } = await loadOwnReply(ctx, ref, id, { allowAdmin: !options.edit });
  const result = await prisma.scheduledReply.updateMany({
    where: { id: reply.id, status: { in: ["SCHEDULED", "PAUSED", "FAILED"] } },
    data: { status: "CANCELED", statusReason: options.edit ? "Zum Bearbeiten in den Editor geholt" : "Abgebrochen" },
  });
  if (result.count === 0) throw new ConflictError("Diese Antwort wird gerade gesendet oder wurde bereits gesendet.");
  await audit(prisma, ctx, { action: "scheduled_reply.cancel", entityType: "scheduled_reply", entityId: reply.id, organizationId: ticket.organizationId, ticketId: ticket.id, metadata: { sendAt: reply.sendAt.toISOString(), reason: options.edit ? "zum Bearbeiten" : "abgebrochen" } });
  const attachments = reply.attachmentIds.length ? await prisma.attachment.findMany({ where: { id: { in: reply.attachmentIds }, ticketId: ticket.id, commentId: null }, select: { id: true, fileName: true, sizeBytes: true } }) : [];
  return { bodyHtml: reply.bodyHtml, email: reply.sendEmail ? { to: reply.emailTo, cc: reply.emailCc } : null, setStatus: reply.setStatus, attachments };
}

/** „Jetzt senden“ – auch eine pausierte oder fehlgeschlagene Antwort, auf ausdrücklichen Wunsch des Verfassers. */
export async function sendScheduledReplyNow(ctx: Ctx, ref: string, id: string, now = new Date()) {
  assertCan(ctx, "ticket.write");
  const { reply } = await loadOwnReply(ctx, ref, id);
  return performSend(ctx, reply.id, ["SCHEDULED", "PAUSED", "FAILED"], now, "manual");
}

async function performSend(ctx: Ctx, id: string, from: ScheduledReplyStatus[], now: Date, trigger: "manual" | "schedule") {
  // Atomar übernehmen: nie zweimal senden (Worker und „Jetzt senden“ gleichzeitig).
  const claimed = await prisma.scheduledReply.updateMany({ where: { id, status: { in: from } }, data: { status: "SENDING" } });
  if (claimed.count === 0) throw new ConflictError("Diese Antwort wird gerade gesendet oder wurde bereits gesendet oder abgebrochen.");
  try {
    return await inTransaction(prisma, async (tx) => {
      const reply = await tx.scheduledReply.findUniqueOrThrow({ where: { id } });
      const input = createCommentSchema.parse({
        kind: "PUBLIC_REPLY",
        bodyHtml: reply.bodyHtml,
        attachmentIds: reply.attachmentIds,
        ...(reply.setStatus ? { setStatus: reply.setStatus } : {}),
        ...(reply.sendEmail ? { email: { send: true, to: reply.emailTo, cc: reply.emailCc } } : {}),
      });
      const created = await addCommentInTransaction(tx, ctx, reply.ticketId, input, now, { scheduledReplyId: reply.id });
      await tx.scheduledReply.update({ where: { id }, data: { status: "SENT", statusReason: null, commentId: created.id, sentAt: now } });
      if (trigger === "manual") {
        await audit(tx, ctx, { action: "scheduled_reply.send_now", entityType: "scheduled_reply", entityId: id, organizationId: reply.organizationId, ticketId: reply.ticketId, metadata: { sendAt: reply.sendAt.toISOString() } });
      }
      return created;
    });
  } catch (err) {
    const reason = err instanceof AppError ? err.message : "Unerwarteter Fehler beim Senden";
    await failReply(id, reason, now, trigger === "schedule");
    if (!(err instanceof AppError)) logger.error({ err, scheduledReplyId: id }, "Geplante Antwort konnte nicht gesendet werden");
    throw err;
  }
}

async function failReply(id: string, reason: string, now: Date, notifyAuthor: boolean, status: "FAILED" | "PAUSED" = "FAILED") {
  const reply = await prisma.scheduledReply.update({ where: { id }, data: { status, statusReason: reason.slice(0, 500) } });
  if (notifyAuthor) {
    await notify(prisma, {
      userId: reply.authorUserId,
      type: status === "PAUSED" ? "SCHEDULED_REPLY_PAUSED" : "SCHEDULED_REPLY_FAILED",
      title: status === "PAUSED" ? "Geplante Antwort pausiert" : "Geplante Antwort nicht gesendet",
      body: reason,
      ticketId: reply.ticketId,
      dedupeKey: `scheduled-${status.toLowerCase()}:${id}:${now.getTime()}`,
    }, now);
  }
  await audit(prisma, workerCtx(), { action: status === "PAUSED" ? "scheduled_reply.paused" : "scheduled_reply.failed", entityType: "scheduled_reply", entityId: id, organizationId: reply.organizationId, ticketId: reply.ticketId, metadata: { sendAt: reply.sendAt.toISOString(), reason } });
}

/**
 * Job `replies.scheduled` (30 s): fällige Antworten senden – im Namen des Verfassers. Vorher geprüft: Hat der Kunde nach
 * der Planung geschrieben (dann pausieren), liegt das Ticket im Papierkorb (pausieren), ist es geschlossen oder
 * zusammengeführt, ist der Verfasser deaktiviert oder hat keinen Zugriff mehr (fehlgeschlagen) – jeweils mit
 * Benachrichtigung an den Verfasser.
 */
export async function processScheduledReplies(now = new Date()): Promise<{ sent: number; paused: number; failed: number }> {
  const counts = { sent: 0, paused: 0, failed: 0 };
  // Abgebrochene Sendeversuche (Worker beendet mitten in der Transaktion): Es gibt keine Nachricht – erneut einplanen.
  await prisma.scheduledReply.updateMany({ where: { status: "SENDING", commentId: null, updatedAt: { lt: new Date(now.getTime() - SENDING_STALE_MS) } }, data: { status: "SCHEDULED" } });
  const due = await prisma.scheduledReply.findMany({
    where: { status: "SCHEDULED", sendAt: { lte: now } },
    orderBy: { sendAt: "asc" },
    take: 50,
    include: { ticket: { select: { id: true, status: true, deletedAt: true, mergedIntoId: true, lastCustomerMessageAt: true, organizationId: true } } },
  });
  for (const reply of due) {
    try {
      const t = reply.ticket;
      if (t.lastCustomerMessageAt && t.lastCustomerMessageAt > reply.plannedAt) {
        // Zweite Sicherung neben dem Pausieren beim Eingang der Kundennachricht.
        await inTransaction(prisma, (tx: Tx) => pauseScheduledRepliesForCustomerMessage(tx, workerCtx(), t, now));
        counts.paused++;
        continue;
      }
      if (t.deletedAt) {
        await failReply(reply.id, "Ticket im Papierkorb – nach dem Wiederherstellen „Jetzt senden“ oder neu planen", now, true, "PAUSED");
        counts.paused++;
        continue;
      }
      if (t.status === "CLOSED" || t.mergedIntoId) {
        await failReply(reply.id, "Das Ticket ist geschlossen; die Antwort wurde nicht gesendet.", now, true);
        counts.failed++;
        continue;
      }
      const ctx = await ctxForUser(reply.authorUserId);
      if (!ctx || !hasOrgAccess(ctx.scope, t.organizationId)) {
        await failReply(reply.id, ctx ? "Der Verfasser hat keinen Zugriff mehr auf diesen Kunden." : "Der Verfasser ist deaktiviert.", now, Boolean(ctx));
        counts.failed++;
        continue;
      }
      await performSend(ctx, reply.id, ["SCHEDULED"], now, "schedule");
      counts.sent++;
    } catch (err) {
      counts.failed++;
      if (!(err instanceof AppError)) logger.error({ err, scheduledReplyId: reply.id }, "Geplante Antwort konnte nicht verarbeitet werden");
    }
  }
  return counts;
}

export { PAUSED_BY_CUSTOMER };
