/**
 * Anzeigeformate (Deutsch). Zeitpunkte erscheinen in der Zeitzone des Browsers – derselben, in der auch
 * die Datums- und Zeitfelder der Oberfläche arbeiten. Reine Kalendertage (Buchungsdatum, Vertragslaufzeit)
 * werden ohne Zeitzonenumrechnung dargestellt.
 */

const dateFmt = new Intl.DateTimeFormat("de-DE", { day: "2-digit", month: "2-digit", year: "numeric" });
const utcDateFmt = new Intl.DateTimeFormat("de-DE", { day: "2-digit", month: "2-digit", year: "numeric", timeZone: "UTC" });
const dateTimeFmt = new Intl.DateTimeFormat("de-DE", { day: "2-digit", month: "2-digit", year: "numeric", hour: "2-digit", minute: "2-digit" });
const timeFmt = new Intl.DateTimeFormat("de-DE", { hour: "2-digit", minute: "2-digit" });
const eurFmt = new Intl.NumberFormat("de-DE", { style: "currency", currency: "EUR" });

type DateInput = string | Date | null | undefined;
const toDate = (v: DateInput) => (v ? new Date(v) : null);

export function formatDate(value: DateInput): string {
  // Reiner Kalendertag („2026-10-12“ bzw. Mitternacht UTC): unabhängig von der Zeitzone des Browsers anzeigen.
  if (typeof value === "string" && /^\d{4}-\d{2}-\d{2}(T00:00:00(\.000)?Z)?$/.test(value)) return utcDateFmt.format(new Date(value));
  const d = toDate(value);
  return d ? dateFmt.format(d) : "–";
}

export function formatDateTime(value: DateInput): string {
  const d = toDate(value);
  return d ? dateTimeFmt.format(d).replace(",", "") : "–";
}

/** Kalendertag (YYYY-MM-DD) in Ortszeit des Browsers. */
export function localDayKey(value: Date = new Date()): string {
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${value.getFullYear()}-${pad(value.getMonth() + 1)}-${pad(value.getDate())}`;
}

/** „vor 5 Min.“, „heute 14:30“, „gestern 09:12“, sonst Datum. */
export function formatRelative(value: DateInput, now: Date = new Date()): string {
  const d = toDate(value);
  if (!d) return "–";
  const diffMin = Math.round((now.getTime() - d.getTime()) / 60_000);
  if (diffMin >= 0 && diffMin < 1) return "gerade eben";
  if (diffMin >= 0 && diffMin < 60) return `vor ${diffMin} Min.`;
  const today = localDayKey(now);
  const day = localDayKey(d);
  if (day === today) return `heute ${timeFmt.format(d)}`;
  if (day === localDayKey(new Date(now.getTime() - 86_400_000))) return `gestern ${timeFmt.format(d)}`;
  if (day === localDayKey(new Date(now.getTime() + 86_400_000))) return `morgen ${timeFmt.format(d)}`;
  return dateFmt.format(d);
}

/**
 * Abstand zu einer Frist: „in 2 Std. 10 Min.“ bzw. „seit 3 Std. überfällig“.
 * Kompakt (für Tabellen): „in 2 Std.“ bzw. „3 Tage überfällig“.
 */
export function formatDue(value: DateInput, now: Date = new Date(), compact = false): string {
  const d = toDate(value);
  if (!d) return "–";
  const minutes = Math.round((d.getTime() - now.getTime()) / 60_000);
  const overdue = minutes < 0;
  const abs = Math.abs(minutes);
  let text: string;
  if (abs < 60) text = `${abs} Min.`;
  else if (abs < 48 * 60) text = `${Math.floor(abs / 60)} Std.${!compact && abs % 60 ? ` ${abs % 60} Min.` : ""}`;
  else {
    const days = Math.round(abs / 1440);
    // „in 3 Tagen“ / „seit 3 Tagen“ (Dativ), kompakt überfällig: „3 Tage überfällig“ (Nominativ)
    text = `${days} ${overdue && compact ? "Tage" : "Tagen"}`;
  }
  if (!overdue) return `in ${text}`;
  return compact ? `${text} überfällig` : `seit ${text} überfällig`;
}

/** 95 → „1:35 h“ */
export function formatMinutes(minutes: number | null | undefined): string {
  if (minutes == null) return "–";
  const sign = minutes < 0 ? "−" : "";
  const abs = Math.abs(minutes);
  return `${sign}${Math.floor(abs / 60)}:${String(abs % 60).padStart(2, "0")} h`;
}

/** Sekunden → „01:23:45“ */
export function formatClock(totalSeconds: number): string {
  const s = Math.max(0, Math.floor(totalSeconds));
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${pad(Math.floor(s / 3600))}:${pad(Math.floor((s % 3600) / 60))}:${pad(s % 60)}`;
}

