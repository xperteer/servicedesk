import { z } from "zod";
import { parseSalutation, type Salutation } from "@/lib/greeting";
import { wellFormed } from "@/lib/text";
import { domainOf, isPublicMailDomain, normalizeAddress, splitDisplayName } from "@/modules/mail/addresses";

/**
 * Abbildung eines Lexware-Kontakts auf einen ServiceDesk-Kunden – reine Funktionen ohne Datenbank.
 *
 * Übernommen werden nur Firmen mit Kundenrolle (`company` vorhanden). Kontakte ohne `company` (Privatpersonen)
 * werden übersprungen. Alle Werte stammen aus einer fremden Quelle: Texte werden von Steuerzeichen befreit und
 * gekürzt, E-Mail-Adressen streng geprüft, Domains nur übernommen, wenn sie keine Freemail-Domain sind.
 */

const MAX_DOMAINS = 20;
const DOMAIN_PATTERN = /^[a-z0-9.-]+\.[a-z]{2,}$/;

const text = z.string().max(10_000).nullish().catch(null);
const textList = z.array(z.string().max(1000)).max(100).nullish().catch(null);

const contactPersonSchema = z.looseObject({
  salutation: text,
  firstName: text,
  lastName: text,
  primary: z.boolean().nullish().catch(null),
  emailAddress: text,
  phoneNumber: text,
});

const addressSchema = z.looseObject({
  supplement: text,
  street: text,
  zip: text,
  city: text,
  countryCode: text,
});

/** Lexware-Kontakt, so weit er für den Abgleich gebraucht wird. Unbekannte Felder werden ignoriert. */
export const lexwareContactSchema = z.looseObject({
  id: z.string().regex(/^[0-9a-fA-F-]{36}$/, "keine gültige Kennung"),
  version: z.number().int().nullish().catch(null),
  roles: z
    .looseObject({ customer: z.looseObject({ number: z.union([z.number(), z.string().max(100)]).nullish().catch(null) }).nullish().catch(null) })
    .nullish()
    .catch(null),
  company: z
    .looseObject({
      name: text,
      contactPersons: z.array(contactPersonSchema.nullable().catch(null)).max(500).nullish().catch(null),
    })
    .nullish(),
  person: z.unknown().optional(),
  addresses: z.looseObject({ billing: z.array(addressSchema.nullable().catch(null)).max(50).nullish().catch(null) }).nullish().catch(null),
  emailAddresses: z.looseObject({ business: textList, office: textList, private: textList, other: textList }).nullish().catch(null),
  phoneNumbers: z.looseObject({ business: textList, office: textList, mobile: textList, private: textList, fax: textList, other: textList }).nullish().catch(null),
  archived: z.boolean().nullish().catch(null),
});
export type LexwareContact = z.infer<typeof lexwareContactSchema>;

export type MappedContactPerson = {
  email: string;
  firstName: string | null;
  lastName: string;
  /** false: Lexware nennt keinen Namen; `lastName` ist aus der Adresse abgeleitet und überschreibt nie einen gepflegten Namen. */
  nameFromLexware: boolean;
  /** „Herr“/„Frau“ aus Lexware; null = keine oder unbekannte Anrede (überschreibt keine gepflegte). */
  salutation: Salutation | null;
  phone: string | null;
  primary: boolean;
};

export type MappedCustomer = {
  lexwareId: string;
  version: number | null;
  name: string;
  customerNumber: string | null;
  archived: boolean;
  address: string | null;
  phone: string | null;
  /** Firmendomains (ohne Freemail-Domains), in der Reihenfolge ihres Auftretens. */
  domains: string[];
  /** Freemail-Domains, die bewusst nicht übernommen wurden. */
  publicDomains: string[];
  contacts: MappedContactPerson[];
  /** Ansprechpartner ohne (gültige) E-Mail-Adresse – im ServiceDesk nicht übernommen. */
  contactsWithoutEmail: number;
};

export type MapResult = { kind: "customer"; customer: MappedCustomer } | { kind: "skip"; lexwareId: string | null; name: string | null; reason: string } | { kind: "invalid"; lexwareId: string | null; reason: string };

/** Entfernt Steuer- und Richtungszeichen, fasst Leerraum zusammen, kürzt und macht den Text wohlgeformt. */
export function cleanText(value: string | null | undefined, max: number, keepLineBreaks = false): string | null {
  if (typeof value !== "string") return null;
  let result = value.slice(0, max * 4).replace(/[‎‏‪-‮⁦-⁩]/g, "");
  result = keepLineBreaks
    ? result.replace(/\r\n?/g, "\n").replace(/[\u0000-\u0009\u000b-\u001f\u007f]/g, "").replace(/[ \t]+/g, " ")
    : result.replace(/[\u0000-\u001f\u007f]/g, " ").replace(/\s+/g, " ");
  result = wellFormed(result.trim().slice(0, max)).trim();
  return result || null;
}

