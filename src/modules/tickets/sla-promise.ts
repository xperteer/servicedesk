import type { TicketPriority } from "@/generated/prisma/enums";
import type { Lang } from "@/lib/language";
import type { BusinessHours } from "./sla";

/**
 * Antwortzeit-Versprechen (docs/AUSWERTUNG.md, Abschnitt „Antwortzeit-Versprechen“): die Reaktionsfrist der
 * SLA-Richtlinie eines Tickets in Kundensprache – für den Platzhalter `{{sla.firstResponse}}` der Eingangsbestätigung
 * und die Anzeige im Kundenportal. Deutsch oder Englisch (Sprache des Ansprechpartners). Reine Funktionen.
 */

const DAY_NAMES: Record<Lang, string[]> = { DE: ["Mo", "Di", "Mi", "Do", "Fr", "Sa", "So"], EN: ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"] };
const DAILY: Record<Lang, string> = { DE: "täglich", EN: "daily" };

function clock(minutes: number): string {
  if (minutes >= 1440) return "24:00";
  return `${Math.floor(minutes / 60)}:${String(minutes % 60).padStart(2, "0")}`;
}

/** Arbeitstage kompakt: „Mo–Fr“, „Mo–Sa“, „Mo, Mi, Fr“, „täglich“ (englisch „Mon–Fri“, „daily“). */
export function formatWorkdays(workdays: readonly number[], lang: Lang = "DE"): string {
  const days = [...new Set(workdays)].filter((d) => d >= 1 && d <= 7).sort((a, b) => a - b);
  if (days.length === 7) return DAILY[lang];
  if (days.length === 0) return "";
  const names = DAY_NAMES[lang];
  const contiguous = days.every((d, i) => i === 0 || d === days[i - 1]! + 1);
  if (contiguous && days.length >= 3) return `${names[days[0]! - 1]}–${names[days.at(-1)! - 1]}`;
  return days.map((d) => names[d - 1]).join(", ");
}

/** Geschäftszeiten in Kundensprache: „Mo–Fr 8:00–17:00 Uhr“ bzw. „rund um die Uhr“ (englisch „Mon–Fri 8:00–17:00“, „around the clock“). */
export function formatBusinessHours(bh: Pick<BusinessHours, "workdays" | "dayStartMinutes" | "dayEndMinutes">, lang: Lang = "DE"): string {
  const allDay = bh.dayStartMinutes === 0 && bh.dayEndMinutes >= 1440;
  const days = formatWorkdays(bh.workdays, lang);
  if (lang === "EN") {
    if (allDay) return days === DAILY.EN ? "around the clock" : `${days} all day`;
    return `${days} ${clock(bh.dayStartMinutes)}–${clock(bh.dayEndMinutes)}`;
  }
  if (allDay) return days === DAILY.DE ? "rund um die Uhr" : `${days} ganztägig`;
  return `${days} ${clock(bh.dayStartMinutes)}–${clock(bh.dayEndMinutes)} Uhr`;
}

const plural = (n: number, one: string, many: string, lang: Lang) => `${lang === "DE" ? String(n).replace(".", ",") : String(n)} ${n === 1 ? one : many}`;

/**
 * Dauer in Geschäftsminuten in Kundensprache: volle Geschäftstage als „Arbeitstag(e)“ (bei durchgehender Geschäftszeit
 * „Tag(e)“), sonst Stunden (auf halbe gerundet) bzw. Minuten unter einer Stunde. Englisch „business day(s)“, „hour(s)“.
 */
export function formatBusinessDuration(minutes: number, bh: Pick<BusinessHours, "dayStartMinutes" | "dayEndMinutes">, lang: Lang = "DE"): string {
  const dayLength = Math.max(1, Math.min(1440, bh.dayEndMinutes) - bh.dayStartMinutes);
  const en = lang === "EN";
  if (minutes >= dayLength && minutes % dayLength === 0) {
    const days = minutes / dayLength;
    if (dayLength >= 1440) return en ? plural(days, "day", "days", lang) : plural(days, "Tag", "Tagen", lang);
    return en ? plural(days, "business day", "business days", lang) : plural(days, "Arbeitstag", "Arbeitstagen", lang);
  }
  if (minutes < 60) return en ? plural(Math.max(1, Math.round(minutes)), "minute", "minutes", lang) : plural(Math.max(1, Math.round(minutes)), "Minute", "Minuten", lang);
  const hours = Math.round((minutes / 60) * 2) / 2;
  return en ? plural(hours, "hour", "hours", lang) : plural(hours, "Stunde", "Stunden", lang);
}

export type SlaPromise = { firstResponse: string; businessHours: string; firstResponseMinutes: number };

/** Versprechen zur ersten Antwort für eine Priorität – `null` ohne Richtlinie bzw. ohne Frist für diese Priorität. */
export function slaPromise(policy: (BusinessHours & { targets: { priority: TicketPriority; firstResponseMinutes: number }[] }) | null | undefined, priority: TicketPriority, lang: Lang = "DE"): SlaPromise | null {
  const target = policy?.targets.find((t) => t.priority === priority);
  if (!policy || !target || target.firstResponseMinutes <= 0) return null;
  return { firstResponse: formatBusinessDuration(target.firstResponseMinutes, policy, lang), businessHours: formatBusinessHours(policy, lang), firstResponseMinutes: target.firstResponseMinutes };
}

/**
 * Bedingter Abschnitt `{{#sla}} … {{/sla}}` in Textvorlagen: mit Versprechen bleibt der Inhalt (ohne Marken), ohne
 * entfällt er ganz – so steht kein halber Satz in der E-Mail, wenn ein Ticket keine SLA hat.
 */
export function applySlaSection(html: string, hasPromise: boolean): string {
  // Ein ganzer Absatz als Abschnitt entfällt samt Absatz (kein leerer Absatz in der E-Mail).
  const paragraphs = html.replace(/<p>\s*\{\{\s*#sla\s*\}\}([\s\S]*?)\{\{\s*\/sla\s*\}\}\s*<\/p>/g, (_m, inner: string) => (hasPromise ? `<p>${inner}</p>` : ""));
  const withBlocks = paragraphs.replace(/\{\{\s*#sla\s*\}\}([\s\S]*?)\{\{\s*\/sla\s*\}\}/g, (_m, inner: string) => (hasPromise ? inner : ""));
  // Einzelne, nicht geschlossene Marken nie wörtlich versenden.
  return withBlocks.replace(/\{\{\s*[#/]sla\s*\}\}/g, "");
}
