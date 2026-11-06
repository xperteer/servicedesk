import type { Prisma } from "@/generated/prisma/client";
import { autoCloseSolvedDays } from "@/modules/tickets/settings";
import { workerCtx } from "@/lib/context";
import { prisma } from "@/lib/db";
import { env } from "@/lib/env";
import { ACTIVE_STATUSES, SLA_PAUSING_STATUSES } from "@/lib/labels";
import { logger } from "@/lib/logger";
import { cleanupOrphanAttachments } from "@/modules/attachments/service";
import { failStaleAnalyses, queueAutoAnalysis } from "@/modules/ai/analysis";
import { processEmbeddingQueue } from "@/modules/ai/indexing";
import { audit } from "@/modules/audit/audit";
import { processTimeRules, runEventRules } from "@/modules/automation/engine";
import { deleteExpiredSessions } from "@/modules/auth/session";
import { deleteExpiredPortalSessions } from "@/modules/portal/session";
import { runLexwareSync } from "@/modules/lexware/sync";
import { syncDirectConnections } from "@/modules/teamviewer/direct-service";
import { syncRemoteSessions } from "@/modules/teamviewer/service";
import { processPreparedDrafts } from "@/modules/ai/copilot";
import { deleteOldLoginCodes } from "@/modules/portal/email-login";
import { processLogoQueue } from "@/modules/logos/service";
import { cleanupMonitoring, evaluateMonitoring } from "@/modules/monitoring/evaluate";
import type { DomainEvent, DomainEventType } from "@/modules/events/outbox";
import { syncMailbox } from "@/modules/mail/inbound";
import { sendMailForComment, sendQueuedMail } from "@/modules/mail/outbound";
import { processNotificationDeliveries } from "@/modules/notifications/deliver";
import { assigneeOrAdmins, notify } from "@/modules/notifications/service";
import { systemUpdateTicket } from "@/modules/tickets/service";
import { processSlaRecompute } from "@/modules/tickets/holiday-service";
import { processScheduledReplies } from "@/modules/tickets/scheduled";
import { processTicketMetrics } from "@/modules/reports/metrics";
import { afterTicketSolved, processDueSurveys } from "@/modules/survey/solved-notice";
import { processQuotaAlerts } from "@/modules/time/quota-alerts";
import { purgeExpiredTickets } from "@/modules/tickets/trash";
import { slaState } from "@/modules/tickets/sla";
import { notifyTeamsNewTicket } from "@/modules/teams/service";

/**
 * Hintergrundjobs. Jede Funktion ist für sich aufrufbar und idempotent –
 * der Worker (main.ts) plant sie lediglich über BullMQ ein.
 */

const MAX_ATTEMPTS = 8;

type EventOf<T extends DomainEventType> = Extract<DomainEvent, { type: T }> & { eventId: string };
type Handler<T extends DomainEventType> = (event: EventOf<T>) => Promise<void>;

/**
 * Ereignis-Handler. Regeln (docs/AUTOMATIONEN.md) laufen bei `ticket.created`, `ticket.updated` und Kundennachrichten
 * (`comment.created` mit Verfasser CONTACT) – nicht bei Ereignissen, die eine Regel selbst ausgelöst hat
 * (`causedByRuleId`). Erweiterungspunkte der späteren Phasen:
 *  - `time_entry.created`  → Aktivitätsdaten für Zeitbuchungsvorschläge (Phase 4)
 * Den Wissensindex (Embeddings) hält der Job `ai.embeddings` aktuell – vorgemerkt wird beim Speichern (search/service.ts).
 */
