import type { NotificationType } from "@/generated/prisma/enums";
import type { Ctx } from "@/lib/context";
import { prisma, type Db } from "@/lib/db";
import { ValidationError, NotFoundError, AppError } from "@/lib/errors";
import { audit } from "@/modules/audit/audit";
import { canTriageMail, orgIdWhere, orgScopeWhere, requireUser } from "@/modules/auth/permissions";
import { deviceLabel, effectiveSettings, NOTIFICATION_PREFERENCES, resolveChannels, type NotificationSettingsInput } from "./preferences";
import { assertPushEndpoint, webPushConfig } from "./push";
import { staffMailAvailable } from "./staff-mail";

/**
 * Legt eine Benachrichtigung an; `dedupeKey` verhindert Wiederholungen für dasselbe Ereignis.
 *
 * Die Kanäle bestimmt die Einstellung des Empfängers (Mein Profil → Benachrichtigungen): In-App (Glocke), Web Push und
 * E-Mail. Push und E-Mail werden hier nur vorgemerkt (`deliverAfter`) und vom Worker zugestellt (Job
 * `notifications.deliver`) – nie im Anfrage- oder Eingangsprozess. Die Zeile entsteht auch ohne gewählten Kanal: Sie ist
 * die Erledigt-Marke des Ereignisses (Wiedervorlagen, SLA-Überwachung), nur unsichtbar.
 */
