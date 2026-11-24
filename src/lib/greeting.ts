import type { Lang } from "./language";

/**
 * Anrede für Antworten an den Kunden (docs/MAIL.md, „Anrede“): Das Antwortfenster ist damit vorbelegt. Vorrang hat die
 * aus früheren Antworten gelernte Anrede (`learnGreeting`), sonst:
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

/**
 * Name für die Anrede in automatischen E-Mails (Platzhalter „Ansprechpartner“): „Frau Schaaf“, wenn die Anrede
 * bekannt ist, sonst „Katharina Schaaf“. Die Vorlage „Guten Tag {{contact.name}},“ ergibt so überall dieselbe Form
 * wie die Antworten der Mitarbeiter.
 */
export function addressName(person: GreetingPerson, language: Lang = "DE"): string {
  const first = person?.firstName?.trim();
  const last = person?.lastName?.trim();
  if (person?.salutation && last) return `${language === "EN" ? (person.salutation === "MR" ? "Mr" : "Ms") : SALUTATION_LABEL[person.salutation]} ${last}`;
  return [first, last].filter(Boolean).join(" ");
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

// ───────────────────────────── Aus früheren Antworten lernen ─────────────────────────────

/** Anrede am Anfang einer Antwort – „Hallo Anna“, „Guten Tag Frau Albrecht“, „Sehr geehrter Herr Kurz“, „Hi Tom“ … */
const OPENING = /^\s*((?:guten\s+(?:tag|morgen|abend)|hallo|hi|hey|moin|servus|liebe[rs]?|sehr\s+geehrte[rs]?|hello|dear|good\s+(?:morning|afternoon))\b[^,\n.!?:;]{1,60})\s*[,!]?/i;
const EN_OPENING = /^(?:hi|hey|hello|dear|good\s)/i;

const escapeRegex = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

export type LearnedGreeting = {
  /** Häufigste persönliche Anrede je Sprache (mit Komma), z. B. „Hallo Anna,“; null = keine gefunden. */
  greeting: Record<Lang, string | null>;
  /** Frau/Herr, wenn frühere Antworten „Frau|Herr <Nachname>“ verwenden – Vorschlag für den Ansprechpartner. */
  salutation: Salutation | null;
  /** Anzahl der Antworten, auf denen der Vorschlag beruht. */
  basedOn: number;
};

/**
 * Lernt die Anrede aus früheren öffentlichen Antworten an diesen Ansprechpartner (jüngste zuerst). Berücksichtigt werden
 * nur Anreden, die seinen Vor- oder Nachnamen nennen – „Guten Tag,“ sagt nichts, und Antworten an Kollegen im CC
 * zählen nicht. Bei Gleichstand gewinnt die jüngste.
 */
export function learnGreeting(texts: readonly string[], person: { firstName?: string | null; lastName?: string | null }): LearnedGreeting {
  const names = [person.firstName, person.lastName].map((n) => n?.trim()).filter((n): n is string => Boolean(n && n.length >= 2));
  const empty: LearnedGreeting = { greeting: { DE: null, EN: null }, salutation: null, basedOn: 0 };
  if (names.length === 0) return empty;
  const nameRe = new RegExp(`(?:^|[\\s,])(?:${names.map(escapeRegex).join("|")})(?=$|[\\s,!])`, "iu");
  const last = person.lastName?.trim();
  const salutationRe = last ? new RegExp(`\\b(frau|herr|mrs?\\.?|ms\\.?)\\s+${escapeRegex(last)}(?=$|[\\s,!])`, "iu") : null;
  const counts: Record<Lang, Map<string, { n: number; first: number }>> = { DE: new Map(), EN: new Map() };
  const salutations = { MR: 0, MS: 0 };
  let basedOn = 0;
  texts.forEach((raw, index) => {
    const line = raw.replace(/^\s+/, "").split(/\r?\n/, 1)[0] ?? "";
    const m = OPENING.exec(line);
    if (!m) return;
    const phrase = m[1]!.replace(/\s+/g, " ").trim();
    if (!nameRe.test(` ${phrase}`)) return;
    basedOn++;
    const lang: Lang = EN_OPENING.test(phrase) ? "EN" : "DE";
    const entry = counts[lang].get(phrase) ?? { n: 0, first: index };
    entry.n++;
    counts[lang].set(phrase, entry);
    const s = salutationRe?.exec(phrase)?.[1]?.toLowerCase().replace(/\.$/, "");
    if (s === "herr" || s === "mr") salutations.MR++;
    else if (s === "frau" || s === "ms" || s === "mrs") salutations.MS++;
  });
  const best = (map: Map<string, { n: number; first: number }>) => {
    const sorted = [...map.entries()].sort((a, b) => b[1].n - a[1].n || a[1].first - b[1].first);
    return sorted[0] ? `${sorted[0][0]},` : null;
  };
  const salutation: Salutation | null = salutations.MR > salutations.MS ? "MR" : salutations.MS > salutations.MR ? "MS" : null;
  return { greeting: { DE: best(counts.DE), EN: best(counts.EN) }, salutation, basedOn };
}
