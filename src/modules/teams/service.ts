import type { z } from "zod";
import type { Ctx } from "@/lib/context";
import { prisma } from "@/lib/db";
import { env } from "@/lib/env";
import { AppError, ValidationError } from "@/lib/errors";
import { logger } from "@/lib/logger";
import { decryptSecret, encryptSecret, secretBoxConfigured } from "@/lib/secret-box";
import { audit } from "@/modules/audit/audit";
import { assertCan } from "@/modules/auth/permissions";
import { newTicketCard, testCard, type TeamsCard } from "./card";
import type { teamsSettingsSchema } from "./schemas";
import { isAllowedWebhookUrl } from "./webhook";

/**
 * Teams-Anbindung (docs/TEAMS.md): Neue Tickets aus E-Mail und Kundenportal werden in einen Kanal gemeldet – als
 * Adaptive Card mit Ticketnummer, Kunde, Betreff, Priorität und Link. Der Versand läuft über die Outbox
 * (`ticket.created`) im Worker. Er wirft nie: Schlägt die Meldung fehl, bleibt das Ticket trotzdem angelegt und der
 * Fehler steht in der Verwaltung.
 */

export const TEAMS_SETTINGS_ID = "default";
export const TEAMS_WEBHOOK_PURPOSE = "teams.webhook";
/** Ohne Antwort von Teams nach dieser Zeit aufgeben (die Meldung ist dann nicht zugestellt). */
const TIMEOUT_MS = 10_000;

type TeamsRow = Awaited<ReturnType<typeof loadSettings>>;

async function loadSettings() {
  return prisma.teamsSettings.findUnique({ where: { id: TEAMS_SETTINGS_ID } });
}

/** Adresse entschlüsseln; null, wenn keine hinterlegt ist. */
function webhookOf(row: TeamsRow): string | null {
  return row?.webhookEncrypted ? decryptSecret(row.webhookEncrypted, TEAMS_WEBHOOK_PURPOSE, "Die gespeicherte Teams-Adresse") : null;
}

function view(row: TeamsRow) {
  return {
    encryptionConfigured: secretBoxConfigured(),
    enabled: row?.enabled ?? false,
    /** Die Adresse selbst wird nie ausgeliefert – nur, dass sie hinterlegt ist, und ihre letzten vier Zeichen. */
    webhook: {
      stored: Boolean(row?.webhookEncrypted),
      last4: row?.webhookEncrypted ? row.webhookLast4 : null,
      updatedAt: row?.webhookEncrypted ? row.webhookUpdatedAt : null,
    },
    lastSentAt: row?.lastSentAt ?? null,
    lastError: row?.lastError ?? null,
    lastErrorAt: row?.lastErrorAt ?? null,
  };
}
export type TeamsSettingsView = ReturnType<typeof view>;

export async function getTeamsSettings(ctx: Ctx): Promise<TeamsSettingsView> {
  assertCan(ctx, "teams.manage");
  return view(await loadSettings());
}

export async function updateTeamsSettings(ctx: Ctx, patch: z.output<typeof teamsSettingsSchema>): Promise<TeamsSettingsView> {
  assertCan(ctx, "teams.manage");
  const current = await loadSettings();
  const data: Record<string, unknown> = {};
  if (patch.webhookUrl !== undefined) {
    if (patch.webhookUrl === null) {
      Object.assign(data, { webhookEncrypted: null, webhookLast4: null, webhookUpdatedAt: null });
    } else {
      Object.assign(data, { webhookEncrypted: encryptSecret(patch.webhookUrl, TEAMS_WEBHOOK_PURPOSE), webhookLast4: patch.webhookUrl.slice(-4), webhookUpdatedAt: new Date() });
    }
  }
  if (patch.enabled !== undefined) data.enabled = patch.enabled;
  // Eingeschaltet ohne Adresse ginge still ins Leere – das lehnen wir ab.
  const hasWebhook = patch.webhookUrl !== undefined ? patch.webhookUrl !== null : Boolean(current?.webhookEncrypted);
  if ((patch.enabled ?? current?.enabled ?? false) && !hasWebhook) {
    throw new ValidationError("Bitte zuerst die Adresse des Teams-Kanals hinterlegen.");
  }
  const row = await prisma.teamsSettings.upsert({ where: { id: TEAMS_SETTINGS_ID }, create: { id: TEAMS_SETTINGS_ID, ...data }, update: data });
  await audit(prisma, ctx, {
    action: "teams.settings_update",
    entityType: "teams",
    entityId: TEAMS_SETTINGS_ID,
    metadata: { enabled: row.enabled, webhookChanged: patch.webhookUrl !== undefined },
  });
  return view(row);
}