const handlers: { [T in DomainEventType]?: Handler<T> } = {
  // KI-Analyse (Phase 3): nur vormerken – ausgeführt wird sie von der Analyse-Schleife des Workers (main.ts), damit ein
  // langsamer KI-Aufruf die Outbox nicht aufhält. Ausgeschaltet, Kunde ausgeschlossen oder Budget erreicht: nichts.
  "ticket.created": async (event) => {
    await queueAutoAnalysis(event.ticketId);
    // Teams-Meldung für E-Mail- und Portal-Tickets (wirft nie; Fehler stehen in der Verwaltung).
    await notifyTeamsNewTicket(event.ticketId);
    await runEventRules("TICKET_CREATED", { eventId: event.eventId, ticketId: event.ticketId, causedByRuleId: event.causedByRuleId });
  },
  "ticket.updated": async (event) => {
    await runEventRules("TICKET_UPDATED", { eventId: event.eventId, ticketId: event.ticketId, fields: event.fields, causedByRuleId: event.causedByRuleId });
  },
  "ticket.assigned": async (event) => {
    if (!event.assigneeId || event.assigneeId === event.actorUserId) return;
    const ticket = await prisma.ticket.findUnique({ where: { id: event.ticketId }, select: { assigneeId: true, deletedAt: true } });
    // Zwischenzeitlich wieder umgehängt oder gelöscht? Dann keine Benachrichtigung.
    if (!ticket || ticket.deletedAt || ticket.assigneeId !== event.assigneeId) return;
    // Die Outbox-ID macht die Benachrichtigung idempotent, falls das Ereignis erneut verarbeitet wird.
    await notify(prisma, { userId: event.assigneeId, type: "TICKET_ASSIGNED", title: "Ihnen wurde ein Ticket zugewiesen", ticketId: event.ticketId, dedupeKey: `assigned:${event.eventId}` });
  },
  // E-Mail-Versand: Die E-Mail wurde bereits zusammen mit der öffentlichen Antwort vorgemerkt; hier wird sie nur
  // sofort angestoßen. Interne Notizen erreichen den Versand nie – für sie existiert keine vorgemerkte E-Mail
  // (Service und Datenbank-Trigger verhindern das). Fehlversuche wiederholt der Job `mail.send`.
  "comment.created": async (event) => {
    if (event.authorType === "CONTACT") {
      await runEventRules("CUSTOMER_MESSAGE", { eventId: event.eventId, ticketId: event.ticketId, commentId: event.commentId, causedByRuleId: event.causedByRuleId });
      return;
    }
    if (event.visibility !== "PUBLIC" || event.authorType !== "AGENT") return;
    await sendMailForComment(event.commentId);
  },
  "mail.queued": async (event) => {
    await sendQueuedMail({ onlyMessageId: event.mailMessageId });
  },
  // Gelöst – gleich durch wen (Mitarbeiter, Regel, Kundenportal): Lösungsmeldung (docs/LOESUNG.md) und
  // Zufriedenheitsumfrage (docs/AUSWERTUNG.md), sofort oder verzögert. Der Versand folgt über `mail.queued`.
  "ticket.status_changed": async (event) => {
    if (event.to !== "SOLVED") return;
    await afterTicketSolved(event.ticketId, event.by);
  },
};

/** Verarbeitet offene Outbox-Ereignisse in Reihenfolge ihrer Entstehung. */
export async function dispatchOutbox(limit = 100): Promise<{ processed: number; failed: number }> {
  let processed = 0;
  let failed = 0;
  const events = await prisma.outboxEvent.findMany({ where: { processedAt: null, attempts: { lt: MAX_ATTEMPTS } }, orderBy: { createdAt: "asc" }, take: limit });
  for (const row of events) {
    // Atomar beanspruchen, damit parallele Worker dasselbe Ereignis nicht doppelt verarbeiten.
    const claimed = await prisma.outboxEvent.updateMany({ where: { id: row.id, processedAt: null, attempts: row.attempts }, data: { attempts: { increment: 1 } } });
    if (claimed.count === 0) continue;
    try {
      const handler = handlers[row.type as DomainEventType] as Handler<DomainEventType> | undefined;
      if (handler) await handler({ type: row.type, eventId: row.id, ...(row.payload as object) } as EventOf<DomainEventType>);
      await prisma.outboxEvent.update({ where: { id: row.id }, data: { processedAt: new Date(), lastError: null } });
      processed++;
    } catch (err) {
      failed++;
      const message = err instanceof Error ? err.message : String(err);
      await prisma.outboxEvent.update({ where: { id: row.id }, data: { lastError: message.slice(0, 1000) } });
      logger.error({ err, eventId: row.id, type: row.type }, "Outbox-Ereignis konnte nicht verarbeitet werden");
    }
  }
  return { processed, failed };
}

/**
 * Empfänger einer Benachrichtigung zu einem Ticket: der Bearbeiter – sofern er aktiv ist und auf den Kunden
 * zugreifen darf –, sonst alle aktiven Administratoren.
 */
async function recipientsFor(assigneeId: string | null, organizationId: string): Promise<string[]> {
  return assigneeOrAdmins(prisma, assigneeId, organizationId);
}

