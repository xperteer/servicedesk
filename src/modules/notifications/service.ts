import type { NotificationType } from "@/generated/prisma/enums";
import type { Ctx } from "@/lib/context";
import { prisma, type Db } from "@/lib/db";
import { orgScopeWhere, requireUser } from "@/modules/auth/permissions";

/** Legt eine Benachrichtigung an; `dedupeKey` verhindert Wiederholungen für dasselbe Ereignis. */
export async function notify(
  db: Db,
  input: { userId: string; type: NotificationType; title: string; body?: string | null; ticketId?: string | null; dedupeKey?: string | null },
): Promise<boolean> {
  const result = await db.notification.createMany({
    data: [{ userId: input.userId, type: input.type, title: input.title, body: input.body ?? null, ticketId: input.ticketId ?? null, dedupeKey: input.dedupeKey ?? null }],
    skipDuplicates: true,
  });
  return result.count > 0;
}

export async function listNotifications(ctx: Ctx) {
  const user = requireUser(ctx);
  // Benachrichtigungen zu Tickets, auf deren Kunden der Benutzer keinen Zugriff (mehr) hat, werden nicht ausgeliefert –
  // sonst blieben Betreff und Notizen nach einem Entzug des Zugriffs sichtbar.
  // Hinweis: bei optionalen Relationen ausdrücklich `is` verwenden – ein leeres Filterobjekt direkt
  // an der Relation (`ticket: {}`) träfe in Prisma keine Zeile.
  const visible = { userId: user.id, OR: [{ ticketId: null }, { ticket: { is: orgScopeWhere(ctx) } }] };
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
