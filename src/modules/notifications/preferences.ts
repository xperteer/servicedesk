import { DateTime } from "luxon";
import { z } from "zod";
import type { NotificationType } from "@/generated/prisma/enums";

/**
 * Persönliche Einstellungen für Benachrichtigungen (Mein Profil → Benachrichtigungen): je Benachrichtigungsart die
 * Kanäle In-App, Web Push und E-Mail sowie eine Ruhezeit für Push und E-Mail. Reine Funktionen – vollständig testbar
 * (notifications.test.ts); die Datenbank kennt nur die gespeicherte Abweichung von den Vorgaben.
 */

export type Channels = { inApp: boolean; push: boolean; email: boolean };

/** Arten, die Mitarbeiter einstellen können – in der Reihenfolge der Oberfläche, mit Erklärung. */
export const NOTIFICATION_PREFERENCES: { type: NotificationType; label: string; hint: string; group: "Tickets" | "Kunden" | "Fristen" | "E-Mail" | "Weitere" }[] = [
  { type: "TICKET_ASSIGNED", label: "Mir wurde ein Ticket zugewiesen", hint: "Von einem Kollegen oder einer Regel", group: "Tickets" },
  { type: "MENTION", label: "Erwähnung in einer internen Notiz", hint: "„@Ihr Name“ in einer Notiz", group: "Tickets" },
  { type: "CUSTOMER_REPLY", label: "Kunde hat auf mein Ticket geantwortet", hint: "Per E-Mail oder im Kundenportal", group: "Kunden" },
  { type: "TICKET_CREATED_BY_EMAIL", label: "Neues Ticket per E-Mail", hint: "Noch keinem Bearbeiter zugewiesen", group: "Kunden" },
  { type: "TICKET_CREATED_BY_PORTAL", label: "Neues Ticket im Kundenportal", hint: "Noch keinem Bearbeiter zugewiesen", group: "Kunden" },
  { type: "TICKET_SOLVED_BY_CUSTOMER", label: "Kunde hat ein Ticket als gelöst markiert", hint: "Im Kundenportal", group: "Kunden" },
  { type: "FORWARD_REPLY", label: "Antwort auf eine Weiterleitung", hint: "Z. B. vom Hersteller-Support", group: "Kunden" },
  { type: "SURVEY_UNSATISFIED", label: "Kunde ist unzufrieden", hint: "Bewertung „Unzufrieden“ in der Zufriedenheitsumfrage", group: "Kunden" },
  { type: "QUOTA_WARNING", label: "Supportkontingent fast verbraucht", hint: "Bei 80 % und 100 %, einmal je Periode", group: "Kunden" },
  { type: "SLA_AT_RISK", label: "SLA-Frist läuft bald ab", hint: "Reaktion < 1 h bzw. Lösung < 4 h", group: "Fristen" },
  { type: "SLA_BREACHED", label: "SLA-Frist überschritten", hint: "Gilt als dringend", group: "Fristen" },
  { type: "FOLLOW_UP_DUE", label: "Wiedervorlage fällig", hint: "", group: "Fristen" },
  { type: "DUE_DATE_REACHED", label: "Fälligkeit erreicht", hint: "", group: "Fristen" },
  { type: "SCHEDULED_REPLY_PAUSED", label: "Geplante Antwort pausiert", hint: "Der Kunde hat inzwischen geantwortet", group: "Fristen" },
  { type: "SCHEDULED_REPLY_FAILED", label: "Geplante Antwort nicht gesendet", hint: "", group: "Fristen" },
  { type: "MAIL_UNASSIGNED", label: "E-Mail ohne Kundenzuordnung", hint: "Nur mit Zugriff auf alle Kunden", group: "E-Mail" },
  { type: "MAIL_DELIVERY_FAILED", label: "E-Mail nicht zugestellt", hint: "Eigene Antworten", group: "E-Mail" },
  { type: "RULE_NOTIFICATION", label: "Benachrichtigung durch eine Regel", hint: "Verwaltung → Regeln", group: "Weitere" },
];

/** Vorgaben: In der Anwendung alles; Push für das Persönliche, neue Tickets (E-Mail, Portal) und Fristen; E-Mail nur, wenn man es selbst einschaltet. */
const PUSH_BY_DEFAULT: ReadonlySet<NotificationType> = new Set(["TICKET_ASSIGNED", "CUSTOMER_REPLY", "MENTION", "TICKET_CREATED_BY_EMAIL", "TICKET_CREATED_BY_PORTAL", "SLA_AT_RISK", "SLA_BREACHED", "SCHEDULED_REPLY_PAUSED", "SCHEDULED_REPLY_FAILED", "SURVEY_UNSATISFIED"]);

export function defaultChannels(type: NotificationType): Channels {
  return { inApp: true, push: PUSH_BY_DEFAULT.has(type), email: false };
}

const channelsSchema = z.object({ inApp: z.boolean(), push: z.boolean(), email: z.boolean() });

export const QUIET_DEFAULTS = { quietHoursEnabled: false, quietStartMinutes: 20 * 60, quietEndMinutes: 7 * 60, quietWeekends: false, urgentBypassesQuiet: true, timezone: "Europe/Berlin" } as const;

