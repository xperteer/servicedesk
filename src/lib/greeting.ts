import type { Lang } from "./language";

/**
 * Anrede für Antworten an den Kunden (docs/MAIL.md, „Anrede“): Das Antwortfenster ist damit vorbelegt.
 *  - mit Anrede (Herr/Frau): „Guten Tag Frau Albrecht,“ / „Hello Ms Albright,“
 *  - ohne Anrede, mit Vor- und Nachname: „Guten Tag Anna Albrecht,“
 *  - sonst allgemein: „Guten Tag,“ / „Hello,“ – ein Nachname allein kann aus der E-Mail-Adresse abgeleitet sein („info“).
 */

export type Salutation = "MR" | "MS";
export const SALUTATION_LABEL: Record<Salutation, string> = { MR: "Herr", MS: "Frau" };

export type GreetingPerson = { salutation?: Salutation | null; firstName?: string | null; lastName?: string | null } | null | undefined;

export function greetingText(person: GreetingPerson, language: Lang = "DE"): string {
  const en = language === "EN";
  const hello = en ? "Hello" : "Guten Tag";
  const first = person?.firstName?.trim();
  const last = person?.lastName?.trim();
  if (person?.salutation && last) {
    const title = en ? (person.salutation === "MR" ? "Mr" : "Ms") : SALUTATION_LABEL[person.salutation];
    return `${hello} ${title} ${last},`;
  }
  if (first && last) return `${hello} ${first} ${last},`;
  return `${hello},`;
}

const escape = (text: string) => text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

/** Inhalt des Editors: Anrede, darunter eine leere Zeile für den Text. */
export function greetingHtml(text: string): string {
  return `<p>${escape(text)}</p><p></p>`;
}

/** Besteht der Editorinhalt nur aus der (oder einer) Anrede? Dann gilt er als leer – kein Entwurf, nicht sendbar. */
export function isOnlyGreeting(html: string, greetings: readonly string[]): boolean {
  const text = html
    .replace(/<[^>]*>/g, " ")
    .replace(/&nbsp;/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/\s+/g, " ")
    .trim();
  return text === "" || greetings.some((g) => g.trim() === text);
}

/** Allgemeine Anrede am Anfang eines KI-Entwurfs („Guten Tag,“ / „Hello,“) durch die persönliche ersetzen. */
export function personalizeDraftGreeting(html: string, text: string): string {
  return html.replace(/^\s*<p>\s*(Guten Tag|Hallo|Hello|Hi|Dear [^<,]*)\s*,?\s*<\/p>/i, `<p>${escape(text)}</p>`);
}

/** Lexware „Herr“/„Frau“ (auch englisch) → Anrede; sonst null. */
export function parseSalutation(value: string | null | undefined): Salutation | null {
  const v = value?.trim().toLowerCase().replace(/\.$/, "");
  if (!v) return null;
  if (v === "herr" || v === "mr" || v === "mister") return "MR";
  if (v === "frau" || v === "ms" || v === "mrs" || v === "miss") return "MS";
  return null;
}
