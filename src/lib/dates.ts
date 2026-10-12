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