export function formatMoney(cents: number | null | undefined): string {
  return cents == null ? "–" : eurFmt.format(cents / 100);
}

export function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(0)} KB`;
  return `${(bytes / 1024 / 1024).toFixed(1).replace(".", ",")} MB`;
}

/** „12,50“ oder „12.50“ → 1250 (Cent); null bei ungültiger Eingabe. */
export function parseMoneyToCents(input: string): number | null {
  const normalized = input.trim().replace(/\s|€/g, "").replace(/\.(?=\d{3}(\D|$))/g, "").replace(",", ".");
  if (!normalized) return null;
  const value = Number(normalized);
  return Number.isFinite(value) && value >= 0 ? Math.round(value * 100) : null;
}

/** „1:30“, „1,5“, „90m“, „90“ (Minuten) → Minuten; null bei ungültiger Eingabe. */
export function parseDuration(input: string): number | null {
  const text = input.trim().toLowerCase();
  if (!text) return null;
  let m = /^(\d{1,2}):([0-5]?\d)$/.exec(text);
  if (m) return Number(m[1]) * 60 + Number(m[2]);
  m = /^(\d+(?:[.,]\d+)?)\s*(h|std\.?|stunden?)$/.exec(text);
  if (m) return Math.round(Number(m[1]!.replace(",", ".")) * 60);
  m = /^(\d+)\s*(m|min\.?|minuten?)?$/.exec(text);
  if (m) return Number(m[1]);
  m = /^(\d+)[.,](\d+)$/.exec(text);
  if (m) return Math.round(Number(`${m[1]}.${m[2]}`) * 60);
  return null;
}

/** ISO-Zeitstempel → Wert für <input type="datetime-local"> in Ortszeit des Browsers. */
export function toLocalInputValue(value: DateInput): string {
  const d = toDate(value);
  if (!d) return "";
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

export function fromLocalInputValue(value: string): string | null {
  if (!value) return null;
  const d = new Date(value);
  return Number.isNaN(d.getTime()) ? null : d.toISOString();
}

export function initials(name: string): string {
  const parts = name.trim().split(/\s+/).filter(Boolean);
  return ((parts[0]?.[0] ?? "") + (parts.length > 1 ? (parts.at(-1)?.[0] ?? "") : "")).toUpperCase() || "?";
}

/** Dauer in Minuten kompakt: „45 Min.“, „2 Std. 15 Min.“, ab 10 Stunden „12,5 Std.“ (Auswertung). */
export function formatDuration(minutes: number | null | undefined): string {
  if (minutes == null) return "–";
  const m = Math.round(minutes);
  if (m < 60) return `${m} Min.`;
  if (m < 600) return m % 60 ? `${Math.floor(m / 60)} Std. ${m % 60} Min.` : `${m / 60} Std.`;
  return `${(Math.round((m / 60) * 10) / 10).toLocaleString("de-DE")} Std.`;
}

/** Stunden mit einer Nachkommastelle aus Minuten: 135 → „2,3 h“. */
export function formatHours(minutes: number | null | undefined): string {
  if (minutes == null) return "–";
  return `${(Math.round((minutes / 60) * 10) / 10).toLocaleString("de-DE")} h`;
}

/** Prozent mit höchstens einer Nachkommastelle: 66.7 → „66,7 %“. */
export function formatPercent(value: number | null | undefined): string {
  return value == null ? "–" : `${value.toLocaleString("de-DE", { maximumFractionDigits: 1 })} %`;
}
