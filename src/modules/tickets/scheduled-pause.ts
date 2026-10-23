import type { Prisma } from "@/generated/prisma/client";
import type { Ctx } from "@/lib/context";
import { audit } from "@/modules/audit/audit";
import { notify } from "@/modules/notifications/service";

type Tx = Prisma.TransactionClient;

/** Grund, wenn der Kunde nach der Planung geschrieben hat. */
export const PAUSED_BY_CUSTOMER = "Kunde hat geantwortet – geplante Antwort pausiert";

/**
 * Hält geplante Antworten eines Tickets an, sobald eine Kundennachricht eingeht (E-Mail, Kundenportal, von Hand erfasst) –
 * in der Transaktion der Nachricht. Der Verfasser erfährt es per Benachrichtigung und entscheidet selbst: „Jetzt senden“,
 * „Bearbeiten“ oder „Abbrechen“. Gesendet wird eine pausierte Antwort nie automatisch.
 */
export async function pauseScheduledRepliesForCustomerMessage(tx: Tx, ctx: Ctx, ticket: { id: string; organizationId: string }, now: Date): Promise<number> {
  const pending = await tx.scheduledReply.findMany({ where: { ticketId: ticket.id, status: "SCHEDULED" }, select: { id: true, authorUserId: true, sendAt: true } });
  for (const reply of pending) {
    const paused = await tx.scheduledReply.updateMany({ where: { id: reply.id, status: "SCHEDULED" }, data: { status: "PAUSED", statusReason: PAUSED_BY_CUSTOMER } });
    if (paused.count === 0) continue;
    await notify(tx, { userId: reply.authorUserId, type: "SCHEDULED_REPLY_PAUSED", title: PAUSED_BY_CUSTOMER, body: `Geplant war der Versand am ${reply.sendAt.toLocaleString("de-DE", { timeZone: "Europe/Berlin", dateStyle: "medium", timeStyle: "short" })}. Bitte prüfen: jetzt senden, bearbeiten oder abbrechen.`, ticketId: ticket.id, dedupeKey: `scheduled-paused:${reply.id}:${now.getTime()}` }, now);
    await audit(tx, ctx, { action: "scheduled_reply.paused", entityType: "scheduled_reply", entityId: reply.id, organizationId: ticket.organizationId, ticketId: ticket.id, metadata: { sendAt: reply.sendAt.toISOString(), reason: PAUSED_BY_CUSTOMER } });
  }
  return pending.length;
}
