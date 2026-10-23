import type { ScheduledReplyStatus } from "@/generated/prisma/enums";
import type { Db } from "@/lib/db";

/** Noch nicht gesendet, also im Verlauf sichtbar und vor dem Aufräumen der Anhänge geschützt. */
export const OPEN_SCHEDULED_STATUSES: ScheduledReplyStatus[] = ["SCHEDULED", "SENDING", "PAUSED", "FAILED"];

/** Offene geplante Antworten eines Tickets für den Verlauf („Geplant für …“, „Pausiert“). */
export async function listScheduledReplies(db: Db, ticketId: string, viewerId: string | null) {
  const rows = await db.scheduledReply.findMany({ where: { ticketId, status: { in: OPEN_SCHEDULED_STATUSES } }, orderBy: [{ sendAt: "asc" }, { id: "asc" }], include: { author: { select: { id: true, name: true } } } });
  const attachmentIds = rows.flatMap((r) => r.attachmentIds);
  const attachments = attachmentIds.length ? await db.attachment.findMany({ where: { id: { in: attachmentIds }, ticketId }, select: { id: true, fileName: true, mimeType: true, sizeBytes: true } }) : [];
  return rows.map((r) => ({
    id: r.id,
    status: r.status,
    statusReason: r.statusReason,
    sendAt: r.sendAt,
    plannedAt: r.plannedAt,
    author: r.author,
    /** Nur der Verfasser sendet, bearbeitet oder bricht ab (Administratoren dürfen abbrechen). */
    mine: r.authorUserId === viewerId,
    bodyHtml: r.bodyHtml,
    email: r.sendEmail ? { to: r.emailTo, cc: r.emailCc } : null,
    setStatus: r.setStatus,
    attachments: r.attachmentIds.flatMap((id) => attachments.filter((a) => a.id === id)),
  }));
}
export type ScheduledReplyItem = Awaited<ReturnType<typeof listScheduledReplies>>[number];
