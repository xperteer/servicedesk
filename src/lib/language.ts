/**
 * Sprache der Kundenkommunikation (Deutsch/Englisch) – reine Funktionen für Server und Oberfläche.
 *
 *  - Welche Sprache ein Ansprechpartner erhält: seine eigene (`Contact.language`), sonst die Standardsprache seines
 *    Kunden (`Organization.defaultLanguage`), sonst Deutsch.
 *  - Texte mit Sprachfassungen (Antwortvorlagen, Eingangsbestätigung, Umfrage, Signatur): Deutsch ist Pflicht, Englisch
 *    optional; fehlt die englische Fassung, gilt die deutsche – und mit ihr die deutsche Sprache der ganzen E-Mail
 *    (Betreff-Präfix, feste Hinweise), damit keine E-Mail halb deutsch, halb englisch ist.
 *  - Erkennen der Sprache einer Kundennachricht (Copilot „automatisch“, Hinweis im Antwort-Editor): einfache
 *    Heuristik über häufige Wörter – ein Vorschlag, nie eine Entscheidung.
 *
 * Die Oberfläche der Mitarbeiter bleibt deutsch.
 */

export const LANGUAGES = ["DE", "EN"] as const;
export type Lang = (typeof LANGUAGES)[number];

export const LANGUAGE_LABEL: Record<Lang, string> = { DE: "Deutsch", EN: "Englisch" };

export function isLang(value: unknown): value is Lang {
  return value === "DE" || value === "EN";
}

/** Sprache für einen Ansprechpartner: eigene → Standard des Kunden → Deutsch. */
export function effectiveLanguage(contactLanguage: Lang | null | undefined, organizationLanguage: Lang | null | undefined): Lang {
  return contactLanguage ?? organizationLanguage ?? "DE";
}

/** Woher die Sprache stammt – für die Anzeige („Englisch (Ansprechpartner)“). */
export function languageSource(contactLanguage: Lang | null | undefined, organizationLanguage: Lang | null | undefined): "contact" | "organization" | "default" {
  if (contactLanguage) return "contact";
  if (organizationLanguage) return "organization";
  return "default";
}

/**
 * Fassung eines Textes für eine Sprache. Englisch nur, wenn eine englische Fassung vorhanden ist; sonst Deutsch
 * (Rückfall) – `language` nennt die Sprache des tatsächlich verwendeten Textes.
 */
export function pickVariant<T extends string | null | undefined>(de: T, en: string | null | undefined, wanted: Lang): { text: T | string; language: Lang } {
  if (wanted === "EN" && en && en.replace(/<[^>]*>/g, "").trim() !== "") return { text: en, language: "EN" };
  return { text: de, language: "DE" };
}

/** Betreff-Präfixe einer Antwort bzw. Weiterleitung je Sprache (Outlook: „AW:“/„WG:“ deutsch, „RE:“/„FW:“ englisch). */
export const REPLY_PREFIX: Record<Lang, string> = { DE: "AW: ", EN: "RE: " };
export const FORWARD_PREFIX: Record<Lang, string> = { DE: "WG: ", EN: "FW: " };

// ───────────────────────────── Erkennen ─────────────────────────────

const GERMAN = new Set(
  "der die das und ist nicht ich wir sie ein eine einen dem den des mit auf für bei bitte danke vielen dank haben hat wird werden kann können sehr geehrte geehrter herr frau guten tag grüße grüßen freundlichen noch auch schon wenn dass oder aber leider funktioniert geht seit heute morgen gestern problem fehler unser unsere ihr ihre uns mir mich".split(" "),
);
const ENGLISH = new Set(
  "the and is not i we they you a an of to in for with on at please thanks thank have has will would can could dear hello hi regards best kind sincerely this that it our your us me my does doesn't working since today yesterday problem error issue there are was were be been".split(" "),
);

/**
 * Sprache eines Textes (Deutsch/Englisch) – `null`, wenn sich nichts sagen lässt (zu kurz, gleich viele Treffer).
 * Zählt häufige Wörter beider Sprachen; Umlaute und „ß“ zählen für Deutsch.
 */
export function detectLanguage(text: string | null | undefined): Lang | null {
  if (!text) return null;
  const words = text.toLowerCase().split(/[^\p{L}']+/u).filter(Boolean).slice(0, 400);
  if (words.length < 3) return null;
  let de = 0;
  let en = 0;
  for (const w of words) {
    if (GERMAN.has(w)) de++;
    if (ENGLISH.has(w)) en++;
  }
  de += Math.min(5, (text.match(/[äöüß]/gi) ?? []).length);
  if (de === en) return null;
  const total = de + en;
  if (total < 2) return null;
  return en > de ? "EN" : "DE";
}