/** Eingabe von „Einstellungen speichern“ (PUT /api/v1/me/notification-settings). */
export const notificationSettingsSchema = z.object({
  channels: z.partialRecord(z.enum(NOTIFICATION_PREFERENCES.map((p) => p.type) as [NotificationType, ...NotificationType[]]), channelsSchema),
  quietHoursEnabled: z.boolean(),
  quietStartMinutes: z.number().int().min(0).max(1439),
  quietEndMinutes: z.number().int().min(0).max(1439),
  quietWeekends: z.boolean(),
  urgentBypassesQuiet: z.boolean(),
  timezone: z
    .string()
    .min(3)
    .max(60)
    .refine((tz) => DateTime.local().setZone(tz).isValid, "Unbekannte Zeitzone"),
});
export type NotificationSettingsInput = z.output<typeof notificationSettingsSchema>;

export type StoredSettings = {
  channels: unknown;
  quietHoursEnabled: boolean;
  quietStartMinutes: number;
  quietEndMinutes: number;
  quietWeekends: boolean;
  urgentBypassesQuiet: boolean;
  timezone: string;
};

/** Gespeicherte Kanäle (JSON) gegen das Schema lesen – Unbekanntes oder Fehlerhaftes fällt auf die Vorgabe zurück. */
export function storedChannels(raw: unknown): Partial<Record<NotificationType, Channels>> {
  if (!raw || typeof raw !== "object") return {};
  const result: Partial<Record<NotificationType, Channels>> = {};
  for (const [key, value] of Object.entries(raw as Record<string, unknown>)) {
    const parsed = channelsSchema.safeParse(value);
    if (parsed.success) result[key as NotificationType] = parsed.data;
  }
  return result;
}

/** Kanäle einer Art für einen Benutzer. Testbenachrichtigungen gehen immer über alle Kanäle. */
export function resolveChannels(settings: StoredSettings | null, type: NotificationType): Channels {
  if (type === "TEST") return { inApp: true, push: true, email: true };
  return storedChannels(settings?.channels)[type] ?? defaultChannels(type);
}

/** Vollständige Ansicht aller einstellbaren Arten (für die Oberfläche). */
export function effectiveSettings(settings: StoredSettings | null) {
  const stored = storedChannels(settings?.channels);
  return {
    channels: Object.fromEntries(NOTIFICATION_PREFERENCES.map((p) => [p.type, stored[p.type] ?? defaultChannels(p.type)])) as Record<NotificationType, Channels>,
    quietHoursEnabled: settings?.quietHoursEnabled ?? QUIET_DEFAULTS.quietHoursEnabled,
    quietStartMinutes: settings?.quietStartMinutes ?? QUIET_DEFAULTS.quietStartMinutes,
    quietEndMinutes: settings?.quietEndMinutes ?? QUIET_DEFAULTS.quietEndMinutes,
    quietWeekends: settings?.quietWeekends ?? QUIET_DEFAULTS.quietWeekends,
    urgentBypassesQuiet: settings?.urgentBypassesQuiet ?? QUIET_DEFAULTS.urgentBypassesQuiet,
    timezone: settings?.timezone ?? QUIET_DEFAULTS.timezone,
  };
}

/**
 * Liegt `now` in der Ruhezeit? Zeiten über Mitternacht (z. B. 20:00–07:00) sind erlaubt; Beginn = Ende bedeutet
 * „ganztägig“. Am Wochenende (Samstag, Sonntag in der Zeitzone des Benutzers) optional ganztägig.
 */
export function isQuietTime(now: Date, s: Pick<StoredSettings, "quietHoursEnabled" | "quietStartMinutes" | "quietEndMinutes" | "quietWeekends" | "timezone">): boolean {
  const local = DateTime.fromJSDate(now, { zone: s.timezone });
  if (s.quietWeekends && local.weekday >= 6) return true;
  if (!s.quietHoursEnabled) return false;
  const minutes = local.hour * 60 + local.minute;
  const { quietStartMinutes: start, quietEndMinutes: end } = s;
  if (start === end) return true;
  return start < end ? minutes >= start && minutes < end : minutes >= start || minutes < end;
}

/** Dringend: SLA verletzt oder Ticket mit Priorität „Dringend“ – darf (optional) die Ruhezeit durchbrechen. */
export function isUrgent(type: NotificationType, ticketPriority: string | null | undefined): boolean {
  return type === "SLA_BREACHED" || type === "TEST" || ticketPriority === "URGENT";
}

/** Entscheidung für Push und E-Mail zum Zeitpunkt der Zustellung. */
export function quietDecision(now: Date, settings: StoredSettings | null, type: NotificationType, ticketPriority: string | null | undefined): { quiet: boolean; reason: string | null } {
  const s = effectiveSettings(settings);
  if (!isQuietTime(now, s)) return { quiet: false, reason: null };
  if (s.urgentBypassesQuiet && isUrgent(type, ticketPriority)) return { quiet: false, reason: null };
  return { quiet: true, reason: "Ruhezeit" };
}

/** Lesbare Bezeichnung eines Geräts aus der Kennung des Browsers, z. B. „Safari auf iPhone“. */
export function deviceLabel(userAgent: string | null | undefined): string {
  const ua = userAgent ?? "";
  const os = /iPhone/.test(ua) ? "iPhone" : /iPad/.test(ua) ? "iPad" : /Android/.test(ua) ? "Android" : /Windows/.test(ua) ? "Windows" : /Mac OS X|Macintosh/.test(ua) ? "Mac" : /Linux/.test(ua) ? "Linux" : null;
  const browser = /Edg\//.test(ua) ? "Edge" : /Firefox\//.test(ua) ? "Firefox" : /Chrome\//.test(ua) || /CriOS\//.test(ua) ? "Chrome" : /Safari\//.test(ua) ? "Safari" : null;
  if (browser && os) return `${browser} auf ${os}`;
  return browser ?? os ?? "Unbekanntes Gerät";
}