/** Fällige Wiedervorlagen: benachrichtigen und wartende Tickets wieder öffnen. */
export async function processFollowUps(now = new Date()): Promise<number> {
  const due = await prisma.ticket.findMany({
    where: { followUpAt: { lte: now }, status: { in: ACTIVE_STATUSES }, mergedIntoId: null, deletedAt: null },
    select: { id: true, organizationId: true, number: true, status: true, assigneeId: true, followUpAt: true, followUpNote: true },
    take: 500,
  });
  let handled = 0;
  for (const ticket of due) {
    try {
      // Reihenfolge: erst das Ticket wieder öffnen (idempotent), dann melden. Die Benachrichtigung dient als
      // Erledigt-Marke – schlägt das Öffnen fehl, wird beim nächsten Lauf alles erneut versucht.
      if (SLA_PAUSING_STATUSES.includes(ticket.status)) {
        // followUpAt ausdrücklich beibehalten: der Mitarbeiter hakt die Wiedervorlage selbst ab.
        await systemUpdateTicket(workerCtx(), ticket.id, { status: "OPEN" }, now);
      }
      const key = `followup:${ticket.id}:${ticket.followUpAt!.toISOString()}`;
      let created = false;
      for (const userId of await recipientsFor(ticket.assigneeId, ticket.organizationId)) {
        created = (await notify(prisma, { userId, type: "FOLLOW_UP_DUE", title: "Wiedervorlage fällig", body: ticket.followUpNote, ticketId: ticket.id, dedupeKey: `${key}:${userId}` })) || created;
      }
      if (!created) continue; // bereits verarbeitet
      await audit(prisma, workerCtx(), { action: "ticket.followup_due", entityType: "ticket", entityId: ticket.id, organizationId: ticket.organizationId, ticketId: ticket.id, metadata: { followUpAt: ticket.followUpAt!.toISOString() } });
      handled++;
    } catch (err) {
      logger.error({ err, ticketId: ticket.id }, "Wiedervorlage konnte nicht verarbeitet werden");
    }
  }
  return handled;
}

/** Manuell gesetzte Fälligkeit erreicht: einmalig benachrichtigen. */
export async function processDueDates(now = new Date()): Promise<number> {
  const due = await prisma.ticket.findMany({
    where: { dueAt: { lte: now }, status: { in: ACTIVE_STATUSES }, mergedIntoId: null, deletedAt: null },
    select: { id: true, organizationId: true, assigneeId: true, dueAt: true },
    take: 500,
  });
  let handled = 0;
  for (const ticket of due) {
    let created = false;
    for (const userId of await recipientsFor(ticket.assigneeId, ticket.organizationId)) {
      created = (await notify(prisma, { userId, type: "DUE_DATE_REACHED", title: "Fälligkeit erreicht", ticketId: ticket.id, dedupeKey: `due:${ticket.id}:${ticket.dueAt!.toISOString()}:${userId}` })) || created;
    }
    if (created) handled++;
  }
  return handled;
}

/** SLA-Überwachung: benachrichtigt einmalig bei gefährdeten und verletzten Fristen. */
export async function scanSla(now = new Date()): Promise<{ atRisk: number; breached: number }> {
  const tickets = await prisma.ticket.findMany({
    where: { status: { in: ACTIVE_STATUSES }, mergedIntoId: null, deletedAt: null, OR: [{ resolutionDueAt: { not: null } }, { firstResponseDueAt: { not: null } }] },
    select: { id: true, organizationId: true, number: true, status: true, assigneeId: true, firstResponseDueAt: true, firstRespondedAt: true, resolutionDueAt: true, slaPausedAt: true, solvedAt: true },
    take: 2000,
  });
  const result = { atRisk: 0, breached: 0 };
  for (const ticket of tickets) {
    const sla = slaState(ticket, now);
    if ((sla.state !== "atRisk" && sla.state !== "breached") || !sla.nextDueAt) continue;
    const kind = sla.kind === "firstResponse" ? "Reaktionsfrist" : "Lösungsfrist";
    const breached = sla.state === "breached";
    let created = false;
    for (const userId of await recipientsFor(ticket.assigneeId, ticket.organizationId)) {
      created =
        (await notify(prisma, {
          userId,
          type: breached ? "SLA_BREACHED" : "SLA_AT_RISK",
          title: breached ? `${kind} überschritten` : `${kind} läuft bald ab`,
          ticketId: ticket.id,
          dedupeKey: `sla:${sla.state}:${sla.kind}:${ticket.id}:${sla.nextDueAt.toISOString()}:${userId}`,
        })) || created;
    }
    if (created) result[breached ? "breached" : "atRisk"]++;
  }
  return result;
}

