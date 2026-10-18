import type { Prisma } from "@/generated/prisma/client";
import type { Db } from "@/lib/db";

/**
 * Fachliche Ereignisse. Sie werden transaktional in die Outbox geschrieben und vom Worker
 * an Handler verteilt (src/worker/jobs.ts): E-Mail-Versand bei `comment.created` mit Sichtbarkeit PUBLIC (Phase 2),
 * Vormerken der KI-Analyse bei `ticket.created` (Phase 3).
 */
export type DomainEvent =
  | { type: "ticket.created"; ticketId: string; organizationId: string }
  | { type: "ticket.updated"; ticketId: string; organizationId: string; fields: string[] }
  | { type: "ticket.assigned"; ticketId: string; organizationId: string; assigneeId: string | null; actorUserId: string | null }
  | { type: "ticket.status_changed"; ticketId: string; organizationId: string; from: string; to: string }
  | { type: "ticket.merged"; ticketId: string; organizationId: string; intoTicketId: string }
  | { type: "comment.created"; ticketId: string; organizationId: string; commentId: string; visibility: "PUBLIC" | "INTERNAL"; authorType: "AGENT" | "CONTACT" | "SYSTEM" | "THIRD_PARTY" }
  | { type: "time_entry.created"; ticketId: string; organizationId: string; timeEntryId: string }
  /** Eine E-Mail wurde (erneut) in den Versand gestellt: „Erneut senden“ oder eine Weiterleitung an Dritte. */
  | { type: "mail.queued"; ticketId: string; organizationId: string; mailMessageId: string };

export type DomainEventType = DomainEvent["type"];

export async function emit(db: Db, event: DomainEvent): Promise<void> {
  const { type, ...payload } = event;
  await db.outboxEvent.create({
    data: {
      type,
      aggregateType: "ticket",
      aggregateId: event.ticketId,
      organizationId: event.organizationId,
      payload: payload as Prisma.InputJsonValue,
    },
  });
}