/** Schickt eine Testkarte in den Kanal – unabhängig davon, ob die Anbindung eingeschaltet ist. */
export async function testTeamsConnection(ctx: Ctx): Promise<{ ok: boolean; message: string }> {
  assertCan(ctx, "teams.manage");
  const row = await loadSettings();
  const url = webhookOf(row);
  if (!url) throw new ValidationError("Bitte zuerst die Adresse des Teams-Kanals hinterlegen.");
  const result = await postCard(url, testCard(appUrl()))
    .then(() => ({ ok: true as const, message: "Die Testnachricht ist im Teams-Kanal angekommen." }))
    .catch((err: unknown) => ({ ok: false as const, message: describeFailure(err) }));
  await prisma.teamsSettings.updateMany({
    where: { id: TEAMS_SETTINGS_ID },
    data: result.ok ? { lastSentAt: new Date(), lastError: null, lastErrorAt: null } : { lastError: result.message, lastErrorAt: new Date() },
  });
  await audit(prisma, ctx, { action: "teams.test", entityType: "teams", entityId: TEAMS_SETTINGS_ID, metadata: { ok: result.ok } });
  return result;
}

/**
 * Meldung zu einem neuen Ticket (Outbox-Handler `ticket.created`). Nur bei E-Mail- und Portal-Tickets, nur wenn die
 * Anbindung eingeschaltet ist. Wirft nie; Fehler stehen danach in der Verwaltung.
 */
export async function notifyTeamsNewTicket(ticketId: string): Promise<"sent" | "skipped" | "failed"> {
  try {
    const row = await loadSettings();
    if (!row?.enabled || !row.webhookEncrypted) return "skipped";
    const ticket = await prisma.ticket.findUnique({
      where: { id: ticketId },
      select: { number: true, subject: true, priority: true, channel: true, deletedAt: true, organization: { select: { name: true } }, contact: { select: { firstName: true, lastName: true } } },
    });
    if (!ticket || ticket.deletedAt) return "skipped";
    if (ticket.channel !== "EMAIL" && ticket.channel !== "PORTAL") return "skipped";
    const url = webhookOf(row);
    if (!url) return "skipped";
    await postCard(
      url,
      newTicketCard({
        number: ticket.number,
        subject: ticket.subject,
        organization: ticket.organization.name,
        contact: ticket.contact ? [ticket.contact.firstName, ticket.contact.lastName].filter(Boolean).join(" ") : null,
        priority: ticket.priority,
        channel: ticket.channel,
        url: `${appUrl()}/tickets/${ticket.number}`,
      }),
    );
    await prisma.teamsSettings.updateMany({ where: { id: TEAMS_SETTINGS_ID }, data: { lastSentAt: new Date(), lastError: null, lastErrorAt: null } });
    return "sent";
  } catch (err) {
    const message = describeFailure(err);
    logger.warn({ reason: message }, "Teams-Meldung zu einem neuen Ticket nicht zugestellt");
    await prisma.teamsSettings.updateMany({ where: { id: TEAMS_SETTINGS_ID }, data: { lastError: message, lastErrorAt: new Date() } }).catch(() => undefined);
    return "failed";
  }
}

function appUrl(): string {
  return env().APP_URL.replace(/\/$/, "");
}

/** Sendet eine Karte. Umleitungen werden nicht gefolgt – die Adresse bleibt bei Microsoft. */
async function postCard(url: string, card: TeamsCard): Promise<void> {
  // Zweite Prüfung direkt vor dem Senden: gilt auch für Adressen, die vor einer Regeländerung gespeichert wurden.
  const problem = isAllowedWebhookUrl(url);
  if (problem) throw new ValidationError(problem);
  const response = await fetch(url, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(card),
    redirect: "error",
    signal: AbortSignal.timeout(TIMEOUT_MS),
  });
  if (!response.ok) throw new TeamsHttpError(response.status);
}

class TeamsHttpError extends Error {
  constructor(readonly status: number) {
    super(`HTTP ${status}`);
  }
}

/** Kurze, verständliche Meldung für die Verwaltung. Enthält nie die Adresse. */
export function describeFailure(err: unknown): string {
  if (err instanceof TeamsHttpError) {
    if (err.status === 401 || err.status === 403) return "Teams hat die Adresse abgelehnt (nicht berechtigt). Bitte den Workflow bzw. Connector prüfen und die Adresse neu eintragen.";
    if (err.status === 404 || err.status === 410) return "Die Adresse ist in Teams nicht (mehr) vorhanden. Bitte den Workflow bzw. Connector neu anlegen.";
    if (err.status === 429) return "Teams nimmt im Moment keine Meldungen an (zu viele Anfragen). Es wird beim nächsten Ticket erneut versucht.";
    if (err.status >= 500) return `Teams ist vorübergehend nicht erreichbar (HTTP ${err.status}).`;
    return `Teams hat die Meldung abgelehnt (HTTP ${err.status}).`;
  }
  if (err instanceof Error && (err.name === "TimeoutError" || err.name === "AbortError")) return "Teams hat nicht rechtzeitig geantwortet.";
  if (err instanceof Error && err.name === "TypeError") return "Keine Verbindung zu Teams. Netzwerk oder Firewall prüfen.";
  // Fehler der Anwendung (z. B. fehlender Schlüssel oder nicht entschlüsselbare Adresse) sind bereits verständlich formuliert.
  return err instanceof AppError ? err.message : "Die Meldung konnte nicht gesendet werden.";
}