/** Schließt gelöste Tickets nach der konfigurierten Frist endgültig. */
export async function autoCloseSolved(now = new Date(), daysOverride?: number): Promise<number> {
  // Frist aus der Verwaltung (Regeln → Gelöste Tickets schließen), sonst die Vorgabe der Server-Konfiguration.
  const days = daysOverride ?? (await autoCloseSolvedDays());
  if (days <= 0) return 0;
  const cutoff = new Date(now.getTime() - days * 86_400_000);
  const tickets = await prisma.ticket.findMany({ where: { status: "SOLVED", solvedAt: { lte: cutoff }, deletedAt: null }, select: { id: true, organizationId: true }, take: 500 });
  let closed = 0;
  for (const ticket of tickets) {
    try {
      await systemUpdateTicket(workerCtx(), ticket.id, { status: "CLOSED" }, now);
      await audit(prisma, workerCtx(), { action: "ticket.auto_close", entityType: "ticket", entityId: ticket.id, organizationId: ticket.organizationId, ticketId: ticket.id, metadata: { afterDays: days } });
      closed++;
    } catch (err) {
      // Ein einzelnes Ticket darf den Lauf nicht abbrechen.
      logger.error({ err, ticketId: ticket.id }, "Ticket konnte nicht automatisch geschlossen werden");
    }
  }
  return closed;
}

/** Aufräumen: verwaiste Uploads, abgelaufene Sitzungen, verarbeitete Outbox-Ereignisse, alte gelesene Benachrichtigungen, hängen gebliebene KI-Analysen. */
export async function housekeeping(now = new Date()): Promise<Record<string, number>> {
  const outboxCutoff = new Date(now.getTime() - 30 * 86_400_000);
  const notificationCutoff = new Date(now.getTime() - 90 * 86_400_000);
  const [attachments, sessions, portalSessions, portalLoginCodes, outbox, notifications, staleAnalyses] = await Promise.all([
    cleanupOrphanAttachments(24, now),
    deleteExpiredSessions(now),
    deleteExpiredPortalSessions(now),
    deleteOldLoginCodes(now),
    prisma.outboxEvent.deleteMany({ where: { processedAt: { lt: outboxCutoff } } }),
    // Gelesene sowie nie in der Glocke gezeigte (nur Push/E-Mail bzw. Erledigt-Marke), bereits zugestellte Benachrichtigungen.
    prisma.notification.deleteMany({ where: { OR: [{ readAt: { lt: notificationCutoff } }, { inApp: false, deliverAfter: null, createdAt: { lt: notificationCutoff } }] } }),
    failStaleAnalyses(now),
  ]);
  return { attachments, sessions, portalSessions, portalLoginCodes, outbox: outbox.count, notifications: notifications.count, staleAnalyses };
}

/** Stündlicher Kundenabgleich mit Lexware Office; liefert die Zähler (ausgeschaltet oder belegt: leer). */
export async function scheduledLexwareSync(): Promise<Record<string, number>> {
  const outcome = await runLexwareSync(workerCtx(), "schedule");
  if (outcome.state === "ok" || outcome.state === "failed") return { ...outcome.result.counts, failed: outcome.state === "failed" ? 1 : 0 };
  return {};
}

/** Embeddings; liefert die Zähler (übersprungen: leer, damit der Lauf nicht als „interessant“ protokolliert wird). */
export async function scheduledEmbeddings(): Promise<Record<string, number>> {
  const { skipped: _skipped, ...counts } = await processEmbeddingQueue();
  return counts;
}

