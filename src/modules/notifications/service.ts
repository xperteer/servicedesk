import type { NotificationType } from "@/generated/prisma/enums";
import type { Ctx } from "@/lib/context";
import { prisma, type Db } from "@/lib/db";
import { canTriageMail, orgScopeWhere, requireUser } from "@/modules/auth/permissions";

/** Legt eine Benachrichtigung an; `dedupeKey` verhindert Wiederholungen für dasselbe Ereignis. */
export async function notify(
  db: Db,
  input: { userId: string; type: NotificationType; title: string; body?: string | null; ticketId?: string | null; mailMessageId?: string | null; dedupeKey?: string | null },
): Promise<boolean> {
  const result = await db.notification.createMany({
    data: [
      {
        userId: input.userId,
        type: input.type,
        title: input.title,
        body: input.body?.slice(0, 500) ?? null,
        ticketId: input.ticketId ?? null,
        mailMessageId: input.mailMessageId ?? null,
        dedupeKey: input.dedupeKey ?? null,
      },
    ],
    skipDuplicates: true,
  });
  return result.count > 0;
}

/** Aktive Benutzer, die auf den Kunden zugreifen dürfen: Administratoren, Agenten ohne Beschränkung und Agenten mit Zugriff auf genau diesen Kunden. */
export async function usersWithOrganizationAccess(db: Db, organizationId: string): Promise<string[]> {
  const users = await db.user.findMany({
    where: { isActive: true, OR: [{ role: "ADMIN" }, { restrictedToOrganizations: false }, { organizationAccess: { some: { organizationId } } }] },
    select: { id: true },
  });
  return users.map((u) => u.id);
}

/** Aktive Benutzer mit vollem Kundenumfang – sie bearbeiten E-Mails, die (noch) keinem Kunden zugeordnet sind. */
export async function usersWithFullAccess(db: Db): Promise<string[]> {
  const users = await db.user.findMany({ where: { isActive: true, OR: [{ role: "ADMIN" }, { restrictedToOrganizations: false }] }, select: { id: true } });
  return users.map((u) => u.id);
}

export async function listNotifications(ctx: Ctx) {
  const user = requireUser(ctx);
  // Benachrichtigungen zu Tickets, auf deren Kunden der Benutzer keinen Zugriff (mehr) hat, werden nicht ausgeliefert –
  // sonst blieben Betreff und Notizen nach einem Entzug des Zugriffs sichtbar.
  // Hinweis: bei optionalen Relationen ausdrücklich `is` verwenden – ein leeres Filterobjekt direkt
  // an der Relation (`ticket: {}`) träfe in Prisma keine Zeile.
  // Meldungen zu nicht zugeordneten E-Mails (Absender und Betreff!) sehen nur Benutzer mit vollem Kundenumfang.
  const visible = {
    userId: user.id,
    // Tickets im Papierkorb: ihre Benachrichtigungen ruhen (nach dem Wiederherstellen sind sie wieder da).
    OR: [{ ticketId: null, mailMessageId: null }, { ticket: { is: { ...orgScopeWhere(ctx), deletedAt: null } } }, ...(canTriageMail(ctx) ? [{ ticketId: null, mailMessageId: { not: null } }] : [])],
  };
  const [items, unread] = await Promise.all([
    prisma.notification.findMany({
      where: visible,
      orderBy: { createdAt: "desc" },
      take: 30,
      include: { ticket: { select: { number: true, subject: true } } },
    }),
    prisma.notification.count({ where: { ...visible, readAt: null } }),
  ]);
  return {
    unread,
    items: items.map((n) => ({
      id: n.id,
      type: n.type,
      title: n.title,
      body: n.body,
      ticketNumber: n.ticket?.number ?? null,
      ticketSubject: n.ticket?.subject ?? null,
      /** Nur bei MAIL_UNASSIGNED: Kennung der E-Mail in der Zuordnungsliste (`GET /mail/messages/:id`). */
      mailMessageId: n.ticketId ? null : n.mailMessageId,
      readAt: n.readAt,
      createdAt: n.createdAt,
    })),
  };
}
export type NotificationList = Awaited<ReturnType<typeof listNotifications>>;

export async function markNotificationsRead(ctx: Ctx, ids?: string[]) {
  const user = requireUser(ctx);
  await prisma.notification.updateMany({
    where: { userId: user.id, readAt: null, ...(ids?.length ? { id: { in: ids } } : {}) },
    data: { readAt: new Date() },
  });
}
