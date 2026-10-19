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
