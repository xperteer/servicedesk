import { DateTime } from "luxon";

/**
 * Kosten der KI-Aufrufe. Preise pflegen Administratoren je Modell (keine eingebaute Preisliste – Preise ändern sich
 * und hängen vom Vertrag ab). Einheiten, damit ganzzahlig gerechnet wird:
 *  - Preis je 1 Mio. Token in Zehntausendstel der Währung („3,00“ → 30000, „0,02“ → 200);
 *  - Kosten eines Aufrufs in Millionstel der Währung (Mikro-Einheiten);
 *  - Monatsbudget in Cent.
 * Fehlt der Preis eines Modells, sind die Kosten unbekannt (`null`) – sie werden nie als 0 gezählt.
 */

export type ModelPrice = { inputPer1M: number; outputPer1M: number };

export const PRICE_SCALE = 10_000;
export const MICROS_PER_UNIT = 1_000_000;
export const MICROS_PER_CENT = 10_000;
export const AI_CURRENCIES = ["EUR", "USD"] as const;
export type AiCurrency = (typeof AI_CURRENCIES)[number];

/** Kosten eines Aufrufs in Millionstel der Währung; `null`, wenn kein Preis hinterlegt ist. */
export function callCostMicros(inputTokens: number, outputTokens: number, price: ModelPrice | null | undefined): number | null {
  if (!price) return null;
  const tokensIn = Math.max(0, Math.floor(inputTokens));
  const tokensOut = Math.max(0, Math.floor(outputTokens));
  // Token × (Zehntausendstel je 1 Mio. Token) / 10 000 = Millionstel der Währung.
  return Math.round((tokensIn * price.inputPer1M + tokensOut * price.outputPer1M) / 10_000);
}

/** „3,00“, „0,02“, „1.5“ → Zehntausendstel (30000, 200, 15000); `null` bei ungültiger Eingabe. Höchstens 4 Nachkommastellen. */
export function parsePrice(input: string): number | null {
  const text = input.trim().replace(/\s/g, "").replace(",", ".");
  if (!/^\d{1,7}(\.\d{1,4})?$/.test(text)) return null;
  const [whole, fraction = ""] = text.split(".");
  return Number(whole) * PRICE_SCALE + Number(fraction.padEnd(4, "0"));
}

/** Zehntausendstel → „3,00“ bzw. „0,0125“ (mindestens zwei, höchstens vier Nachkommastellen). */
export function formatPrice(value: number): string {
  const whole = Math.floor(value / PRICE_SCALE);
  let fraction = String(value % PRICE_SCALE).padStart(4, "0");
  while (fraction.length > 2 && fraction.endsWith("0")) fraction = fraction.slice(0, -1);
  return `${whole},${fraction}`;
}

/** Mikro-Einheiten → Betrag mit Währung; kleine Beträge mit bis zu vier Nachkommastellen („0,0042 €“). */
export function formatCostMicros(micros: number | null | undefined, currency: string): string {
  if (micros === null || micros === undefined) return "unbekannt";
  const units = micros / MICROS_PER_UNIT;
  const digits = units !== 0 && Math.abs(units) < 1 ? 4 : 2;
  return new Intl.NumberFormat("de-DE", { style: "currency", currency, minimumFractionDigits: 2, maximumFractionDigits: digits }).format(units);
}

export const AI_TIME_ZONE = "Europe/Berlin";

/** Kalendermonat „JJJJ-MM“ (deutsche Zeit) eines Zeitpunkts. */
export function monthKey(at: Date = new Date()): string {
  return DateTime.fromJSDate(at, { zone: AI_TIME_ZONE }).toFormat("yyyy-LL");
}

/** Beginn und Ende (exklusiv) eines Kalendermonats in deutscher Zeit; `null` bei ungültigem Schlüssel. */
export function monthRange(key: string): { from: Date; to: Date } | null {
  const m = /^(\d{4})-(\d{2})$/.exec(key);
  if (!m) return null;
  const start = DateTime.fromObject({ year: Number(m[1]), month: Number(m[2]), day: 1 }, { zone: AI_TIME_ZONE });
  if (!start.isValid) return null;
  return { from: start.toJSDate(), to: start.plus({ months: 1 }).toJSDate() };
}

/** Die letzten `count` Monate einschließlich des laufenden, neueste zuerst. */
export function recentMonths(count: number, at: Date = new Date()): string[] {
  const start = DateTime.fromJSDate(at, { zone: AI_TIME_ZONE }).startOf("month");
  return Array.from({ length: count }, (_, i) => start.minus({ months: i }).toFormat("yyyy-LL"));
}

export type BudgetState = { limitCents: number | null; spentMicros: number; reached: boolean };

/** Budget erreicht, sobald die bekannten Kosten des Monats die Grenze erreichen (unbekannte Kosten zählen nicht mit). */
export function budgetState(limitCents: number | null, spentMicros: number): BudgetState {
  return { limitCents, spentMicros, reached: limitCents !== null && spentMicros >= limitCents * MICROS_PER_CENT };
}
