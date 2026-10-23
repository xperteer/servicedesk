import { DateTime } from "luxon";
import { ValidationError } from "@/lib/errors";

/**
 * Zeiträume und Intervalle der Auswertung – reine Funktionen (reports.test.ts). Alle Grenzen gelten in der Zeitzone
 * des Supports (Europe/Berlin) und sind sommerzeitfest: Ein „Tag“ ist der Kalendertag in Berlin, nicht 24 Stunden UTC.
 */

export const REPORT_ZONE = "Europe/Berlin";
export const REPORT_PERIODS = ["7d", "30d", "90d", "month", "quarter", "year", "custom"] as const;
export type ReportPeriod = (typeof REPORT_PERIODS)[number];
/** Längster freier Zeitraum (Tage). */
export const MAX_CUSTOM_DAYS = 3 * 366;

export type Bucket = "day" | "week" | "month";

export type ResolvedPeriod = {
  period: ReportPeriod;
  /** Beginn (einschließlich) und Ende (ausschließlich) als Zeitpunkte. */
  from: Date;
  to: Date;
  /** Erster und letzter Kalendertag (einschließlich) – für Zeitbuchungen (`workDate`) und die Anzeige. */
  fromDay: string;
  toDay: string;
  days: number;
  bucket: Bucket;
  label: string;
};

const DAY_FORMAT = "dd.MM.yyyy";

function label(from: DateTime, lastDay: DateTime): string {
  return from.hasSame(lastDay, "day") ? from.toFormat(DAY_FORMAT) : `${from.toFormat(DAY_FORMAT)} – ${lastDay.toFormat(DAY_FORMAT)}`;
}

/** Intervall der Verlaufsdiagramme: bis 92 Tage täglich, bis gut ein Jahr wöchentlich, darüber monatlich. */
export function bucketFor(days: number): Bucket {
  if (days <= 92) return "day";
  if (days <= 400) return "week";
  return "month";
}

/**
 * Zeitraum aus der Auswahl: 7/30/90 Tage (einschließlich heute), laufender Monat, laufendes Quartal, laufendes Jahr
 * (jeweils bis heute) oder frei (`from`/`to` als Kalendertage JJJJ-MM-TT, beide einschließlich).
 */
export function resolvePeriod(input: { period: ReportPeriod; from?: string | null; to?: string | null }, now: Date = new Date()): ResolvedPeriod {
  const today = DateTime.fromJSDate(now, { zone: REPORT_ZONE }).startOf("day");
  let start: DateTime;
  let endExclusive = today.plus({ days: 1 });
  switch (input.period) {
    case "7d":
    case "30d":
    case "90d":
      start = today.minus({ days: Number(input.period.slice(0, -1)) - 1 });
      break;
    case "month":
      start = today.startOf("month");
      break;
    case "quarter":
      start = today.startOf("quarter");
      break;
    case "year":
      start = today.startOf("year");
      break;
    case "custom": {
      const parse = (value: string | null | undefined, what: string) => {
        const d = value ? DateTime.fromISO(value, { zone: REPORT_ZONE }) : null;
        if (!d || !d.isValid || !/^\d{4}-\d{2}-\d{2}$/.test(value!)) throw new ValidationError(`Bitte ein gültiges ${what} angeben (JJJJ-MM-TT).`);
        return d.startOf("day");
      };
      start = parse(input.from, "Startdatum");
      const last = parse(input.to, "Enddatum");
      if (last < start) throw new ValidationError("Das Enddatum liegt vor dem Startdatum.");
      endExclusive = last.plus({ days: 1 });
      if (endExclusive.diff(start, "days").days > MAX_CUSTOM_DAYS) throw new ValidationError(`Der Zeitraum darf höchstens ${MAX_CUSTOM_DAYS} Tage umfassen.`);
      break;
    }
  }
  const lastDay = endExclusive.minus({ days: 1 });
  const days = Math.round(endExclusive.diff(start, "days").days);
  return {
    period: input.period,
    from: start.toJSDate(),
    to: endExclusive.toJSDate(),
    fromDay: start.toISODate()!,
    toDay: lastDay.toISODate()!,
    days,
    bucket: bucketFor(days),
    label: label(start, lastDay),
  };
}

/** Der gleich lange Zeitraum direkt davor (Vergleichswerte der Kennzahlen). */
export function previousPeriod(p: ResolvedPeriod): { from: Date; to: Date } {
  const from = DateTime.fromJSDate(p.from, { zone: REPORT_ZONE }).minus({ days: p.days });
  return { from: from.toJSDate(), to: p.from };
}

export type BucketRange = { key: string; start: Date; end: Date; label: string };

/**
 * Intervalle des Verlaufs: Tage, Wochen (Montag) bzw. Monate in Berliner Zeit, abgeschnitten auf den Zeitraum.
 * `key` ist der Kalendertag des Beginns, `label` die Beschriftung der Achse.
 */
export function bucketRanges(p: Pick<ResolvedPeriod, "from" | "to" | "bucket">): BucketRange[] {
  const end = DateTime.fromJSDate(p.to, { zone: REPORT_ZONE });
  const first = DateTime.fromJSDate(p.from, { zone: REPORT_ZONE });
  let cursor = p.bucket === "day" ? first.startOf("day") : p.bucket === "week" ? first.startOf("week") : first.startOf("month");
  const result: BucketRange[] = [];
  for (let guard = 0; guard < 2000 && cursor < end; guard++) {
    const next = cursor.plus({ [p.bucket === "day" ? "days" : p.bucket === "week" ? "weeks" : "months"]: 1 });
    const start = cursor < first ? first : cursor;
    const stop = next > end ? end : next;
    result.push({
      key: start.toISODate()!,
      start: start.toJSDate(),
      end: stop.toJSDate(),
      label: p.bucket === "month" ? cursor.setLocale("de").toFormat("LLL yy") : p.bucket === "week" ? `KW ${cursor.weekNumber}` : start.toFormat("dd.MM."),
    });
    cursor = next;
  }
  return result;
}

/** Anteil in Prozent (eine Nachkommastelle) – `null`, wenn es nichts zu teilen gibt. */
export function share(part: number, total: number): number | null {
  if (!total) return null;
  return Math.round((part / total) * 1000) / 10;
}

/** Median bzw. Perzentil einer Liste (lineare Interpolation wie `percentile_cont` in PostgreSQL). */
export function percentile(values: readonly number[], p: number): number | null {
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const pos = (sorted.length - 1) * p;
  const lower = Math.floor(pos);
  const upper = Math.ceil(pos);
  return sorted[lower]! + (sorted[upper]! - sorted[lower]!) * (pos - lower);
}
