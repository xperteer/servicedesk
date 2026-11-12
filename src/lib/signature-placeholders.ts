/**
 * Platzhalter der E-Mail-Signatur (Verwaltung → E-Mail → Signatur). Reine Textersetzung ohne Abhängigkeiten – der
 * Server setzt sie beim Senden ein, die Verwaltung zeigt damit die Vorschau. Das Ergebnis wird danach bereinigt
 * (`renderSignature`), ein Wert kann also kein Markup einschleusen.
 */

export type SignatureAgent = { name: string; email: string; jobTitle?: string | null; phone?: string | null; mobile?: string | null };

export const SIGNATURE_PLACEHOLDERS = ["{{agent.name}}", "{{agent.title}}", "{{agent.contact}}", "{{agent.phone}}", "{{agent.mobile}}", "{{agent.email}}", "{{logo}}"] as const;

export const SIGNATURE_PLACEHOLDER_LABEL: Record<(typeof SIGNATURE_PLACEHOLDERS)[number], string> = {
  "{{agent.name}}": "Name",
  "{{agent.title}}": "Position",
  "{{agent.contact}}": "Kontaktzeile",
  "{{agent.phone}}": "Telefon",
  "{{agent.mobile}}": "Mobil",
  "{{agent.email}}": "E-Mail-Adresse",
  "{{logo}}": "Logo",
};

/** Stelle des Logos in der bereinigten Signatur; beim Senden wird daraus das eingebettete Bild (signature-style.ts). */
export const SIGNATURE_LOGO_MARKER = '<span data-type="sd-logo"></span>';

const escapeHtml = (text: string) => text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

/** Telefonnummer als wählbarer Link; ohne brauchbare Ziffern bleibt der reine Text. */
function phoneLink(value: string): string {
  const digits = value.replace(/[^\d+]/g, "").replace(/(?!^)\+/g, "");
  return digits.replace(/\D/g, "").length >= 5 ? `<a href="tel:${digits}">${escapeHtml(value)}</a>` : escapeHtml(value);
}

/** Leerer Wert: Die Stelle fällt samt angrenzendem Trennzeichen („|“, „·“) bzw. Zeilenumbruch weg. */
const EMPTY = "";
const GAP = "(?:\\s|&nbsp;)*";

/**
 * Setzt die Platzhalter ein. `logo` bestimmt, was an der Stelle von `{{logo}}` steht (Vorgabe: die Markierung für den
 * Versand). Angaben, die einem Mitarbeiter fehlen, hinterlassen keine Lücke: „{{agent.title}} | Firma“ wird zu „Firma“.
 */
export function fillSignaturePlaceholders(signatureHtml: string, agent: SignatureAgent, logo: string = SIGNATURE_LOGO_MARKER): string {
  const clean = (value: string | null | undefined) => (value ?? "").replace(/\s+/g, " ").trim();
  const phone = clean(agent.phone);
  const mobile = clean(agent.mobile);
  const email = clean(agent.email);
  const contact = [phone ? `T ${phoneLink(phone)}` : "", mobile ? `M ${phoneLink(mobile)}` : "", email ? `<a href="mailto:${escapeHtml(email)}">${escapeHtml(email)}</a>` : ""].filter(Boolean).join(" | ");
  const values: Record<string, string> = {
    "agent.name": escapeHtml(clean(agent.name)),
    "agent.email": escapeHtml(email),
    "agent.title": escapeHtml(clean(agent.jobTitle)),
    "agent.phone": phone ? phoneLink(phone) : "",
    "agent.mobile": mobile ? phoneLink(mobile) : "",
    "agent.contact": contact,
    logo,
  };
  return signatureHtml
    .replace(/\{\{\s*(agent\.(?:name|email|title|phone|mobile|contact)|logo)\s*\}\}/g, (_match, key: string) => values[key] || EMPTY)
    .replace(new RegExp(`${EMPTY}${GAP}[|·•]${GAP}`, "g"), "")
    .replace(new RegExp(`${GAP}[|·•]${GAP}${EMPTY}`, "g"), "")
    .replace(new RegExp(`${EMPTY}${GAP}<br\\s*/?>`, "g"), "")
    .replace(new RegExp(`<br\\s*/?>${GAP}${EMPTY}`, "g"), "")
    .replace(new RegExp(EMPTY, "g"), "")
    .replace(/<p>(?:\s|&nbsp;)*<\/p>/g, "");
}
