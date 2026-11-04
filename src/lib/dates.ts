/**
 * Kalendertage im Geschäftskontext. Buchungsdatum, Vertragslaufzeiten und Kontingentperioden
 * richten sich nach der Ortszeit des Unternehmens – nicht nach UTC und nicht nach der Zeitzone des Servers.
 */
export const BUSINESS_ZONE = "Europe/Berlin";

const dayFormat = new Intl.DateTimeFormat("en-CA", { timeZone: BUSINESS_ZONE, year: "numeric", month: "2-digit", day: "2-digit" });

/** Kalendertag (YYYY-MM-DD) eines Zeitpunkts in der Geschäftszeitzone. */
export function businessDay(at: Date = new Date()): string {
  return dayFormat.format(at);
}

/** Kalendertag als Datum um Mitternacht UTC – die Form, in der DATE-Spalten gelesen und geschrieben werden. */
export function dayToDate(day: string): Date {
  return new Date(`${day}T00:00:00.000Z`);
}

/** Versatz der Geschäftszeitzone gegenüber UTC zu einem Zeitpunkt, in Minuten (Sommerzeit: 120). */
function zoneOffsetMinutes(at: Date): number {
  const parts = new Intl.DateTimeFormat("en-US", { timeZone: BUSINESS_ZONE, hourCycle: "h23", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit" }).formatToParts(at);
  const get = (type: string) => Number(parts.find((p) => p.type === type)?.value ?? 0);
  return (Date.UTC(get("year"), get("month") - 1, get("day"), get("hour"), get("minute")) - Math.floor(at.getTime() / 60_000) * 60_000) / 60_000;
}

/** Beginn eines Kalendertags (YYYY-MM-DD) in der Geschäftszeitzone als Zeitpunkt. */
export function startOfBusinessDay(day: string): Date {
  const utcMidnight = dayToDate(day);
  return new Date(utcMidnight.getTime() - zoneOffsetMinutes(utcMidnight) * 60_000);
}

/** Kalendertag `n` Tage vor bzw. nach `day` (YYYY-MM-DD). */
export function addDays(day: string, n: number): string {
  const d = dayToDate(day);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}
