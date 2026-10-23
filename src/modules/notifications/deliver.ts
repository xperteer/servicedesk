import type { NotificationDelivery } from "@/generated/prisma/enums";
import { workerCtx } from "@/lib/context";
import { prisma } from "@/lib/db";
import { logger } from "@/lib/logger";
import { audit } from "@/modules/audit/audit";
import { describeMailError, GraphError } from "@/modules/mail/graph";
import { findConfiguredMailbox } from "@/modules/mail/mailbox";
import { quietDecision } from "./preferences";
import { sendPush, webPushConfig, type PushPayload } from "./push";
import { sendStaffMail, staffMailAvailable } from "./staff-mail";

/**
 * Zustellung von Benachrichtigungen außerhalb der Anwendung (Job `notifications.deliver`, alle 10 s): Web Push an alle
 * Geräte des Empfängers und E-Mail an seine Adresse. Geprüft wird zum Zeitpunkt der Zustellung – nicht beim Anlegen:
 * Ist der Benutzer noch aktiv, darf er das Ticket noch sehen (Kundenumfang, nicht im Papierkorb), liegt eine Ruhezeit an?
 * Inhalt bewusst knapp: Titel, Ticketnummer und Betreff, Link – keine Nachrichtentexte (docs/BENACHRICHTIGUNGEN.md).
 */

/** Ältere Benachrichtigungen werden nicht mehr nach außen zugestellt (z. B. nach einem längeren Ausfall des Workers). */
const MAX_AGE_MS = 24 * 3_600_000;
/** Vorübergehende Fehler beim E-Mail-Versand: neuer Versuch nach 5 Minuten, höchstens eine Stunde lang. */
const EMAIL_RETRY_MS = 5 * 60_000;
const EMAIL_RETRY_WINDOW_MS = 60 * 60_000;
/** So lange gilt eine übernommene Zustellung als in Arbeit (bricht der Worker ab, übernimmt sie danach ein anderer Lauf). */
const LEASE_MS = 10 * 60_000;
/** Nach so vielen Fehlversuchen in Folge wird ein Gerät entfernt. */
const MAX_DEVICE_FAILURES = 10;

const truncate = (text: string, max: number) => (text.length > max ? `${text.slice(0, max - 1)}…` : text);

export async function processNotificationDeliveries(now = new Date(), limit = 50): Promise<{ push: number; email: number; skipped: number; failed: number }> {
  const counts = { push: 0, email: 0, skipped: 0, failed: 0 };
  const due = await prisma.notification.findMany({ where: { deliverAfter: { lte: now } }, orderBy: { deliverAfter: "asc" }, take: limit, select: { id: true, deliverAfter: true } });
  for (const row of due) {
    // Atomar übernehmen: parallele Worker stellen dieselbe Benachrichtigung nicht doppelt zu.
    const claimed = await prisma.notification.updateMany({ where: { id: row.id, deliverAfter: row.deliverAfter }, data: { deliverAfter: new Date(now.getTime() + LEASE_MS) } });
    if (claimed.count === 0) continue;
    try {
      const result = await deliverOne(row.id, now);
      counts.push += result.push === "SENT" ? 1 : 0;
      counts.email += result.email === "SENT" ? 1 : 0;
      counts.skipped += result.push === "SKIPPED" || result.email === "SKIPPED" ? 1 : 0;
      counts.failed += result.push === "FAILED" || result.email === "FAILED" ? 1 : 0;
    } catch (err) {
      logger.error({ err, notificationId: row.id }, "Benachrichtigung konnte nicht zugestellt werden");
      counts.failed++;
      // Unerwarteter Fehler: nicht endlos wiederholen – noch offene Kanäle gelten als fehlgeschlagen.
      await prisma.notification.updateMany({ where: { id: row.id, pushStatus: "PENDING" }, data: { pushStatus: "FAILED" } }).catch(() => undefined);
      await prisma.notification.updateMany({ where: { id: row.id, emailStatus: "PENDING" }, data: { emailStatus: "FAILED" } }).catch(() => undefined);
      await prisma.notification.updateMany({ where: { id: row.id }, data: { deliverAfter: null, deliveredAt: now, deliveryNote: "Fehler bei der Zustellung" } }).catch(() => undefined);
    }
  }
  return counts;
}

type Outcome = { push: NotificationDelivery | null; email: NotificationDelivery | null };