/** Anschrift aus der ersten Rechnungsadresse: Zusatz, Straße, PLZ Ort und – außer für Deutschland – das Land. */
export function formatBillingAddress(contact: LexwareContact): string | null {
  const billing = contact.addresses?.billing?.find((a) => a !== null);
  if (!billing) return null;
  const zipCity = [cleanText(billing.zip, 20), cleanText(billing.city, 100)].filter(Boolean).join(" ");
  const country = cleanText(billing.countryCode, 2)?.toUpperCase();
  const lines = [cleanText(billing.supplement, 200), cleanText(billing.street, 200), zipCity || null, country && country !== "DE" ? country : null].filter((l): l is string => Boolean(l));
  return lines.length ? lines.join("\n").slice(0, 500) : null;
}

function firstPhone(contact: LexwareContact): string | null {
  const numbers = contact.phoneNumbers;
  for (const list of [numbers?.business, numbers?.office, numbers?.other]) {
    for (const value of list ?? []) {
      const phone = cleanText(value, 50);
      if (phone) return phone;
    }
  }
  return null;
}

/** Firmen-E-Mail-Adressen (geschäftlich, Büro, sonstige – nie „privat“). */
function companyEmails(contact: LexwareContact): string[] {
  const e = contact.emailAddresses;
  return [...(e?.business ?? []), ...(e?.office ?? []), ...(e?.other ?? [])].map((a) => normalizeAddress(a)).filter((a): a is string => a !== null);
}

/**
 * Domains für die Zuordnung eingehender E-Mails: aus den Firmenadressen und den Adressen der Ansprechpartner,
 * ohne Freemail-Domains (`isPublicMailDomain`, die eine Liste des Systems), höchstens 20.
 */
export function extractDomains(addresses: readonly string[]): { domains: string[]; publicDomains: string[] } {
  const domains: string[] = [];
  const publicDomains: string[] = [];
  for (const address of addresses) {
    const normalized = normalizeAddress(address);
    if (!normalized) continue;
    const domain = domainOf(normalized);
    if (!DOMAIN_PATTERN.test(domain)) continue;
    if (isPublicMailDomain(domain)) {
      if (!publicDomains.includes(domain)) publicDomains.push(domain);
      continue;
    }
    if (!domains.includes(domain) && domains.length < MAX_DOMAINS) domains.push(domain);
  }
  return { domains, publicDomains };
}

function mapContactPersons(contact: LexwareContact): { contacts: MappedContactPerson[]; withoutEmail: number } {
  const contacts: MappedContactPerson[] = [];
  let withoutEmail = 0;
  for (const person of contact.company?.contactPersons ?? []) {
    if (!person) continue;
    const email = normalizeAddress(person.emailAddress);
    if (!email) {
      withoutEmail++;
      continue;
    }
    if (contacts.some((c) => c.email === email)) continue;
    let firstName = cleanText(person.firstName, 100);
    let lastName = cleanText(person.lastName, 100);
    const nameFromLexware = Boolean(firstName || lastName);
    if (!lastName) {
      // Pflichtfeld im ServiceDesk: notfalls der Vorname oder ein Name aus der Adresse.
      if (firstName) [lastName, firstName] = [firstName, null];
      else ({ firstName, lastName } = splitDisplayName(null, email));
    }
    contacts.push({ email, firstName, lastName, nameFromLexware, salutation: parseSalutation(person.salutation), phone: cleanText(person.phoneNumber, 50), primary: person.primary === true });
  }
  return { contacts, withoutEmail };
}

/** Bildet einen Eintrag der Kontaktliste ab – oder begründet, warum er nicht übernommen wird. */
export function mapLexwareContact(raw: unknown): MapResult {
  const rawId = typeof raw === "object" && raw !== null && typeof (raw as { id?: unknown }).id === "string" ? ((raw as { id: string }).id.slice(0, 64) || null) : null;
  const parsed = lexwareContactSchema.safeParse(raw);
  if (!parsed.success) return { kind: "invalid", lexwareId: rawId, reason: "Der Kontakt hat ein unerwartetes Format und wurde übersprungen." };
  const contact = parsed.data;
  const lexwareId = contact.id.toLowerCase();
  if (!contact.company) return { kind: "skip", lexwareId, name: null, reason: "Privatperson (kein Firmenkontakt)" };
  const name = cleanText(contact.company.name, 200);
  if (!name || name.length < 2) return { kind: "skip", lexwareId, name, reason: "Firmenname fehlt oder ist kürzer als 2 Zeichen" };
  const number = contact.roles?.customer?.number;
  const customerNumber = number === null || number === undefined ? null : cleanText(String(number), 50);
  const { contacts, withoutEmail } = mapContactPersons(contact);
  const { domains, publicDomains } = extractDomains([...companyEmails(contact), ...contacts.map((c) => c.email)]);
  return {
    kind: "customer",
    customer: {
      lexwareId,
      version: contact.version ?? null,
      name,
      customerNumber,
      archived: contact.archived === true,
      address: formatBillingAddress(contact),
      phone: firstPhone(contact),
      domains,
      publicDomains,
      contacts,
      contactsWithoutEmail: withoutEmail,
    },
  };
}

/** Vergleichsform von Firmennamen beim ersten Abgleich: ohne Groß-/Kleinschreibung, ohne Rand- und Mehrfach-Leerraum. */
export function nameKey(name: string): string {
  return name.normalize("NFC").trim().replace(/\s+/g, " ").toLocaleLowerCase("de-DE");
}