export const JOBS = {
  "outbox.dispatch": { everyMs: 5_000, run: () => dispatchOutbox() },
  // Benachrichtigungen per Web Push und E-Mail an Mitarbeiter zustellen (Zugriff und Ruhezeit werden hier geprüft).
  "notifications.deliver": { everyMs: 10_000, run: () => processNotificationDeliveries() },
  // E-Mail: Ohne konfiguriertes Postfach (MAIL_MAILBOX) tun beide Jobs nichts.
  "mail.sync": {
    get everyMs() {
      return env().MAIL_SYNC_INTERVAL_SECONDS * 1000;
    },
    run: async () => (await syncMailbox()).counts,
  },
  "mail.send": { everyMs: 60_000, run: async () => (await sendQueuedMail()).counts },
  // „Später senden“: fällige geplante Antworten im Namen des Verfassers senden (pausiert, wenn der Kunde inzwischen schrieb).
  "replies.scheduled": { everyMs: 30_000, run: () => processScheduledReplies() },
  "followups.process": { everyMs: 60_000, run: () => processFollowUps() },
  "survey.due": { everyMs: 5 * 60_000, run: () => processDueSurveys() },
  "due-dates.process": { everyMs: 60_000, run: () => processDueDates() },
  "sla.scan": { everyMs: 5 * 60_000, run: () => scanSla() },
  // Feiertage geändert (Verwaltung → SLA → Feiertage): Fristen offener Tickets einmal neu berechnen.
  "sla.recompute": { everyMs: 60_000, run: () => processSlaRecompute() },
  // Regeln mit Auslöser „Zeit seit … überschritten“: je Regel, Ticket und Zeitraum höchstens einmal (Datenbanksperre).
  "rules.time": { everyMs: 5 * 60_000, run: () => processTimeRules() },
  "tickets.auto-close": { everyMs: 60 * 60_000, run: () => autoCloseSolved() },
  // Papierkorb: Tickets nach Ablauf der Aufbewahrungsfrist (TICKET_TRASH_RETENTION_DAYS) endgültig löschen.
  "tickets.purge-trash": { everyMs: 60 * 60_000, run: () => purgeExpiredTickets() },
  // Kundenlogos: angeforderte Suchen (neue Domain) und Nachholen für Kunden ohne Logo; je Lauf höchstens 20 s.
  "logos.fetch": { everyMs: 2 * 60_000, run: () => processLogoQueue() },
  // Kunden aus Lexware Office: stündlich, nur wenn eingeschaltet und ein API-Schlüssel hinterlegt ist.
  "lexware.sync": { everyMs: 60 * 60_000, run: () => scheduledLexwareSync() },
  // Fernwartung: Zustand und Verbindungsberichte offener Servicefälle aus TeamViewer (je Servicefall höchstens alle 2 Minuten).
  "teamviewer.sync": { everyMs: 60_000, run: () => syncRemoteSessions(workerCtx()) },
  "teamviewer.direct": { everyMs: 10 * 60_000, run: () => syncDirectConnections() },
  // KI-Suchindex: vorgemerkte Tickets und Wissensartikel einbetten (Azure OpenAI); aus, nicht eingerichtet oder Budget erreicht: ohne Wirkung.
  "ai.embeddings": { everyMs: 60_000, run: () => scheduledEmbeddings() },
  // Antwortentwürfe vorab zu neuen Kundennachrichten (nur mit „Antwortentwürfe vorab“; höchstens 3 je Lauf).
  "ai.prepare-drafts": { everyMs: 60_000, run: () => processPreparedDrafts() },
  // Monitoring: Agenten offline, Ausfälle → Ticket und Benachrichtigung, Wiederherstellung → Vermerk (Datenbanksperre).
  "monitoring.evaluate": { everyMs: 60_000, run: () => evaluateMonitoring() },
  // Monitoring: Einzelergebnisse nach 30 Tagen löschen; die Tagesverfügbarkeit bleibt.
  "monitoring.cleanup": { everyMs: 60 * 60_000, run: () => cleanupMonitoring() },
  housekeeping: { everyMs: 60 * 60_000, run: () => housekeeping() },
  // Auswertung: Erstreaktions- und Lösungszeit in Geschäftsminuten nachtragen (docs/AUSWERTUNG.md).
  "reports.metrics": { everyMs: 5 * 60_000, run: () => processTicketMetrics() },
  // Kontingent-Warnung bei 80 % und 100 % – je Vertrag, Periode und Schwelle einmal.
  "quota.alerts": { everyMs: 15 * 60_000, run: () => processQuotaAlerts() },
} satisfies Record<string, { everyMs: number; run: () => Promise<unknown> }>;

export type JobName = keyof typeof JOBS;
export type JobResult = Prisma.JsonValue;
