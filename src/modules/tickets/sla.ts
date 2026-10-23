import { DateTime } from "luxon";
import type { TicketPriority } from "@/generated/prisma/enums";
import type { HolidayCalendar } from "./holidays";

/** Geschäftszeiten, in denen die SLA-Uhr läuft. */
export type BusinessHours = {
  timezone: string;
  /** ISO-Wochentage: 1 = Montag … 7 = Sonntag */
  workdays: number[];
  dayStartMinutes: number;
  dayEndMinutes: number;
  /**
   * Feiertage (Verwaltung → SLA → Feiertage): An diesen Kalendertagen – in der Zeitzone der Richtlinie – ruht die Uhr
   * ganztägig. Ohne Angabe gibt es keine Feiertage.
   */
  holidays?: HolidayCalendar | null;
};

/** Läuft die Uhr an diesem Kalendertag (Arbeitstag der Richtlinie und kein Feiertag)? */
export function isBusinessDay(day: DateTime, bh: BusinessHours): boolean {
  return bh.workdays.includes(day.weekday) && !(bh.holidays?.isHoliday(day.toISODate() ?? "") ?? false);
}

export type SlaPolicyLike = BusinessHours & {
  id: string;
  targets: { priority: TicketPriority; firstResponseMinutes: number; resolutionMinutes: number }[];
};

function at(day: DateTime, minutes: number): DateTime {
  // 1440 = 24:00 Uhr: Geschäftszeit bis Tagesende (z. B. 24/7-Richtlinien) – ausdrücklich der Beginn des Folgetags.
  if (minutes >= 1440) return day.plus({ days: 1 }).startOf("day");
  return day.set({ hour: Math.floor(minutes / 60), minute: minutes % 60, second: 0, millisecond: 0 });
}

function nextDayStart(t: DateTime, bh: BusinessHours): DateTime {
  return at(t.plus({ days: 1 }).startOf("day"), bh.dayStartMinutes);
}

function assertValid(bh: BusinessHours): void {
  if (bh.workdays.length === 0 || bh.dayEndMinutes <= bh.dayStartMinutes) {
    throw new Error("Ungültige Geschäftszeiten: mindestens ein Arbeitstag und Ende nach Beginn erforderlich.");
  }
}

/** Addiert Geschäftsminuten auf einen Zeitpunkt (zeitzonen- und sommerzeitfest). */
export function addBusinessMinutes(start: Date, minutes: number, bh: BusinessHours): Date {
  assertValid(bh);
  if (minutes <= 0) return start;
  let t: DateTime = DateTime.fromJSDate(start, { zone: bh.timezone });
  let remaining = minutes;
  for (let guard = 0; guard < 4000; guard++) {
    const dayStart = at(t, bh.dayStartMinutes);
    const dayEnd = at(t, bh.dayEndMinutes);
    if (!isBusinessDay(t, bh) || t >= dayEnd) {
      t = nextDayStart(t, bh);
      continue;
    }
    if (t < dayStart) t = dayStart;
    const available = dayEnd.diff(t, "minutes").minutes;
    if (remaining <= available) return t.plus({ minutes: remaining }).toJSDate();
    remaining -= available;
    t = nextDayStart(t, bh);
  }
  throw new Error("SLA-Berechnung überschreitet den zulässigen Zeitraum.");
}

/** Geschäftsminuten zwischen zwei Zeitpunkten (0, wenn `to` vor `from` liegt). */
export function businessMinutesBetween(from: Date, to: Date, bh: BusinessHours): number {
  assertValid(bh);
  if (to <= from) return 0;
  const end: DateTime = DateTime.fromJSDate(to, { zone: bh.timezone });
  let t: DateTime = DateTime.fromJSDate(from, { zone: bh.timezone });
  let total = 0;
  for (let guard = 0; guard < 4000 && t < end; guard++) {
    const dayStart = at(t, bh.dayStartMinutes);
    const dayEnd = at(t, bh.dayEndMinutes);
    if (isBusinessDay(t, bh) && t < dayEnd) {
      const lo = t < dayStart ? dayStart : t;
      const hi = end < dayEnd ? end : dayEnd;
      if (hi > lo) total += hi.diff(lo, "minutes").minutes;
    }
    t = nextDayStart(t, bh);
  }
  return Math.round(total);
}

