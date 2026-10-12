import type { RoundingMode } from "@/generated/prisma/enums";

export type RoundingRule = { mode: RoundingMode; incrementMinutes: number; minimumMinutes: number };

export const NO_ROUNDING: RoundingRule = { mode: "NONE", incrementMinutes: 1, minimumMinutes: 0 };

/**
 * Abzurechnende Minuten nach Vertragsregel.
 *  - UP: auf das nächste volle Intervall aufrunden (7 min bei 15er-Takt → 15)
 *  - NEAREST: kaufmännisch runden, mindestens jedoch ein Intervall
 *  - anschließend gilt die Mindestdauer je Buchung
 */
export function roundBillableMinutes(durationMinutes: number, rule: RoundingRule): number {
  if (!Number.isFinite(durationMinutes) || durationMinutes <= 0) return 0;
  const inc = Math.max(1, Math.floor(rule.incrementMinutes));
  let minutes = Math.ceil(durationMinutes);
  if (rule.mode === "UP") minutes = Math.ceil(minutes / inc) * inc;
  if (rule.mode === "NEAREST") minutes = Math.max(inc, Math.round(minutes / inc) * inc);
  return Math.max(minutes, rule.minimumMinutes);
}

/** Betrag in Cent für abrechenbare Minuten und Stundensatz (kaufmännisch gerundet). */
export function amountCents(billableMinutes: number, hourlyRateCents: number): number {
  return Math.round((billableMinutes * hourlyRateCents) / 60);
}