export async function notify(
  db: Db,
  input: { userId: string; type: NotificationType; title: string; body?: string | null; ticketId?: string | null; mailMessageId?: string | null; organizationId?: string | null; dedupeKey?: string | null },
  now = new Date(),
): Promise<boolean> {
  // Nacheinander: `db` ist oft eine Transaktion (eine Verbindung).
  const settings = await db.userNotificationSettings.findUnique({ where: { userId: input.userId } });
  const channels = resolveChannels(settings, input.type);
  const push = channels.push && webPushConfig() !== null && (await db.pushSubscription.count({ where: { userId: input.userId } })) > 0;
  const email = channels.email && staffMailAvailable();
  const result = await db.notification.createMany({
    data: [
      {
        userId: input.userId,
        type: input.type,
        title: input.title,
        body: input.body?.slice(0, 500) ?? null,
        ticketId: input.ticketId ?? null,
        mailMessageId: input.mailMessageId ?? null,
        organizationId: input.organizationId ?? null,
        dedupeKey: input.dedupeKey ?? null,
        inApp: channels.inApp,
        pushStatus: push ? "PENDING" : null,
        emailStatus: email ? "PENDING" : null,
        deliverAfter: push || email ? now : null,
        createdAt: now,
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

/**
 * Empfänger einer Benachrichtigung zu einem Ticket bzw. Kunden: der Bearbeiter – sofern er aktiv ist und auf den Kunden
 * zugreifen darf –, sonst alle aktiven Administratoren.
 */
export async function assigneeOrAdmins(db: Db, assigneeId: string | null, organizationId: string): Promise<string[]> {
  if (assigneeId) {
    const assignee = await db.user.findUnique({ where: { id: assigneeId }, include: { organizationAccess: { select: { organizationId: true } } } });
    const hasAccess = assignee && (assignee.role === "ADMIN" || !assignee.restrictedToOrganizations || assignee.organizationAccess.some((a) => a.organizationId === organizationId));
    if (assignee?.isActive && hasAccess) return [assigneeId];
  }
  const admins = await db.user.findMany({ where: { role: "ADMIN", isActive: true }, select: { id: true } });
  return admins.map((a) => a.id);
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
  // Arten, für die der Benutzer „In der Anwendung“ abgewählt hat, erscheinen nicht in der Glocke (`inApp`).
  const visible = {
    userId: user.id,
    inApp: true,
    // Tickets im Papierkorb: ihre Benachrichtigungen ruhen (nach dem Wiederherstellen sind sie wieder da).
    // Benachrichtigungen zu einem Kunden ohne Ticket (Kontingent-Warnung): nur im Kundenumfang.
    OR: [
      { ticketId: null, mailMessageId: null, organizationId: null },
      { ticket: { is: { ...orgScopeWhere(ctx), deletedAt: null } } },
      { ticketId: null, mailMessageId: null, organization: { is: orgIdWhere(ctx) } },
      ...(canTriageMail(ctx) ? [{ ticketId: null, mailMessageId: { not: null } }] : []),
    ],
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
      /** Nur bei Benachrichtigungen zu einem Kunden ohne Ticket (QUOTA_WARNING): Ziel ist die Kundenseite. */
      organizationId: n.ticketId || n.mailMessageId ? null : n.organizationId,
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

// ───────────────────────────── Mein Profil → Benachrichtigungen ─────────────────────────────

/** Höchstzahl registrierter Geräte je Benutzer. */
export const MAX_PUSH_DEVICES = 20;

export async function getNotificationSettings(ctx: Ctx) {
  const user = requireUser(ctx);
  const [settings, devices] = await Promise.all([
    prisma.userNotificationSettings.findUnique({ where: { userId: user.id } }),
    prisma.pushSubscription.findMany({ where: { userId: user.id }, orderBy: { createdAt: "asc" }, select: { id: true, label: true, createdAt: true, lastSuccessAt: true, lastFailureAt: true, failures: true } }),
  ]);
  const push = webPushConfig();
  return {
    ...effectiveSettings(settings),
    preferences: NOTIFICATION_PREFERENCES,
    /** Web Push: eingerichtet (VAPID-Schlüssel auf dem Server) und der öffentliche Schlüssel für `pushManager.subscribe`. */
    push: { available: push !== null, publicKey: push?.publicKey ?? null },
    /** E-Mail an die eigene Adresse: nur mit eingerichtetem Support-Postfach. */
    email: { available: staffMailAvailable(), address: user.email },
    devices,
  };
}
export type NotificationSettingsView = Awaited<ReturnType<typeof getNotificationSettings>>;

export async function updateNotificationSettings(ctx: Ctx, input: NotificationSettingsInput) {
  const user = requireUser(ctx);
  const data = {
    channels: input.channels,
    quietHoursEnabled: input.quietHoursEnabled,
    quietStartMinutes: input.quietStartMinutes,
    quietEndMinutes: input.quietEndMinutes,
    quietWeekends: input.quietWeekends,
    urgentBypassesQuiet: input.urgentBypassesQuiet,
    timezone: input.timezone,
  };
  await prisma.userNotificationSettings.upsert({ where: { userId: user.id }, create: { userId: user.id, ...data }, update: data });
  await audit(prisma, ctx, {
    action: "notification.settings_update",
    entityType: "user",
    entityId: user.id,
    metadata: { quietHoursEnabled: input.quietHoursEnabled, quietWeekends: input.quietWeekends, push: Object.values(input.channels).filter((c) => c?.push).length, email: Object.values(input.channels).filter((c) => c?.email).length },
  });
}

const base64url = (value: string, bytes: number, what: string) => {
  const raw = Buffer.from(value, "base64url");
  if (!/^[A-Za-z0-9_-]+={0,2}$/.test(value) || raw.length !== bytes) throw new ValidationError(`${what} des Browsers ist ungültig.`);
};

/**
 * Registriert dieses Gerät für Web Push. Dieselbe Adresse (derselbe Browser) gehört immer dem zuletzt angemeldeten
 * Benutzer – meldet sich auf einem Gerät jemand anderes an, gehen die Nachrichten nicht mehr an den Vorgänger.
 */
export async function subscribePush(ctx: Ctx, input: { endpoint: string; keys: { p256dh: string; auth: string } }, userAgent: string | null) {
  const user = requireUser(ctx);
  if (!webPushConfig()) throw new AppError("push_disabled", "Web Push ist auf diesem Server nicht eingerichtet (WEB_PUSH_VAPID_PUBLIC_KEY/WEB_PUSH_VAPID_PRIVATE_KEY).", 409);
  assertPushEndpoint(input.endpoint);
  base64url(input.keys.p256dh, 65, "Der Schlüssel");
  base64url(input.keys.auth, 16, "Das Geheimnis");
  const existing = await prisma.pushSubscription.findUnique({ where: { endpoint: input.endpoint } });
  if (!existing && (await prisma.pushSubscription.count({ where: { userId: user.id } })) >= MAX_PUSH_DEVICES) {
    throw new ValidationError(`Höchstens ${MAX_PUSH_DEVICES} Geräte je Benutzer. Bitte zuerst ein altes Gerät entfernen.`);
  }
  const label = deviceLabel(userAgent);
  const data = { userId: user.id, p256dh: input.keys.p256dh, auth: input.keys.auth, label, userAgent: userAgent?.slice(0, 300) ?? null, failures: 0, lastError: null };
  const saved = await prisma.pushSubscription.upsert({ where: { endpoint: input.endpoint }, create: { endpoint: input.endpoint, ...data }, update: data });
  if (!existing || existing.userId !== user.id) await audit(prisma, ctx, { action: "push.subscribe", entityType: "push_subscription", entityId: saved.id, metadata: { label } });
  return { id: saved.id, label };
}

export async function unsubscribePush(ctx: Ctx, id: string) {
  const user = requireUser(ctx);
  const existing = await prisma.pushSubscription.findFirst({ where: { id, userId: user.id } });
  if (!existing) throw new NotFoundError("Gerät");
  await prisma.pushSubscription.delete({ where: { id } });
  await audit(prisma, ctx, { action: "push.unsubscribe", entityType: "push_subscription", entityId: id, metadata: { label: existing.label } });
}

/**
 * „Testbenachrichtigung senden“: über alle verfügbaren Kanäle (Glocke, alle registrierten Geräte, E-Mail an die eigene
 * Adresse) – unabhängig von Einstellungen und Ruhezeit. Zugestellt vom Worker wie jede andere Benachrichtigung.
 */
export async function sendTestNotification(ctx: Ctx, now = new Date()) {
  const user = requireUser(ctx);
  await notify(prisma, { userId: user.id, type: "TEST", title: "Testbenachrichtigung", body: "So erscheinen Benachrichtigungen des ServiceDesk auf Ihren Geräten.", dedupeKey: `test:${user.id}:${now.getTime()}` }, now);
  const devices = webPushConfig() ? await prisma.pushSubscription.count({ where: { userId: user.id } }) : 0;
  await audit(prisma, ctx, { action: "notification.test", entityType: "user", entityId: user.id, metadata: { devices, email: staffMailAvailable() } });
  return { devices, email: staffMailAvailable() };
}