export type SlaDueDates = { firstResponseDueAt: Date | null; resolutionDueAt: Date | null };

/** Berechnet die SLA-Fristen eines Tickets ab Erstellzeitpunkt. */
export function computeSlaDueDates(policy: SlaPolicyLike | null | undefined, priority: TicketPriority, createdAt: Date): SlaDueDates {
  const target = policy?.targets.find((t) => t.priority === priority);
  if (!policy || !target) return { firstResponseDueAt: null, resolutionDueAt: null };
  return {
    firstResponseDueAt: addBusinessMinutes(createdAt, target.firstResponseMinutes, policy),
    resolutionDueAt: addBusinessMinutes(createdAt, target.resolutionMinutes, policy),
  };
}

export type SlaState = "none" | "ok" | "atRisk" | "breached" | "paused" | "met";

/** Schwellen, ab denen eine Frist als gefährdet gilt (Echtzeit bis zur Frist). */
export const SLA_AT_RISK_MINUTES = { firstResponse: 60, resolution: 240 } as const;

/** Leitet den SLA-Zustand eines Tickets für Anzeige und Filter ab. */
export function slaState(
  t: {
    status: string;
    firstResponseDueAt: Date | string | null;
    firstRespondedAt: Date | string | null;
    resolutionDueAt: Date | string | null;
    slaPausedAt: Date | string | null;
    solvedAt: Date | string | null;
  },
  now: Date = new Date(),
): { state: SlaState; nextDueAt: Date | null; kind: "firstResponse" | "resolution" | null } {
  const d = (v: Date | string | null) => (v ? new Date(v) : null);
  const frDue = d(t.firstResponseDueAt);
  const resDue = d(t.resolutionDueAt);
  if (!frDue && !resDue) return { state: "none", nextDueAt: null, kind: null };
  const done = t.status === "SOLVED" || t.status === "CLOSED";
  if (done) {
    const solvedAt = d(t.solvedAt);
    const breached = Boolean(resDue && solvedAt && solvedAt > resDue);
    return { state: breached ? "breached" : "met", nextDueAt: resDue, kind: "resolution" };
  }
  const minutesLeft = (due: Date) => (due.getTime() - now.getTime()) / 60_000;
  const frOpen = frDue && !t.firstRespondedAt ? frDue : null;
  if (frOpen && frOpen <= now) return { state: "breached", nextDueAt: frOpen, kind: "firstResponse" };
  const frRisk = frOpen !== null && minutesLeft(frOpen) <= SLA_AT_RISK_MINUTES.firstResponse;
  if (t.slaPausedAt) {
    // Nur die Lösungsfrist ruht; eine noch ausstehende erste Reaktion läuft weiter.
    if (frRisk) return { state: "atRisk", nextDueAt: frOpen, kind: "firstResponse" };
    return { state: "paused", nextDueAt: resDue ?? frOpen, kind: resDue ? "resolution" : "firstResponse" };
  }
  if (resDue && resDue <= now) return { state: "breached", nextDueAt: resDue, kind: "resolution" };
  // Gefährdet ist ein Ticket, sobald eine der beiden Fristen ihre Schwelle erreicht –
  // dieselbe Regel verwenden der Listenfilter und die SLA-Überwachung.
  if (frRisk) return { state: "atRisk", nextDueAt: frOpen, kind: "firstResponse" };
  if (resDue && minutesLeft(resDue) <= SLA_AT_RISK_MINUTES.resolution) return { state: "atRisk", nextDueAt: resDue, kind: "resolution" };
  if (frOpen && (!resDue || frOpen <= resDue)) return { state: "ok", nextDueAt: frOpen, kind: "firstResponse" };
  if (resDue) return { state: "ok", nextDueAt: resDue, kind: "resolution" };
  return { state: "none", nextDueAt: null, kind: null };
}
