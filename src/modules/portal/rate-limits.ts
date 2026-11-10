import { RateLimiter } from "@/lib/rate-limit";
import { TooManyRequestsError } from "@/lib/errors";

/**
 * Ratenbegrenzung der Anmeldung im Kundenportal (je IP-Adresse): Start der Anmeldung, Rücksprung von Microsoft und
 * Entwicklungs-Anmeldung zählen gemeinsam – 30 Versuche in 10 Minuten. Das bremst Durchprobieren und Last,
 * ohne Kunden hinter einem gemeinsamen Internetanschluss zu behindern.
 */
export const portalLoginLimiter = new RateLimiter(30, 10 * 60 * 1000);

export function assertLoginRate(ip: string | undefined): void {
  if (!portalLoginLimiter.take(ip ?? "unbekannt")) throw new TooManyRequestsError("Zu viele Anmeldeversuche. Bitte warten Sie einige Minuten und versuchen Sie es dann erneut.");
}

/**
 * Grenzen für angemeldete Ansprechpartner (je Ansprechpartner, nicht je IP-Adresse): Ein übernommenes oder
 * missbrauchtes Konto soll das Support-Team nicht mit Tickets, Nachrichten und Uploads fluten und die Anwendung nicht
 * mit Abfragen belasten können. Die Werte liegen weit über dem, was ein Mensch im Portal braucht.
 */
const LIMITS = {
  /** Alle Abfragen der Portal-API (Listen, Tickets, Anhänge, Wissen). */
  read: new RateLimiter(600, 5 * 60_000),
  /** Alle schreibenden Anfragen zusammen. */
  write: new RateLimiter(60, 10 * 60_000),
  /** Neue Tickets. */
  ticket: new RateLimiter(10, 60 * 60_000),
  /** Neue Tickets je Tag. */
  ticketDay: new RateLimiter(40, 24 * 60 * 60_000),
  /** Antworten. */
  reply: new RateLimiter(30, 60 * 60_000),
};
export type PortalRateKind = keyof typeof LIMITS;

const TOO_MANY = "Zu viele Anfragen in kurzer Zeit. Bitte warten Sie einige Minuten und versuchen Sie es dann erneut.";

export function assertPortalRate(contactId: string, kind: PortalRateKind): void {
  if (!LIMITS[kind].take(contactId)) throw new TooManyRequestsError(kind === "ticket" || kind === "ticketDay" ? "Sie haben in kurzer Zeit sehr viele Tickets eröffnet. Bitte warten Sie etwas – oder ergänzen Sie ein bestehendes Ticket." : TOO_MANY);
}

/** Nur für Tests. */
export function resetPortalRates(): void {
  for (const limiter of Object.values(LIMITS)) limiter.reset();
  portalLoginLimiter.reset();
}