async function deliverOne(id: string, now: Date): Promise<Outcome> {
  const n = await prisma.notification.findUnique({
    where: { id },
    include: {
      ticket: { select: { id: true, number: true, subject: true, priority: true, organizationId: true, deletedAt: true } },
      user: { select: { id: true, email: true, isActive: true, role: true, restrictedToOrganizations: true, organizationAccess: { select: { organizationId: true } }, notificationSettings: true } },
    },
  });
  if (!n) return { push: null, email: null };
  const finish = async (outcome: Outcome, note: string | null, retryAt: Date | null = null) => {
    await prisma.notification.update({
      where: { id },
      data: { pushStatus: outcome.push, emailStatus: outcome.email, deliverAfter: retryAt, deliveredAt: retryAt ? null : now, deliveryNote: note?.slice(0, 300) ?? null },
    });
    return outcome;
  };
  const skipAll = (note: string) => finish({ push: n.pushStatus === "PENDING" ? "SKIPPED" : n.pushStatus, email: n.emailStatus === "PENDING" ? "SKIPPED" : n.emailStatus }, note);

  if (now.getTime() - n.createdAt.getTime() > MAX_AGE_MS) return skipAll("Zu alt für eine Zustellung");
  const u = n.user;
  // Zugriff zum Zeitpunkt der Zustellung – wie bei der Anzeige in der Glocke (notifications/service.ts).
  const fullScope = u.role === "ADMIN" || !u.restrictedToOrganizations;
  if (!u.isActive) return skipAll("Benutzer deaktiviert");
  if (n.ticketId) {
    if (!n.ticket || n.ticket.deletedAt) return skipAll("Ticket nicht mehr vorhanden");
    if (!fullScope && !u.organizationAccess.some((a) => a.organizationId === n.ticket!.organizationId)) return skipAll("Kein Zugriff mehr auf das Ticket");
  } else if (n.mailMessageId && !fullScope) {
    return skipAll("Kein Zugriff auf nicht zugeordnete E-Mails");
  } else if (n.organizationId && !fullScope && !u.organizationAccess.some((a) => a.organizationId === n.organizationId)) {
    return skipAll("Kein Zugriff mehr auf den Kunden");
  }
  const quiet = quietDecision(now, u.notificationSettings, n.type, n.ticket?.priority);
  if (quiet.quiet) return skipAll(quiet.reason ?? "Ruhezeit");

  const url = n.ticket
    ? `/tickets/${n.ticket.number}`
    : n.mailMessageId
      ? `/mail?message=${encodeURIComponent(n.mailMessageId)}`
      : n.organizationId
        ? `/customers/${encodeURIComponent(n.organizationId)}`
        : n.type === "TEST"
          ? "/profile"
          : "/tickets";
  const ticketLine = n.ticket ? truncate(`#${n.ticket.number} ${n.ticket.subject}`, 120) : null;
  const notes: string[] = [];
  let push: NotificationDelivery | null = n.pushStatus;
  let email: NotificationDelivery | null = n.emailStatus;
  let retryAt: Date | null = null;

  if (push === "PENDING") {
    const payload: PushPayload = {
      title: n.title,
      body: ticketLine ?? (n.mailMessageId ? "E-Mail-Eingang: E-Mail ohne Kundenzuordnung" : n.type === "TEST" || n.organizationId ? (n.body ?? "") : ""),
      url,
      tag: n.ticket ? `sd-ticket-${n.ticket.number}` : `sd-${n.id}`,
    };
    const devices = webPushConfig() ? await prisma.pushSubscription.findMany({ where: { userId: u.id } }) : [];
    if (devices.length === 0) {
      push = "SKIPPED";
      notes.push(webPushConfig() ? "Kein Gerät registriert" : "Web Push nicht eingerichtet");
    } else {
      let sent = 0;
      for (const device of devices) {
        const result = await sendPush(device, payload, { urgent: n.type === "SLA_BREACHED" || n.ticket?.priority === "URGENT" });
        if (result.ok) {
          sent++;
          await prisma.pushSubscription.update({ where: { id: device.id }, data: { lastSuccessAt: now, failures: 0, lastError: null } });
        } else if (result.gone || device.failures + 1 >= MAX_DEVICE_FAILURES) {
          // Vom Push-Dienst abgemeldet (404/410) oder dauerhaft fehlerhaft: Gerät entfernen.
          await prisma.pushSubscription.deleteMany({ where: { id: device.id } });
          await audit(prisma, workerCtx(), { action: "push.unsubscribe", entityType: "push_subscription", entityId: device.id, metadata: { label: device.label, reason: result.gone ? "gone" : "failures", userId: u.id } });
        } else {
          await prisma.pushSubscription.update({ where: { id: device.id }, data: { failures: { increment: 1 }, lastFailureAt: now, lastError: result.error.slice(0, 300) } });
          notes.push(`Push: ${result.error}`);
        }
      }
      push = sent > 0 ? "SENT" : "FAILED";
    }
  }

  if (email === "PENDING") {
    const mailbox = staffMailAvailable() ? await findConfiguredMailbox() : null;
    if (!staffMailAvailable()) {
      email = "SKIPPED";
      notes.push("E-Mail-Anbindung nicht eingerichtet");
    } else if (mailbox && !mailbox.isActive) {
      email = "SKIPPED";
      notes.push("E-Mail-Anbindung pausiert");
    } else {
      try {
        await sendStaffMail({ to: u.email, title: n.title, ticket: n.ticket ? { number: n.ticket.number, subject: n.ticket.subject } : null, url, note: n.type === "TEST" || n.organizationId ? n.body : null }, `notification:${n.id}`);
        email = "SENT";
      } catch (err) {
        const transient = err instanceof GraphError && (err.kind === "throttled" || err.kind === "unavailable" || err.kind === "network");
        if (transient && now.getTime() - n.createdAt.getTime() < EMAIL_RETRY_WINDOW_MS) {
          retryAt = new Date(now.getTime() + Math.max(EMAIL_RETRY_MS, err.details.retryAfterMs ?? 0));
          notes.push(`E-Mail: ${describeMailError(err)} – neuer Versuch folgt`);
        } else {
          email = "FAILED";
          notes.push(`E-Mail: ${describeMailError(err)}`);
        }
      }
    }
  }
  return finish({ push, email }, notes.length ? notes.join(" · ") : null, retryAt);
}
