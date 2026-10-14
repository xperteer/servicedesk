import { wellFormed } from "@/lib/text";

/** E-Mail-Adressen: Normalisierung, Zerlegung und die Liste öffentlicher Freemail-Domains. */

export type MailAddress = { address: string; name?: string | null };

/** Pragmatische Prüfung (kein vollständiges RFC 5322): ein lokaler Teil ohne Sonder-, Leer- und Steuerzeichen, eine Domain mit Punkt. */
const ADDRESS_PATTERN = /^[^\s\u0000-\u001f\u007f@<>()[\],;:"\\]{1,64}@[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)+$/;

/** Liefert die Adresse in Kleinbuchstaben oder `null`, wenn sie syntaktisch ungültig ist. */
export function normalizeAddress(raw: string | null | undefined): string | null {
  if (typeof raw !== "string") return null;
  const address = raw.trim().replace(/^<|>$/g, "").trim().toLowerCase();
  // Unpaarige Surrogate gelten als ungültig: Adressen landen in JSON-Spalten (Empfängerlisten, Protokoll).
  if (address.length > 254 || !ADDRESS_PATTERN.test(address) || wellFormed(address) !== address) return null;
  return address;
}

function cleanDisplayName(raw: string | null | undefined): string | null {
  if (typeof raw !== "string") return null;
  // Steuer- und Richtungszeichen entfernen (Anzeigenamen stammen vom Absender und sind nicht vertrauenswürdig).
  // Vorab begrenzen: Die folgenden Ersetzungen sollen auch bei einem absurd langen Namen schnell bleiben.
  const name = raw
    .slice(0, 2000)
    .replace(/[\u0000-\u001f\u007f\u200e\u200f\u202a-\u202e\u2066-\u2069]/g, "")
    .replace(/^["']+|["']+$/g, "")
    .replace(/\s+/g, " ")
    .trim();
  // Nach dem Kürzen wohlgeformt machen: Namen landen in JSON-Spalten (Empfängerlisten, Protokoll).
  return name ? wellFormed(name.slice(0, 200)).trim() || null : null;
}

/** Zerlegt „Name <adresse>“ oder eine bloße Adresse. */
export function parseAddress(raw: string): MailAddress | null {
  const match = /^\s*(.*?)\s*<([^<>]+)>\s*$/.exec(raw);
  const address = normalizeAddress(match ? match[2] : raw);
  if (!address) return null;
  const name = match ? cleanDisplayName(match[1]) : null;
  return { address, name: name && name.toLowerCase() !== address ? name : null };
}

/** Empfänger im Format von Microsoft Graph (`{ emailAddress: { address, name } }`). */
export function fromGraphRecipient(recipient: { emailAddress?: { address?: string | null; name?: string | null } | null } | null | undefined): MailAddress | null {
  const address = normalizeAddress(recipient?.emailAddress?.address);
  if (!address) return null;
  const name = cleanDisplayName(recipient?.emailAddress?.name);
  return { address, name: name && name.toLowerCase() !== address ? name : null };
}

export function domainOf(address: string): string {
  return address.slice(address.lastIndexOf("@") + 1).toLowerCase();
}

export function localPartOf(address: string): string {
  return address.slice(0, address.lastIndexOf("@")).toLowerCase();
}

/** Bereinigt eine Adressliste: gültig, klein geschrieben, ohne Duplikate und ohne ausgeschlossene Adressen; höchstens `cap` Einträge. */
export function uniqueAddresses(list: Iterable<string | null | undefined>, exclude: Iterable<string> = [], cap = Number.POSITIVE_INFINITY): string[] {
  const skip = new Set([...exclude].map((a) => a.toLowerCase()));
  const result: string[] = [];
  for (const raw of list) {
    const address = normalizeAddress(raw);
    if (!address || skip.has(address)) continue;
    skip.add(address);
    result.push(address);
    if (result.length >= cap) break;
  }
  return result;
}

/** Liest gespeicherte Empfängerlisten (JSON) defensiv zurück. */
export function parseStoredRecipients(value: unknown): MailAddress[] {
  if (!Array.isArray(value)) return [];
  const result: MailAddress[] = [];
  for (const entry of value) {
    if (!entry || typeof entry !== "object") continue;
    const address = normalizeAddress((entry as { address?: unknown }).address as string | undefined);
    if (!address) continue;
    const name = (entry as { name?: unknown }).name;
    result.push({ address, name: typeof name === "string" && name ? name : null });
  }
  return result;
}

const capitalize = (word: string) => (word ? word.charAt(0).toLocaleUpperCase("de-DE") + word.slice(1) : word);

/**
 * Leitet Vor- und Nachname für einen neuen Ansprechpartner aus dem Anzeigenamen ab
 * („Anna Albrecht“, „Albrecht, Anna“); ohne brauchbaren Namen aus dem lokalen Teil der Adresse.
 */
export function splitDisplayName(name: string | null | undefined, address: string): { firstName: string | null; lastName: string } {
  const parts = splitName(name, address);
  // Die Teile wurden gekürzt: wohlgeformt machen (siehe `cleanDisplayName`).
  return { firstName: parts.firstName === null ? null : wellFormed(parts.firstName), lastName: wellFormed(parts.lastName) };
}

function splitName(name: string | null | undefined, address: string): { firstName: string | null; lastName: string } {
  const cleaned = cleanDisplayName(name)
    ?.replace(/\s*[([].*?[)\]]\s*/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  if (cleaned && !cleaned.includes("@")) {
    const comma = /^([^,]+),\s*(.+)$/.exec(cleaned);
    if (comma) return { firstName: comma[2]!.trim().slice(0, 100) || null, lastName: comma[1]!.trim().slice(0, 100) };
    const parts = cleaned.split(" ");
    if (parts.length === 1) return { firstName: null, lastName: parts[0]!.slice(0, 100) };
    return { firstName: parts.slice(0, -1).join(" ").slice(0, 100), lastName: parts.at(-1)!.slice(0, 100) };
  }
  const words = localPartOf(address)
    .split(/[._+-]+/)
    .filter((w) => /\p{L}/u.test(w))
    .map(capitalize);
  if (words.length >= 2) return { firstName: words.slice(0, -1).join(" ").slice(0, 100), lastName: words.at(-1)!.slice(0, 100) };
  return { firstName: null, lastName: (words[0] ?? localPartOf(address)).slice(0, 100) || address.slice(0, 100) };
}

/**
 * Öffentliche Freemail- und Zugangsanbieter – die einzige Liste dafür im System. Solche Domains identifizieren
 * keinen Kunden: Sie werden weder für die automatische Zuordnung herangezogen noch lassen sie sich einem Kunden als
 * Domain hinterlegen, und auf ihren Websites wird nie nach einem Kundenlogo gesucht (modules/logos).
 */
const PUBLIC_MAIL_DOMAINS = new Set([
  "gmail.com", "googlemail.com", "outlook.com", "outlook.de", "outlook.at", "outlook.fr", "outlook.es", "outlook.it", "hotmail.com", "hotmail.de", "hotmail.fr", "hotmail.co.uk", "hotmail.it", "hotmail.es", "hotmail.ch", "hotmail.at", "live.com", "live.de", "live.at", "live.fr", "live.co.uk", "live.nl", "msn.com", "windowslive.com",
  "yahoo.com", "yahoo.de", "yahoo.fr", "yahoo.co.uk", "ymail.com", "rocketmail.com", "aol.com", "aol.de", "aim.com",
  "icloud.com", "me.com", "mac.com", "gmx.de", "gmx.net", "gmx.at", "gmx.ch", "gmx.com", "gmx.eu", "gmx.info", "gmx.org", "web.de", "email.de", "mail.de", "mail.com", "online.de", "freenet.de", "arcor.de",
  "t-online.de", "magenta.de", "vodafone.de", "vodafonemail.de", "kabelmail.de", "unitybox.de", "o2online.de", "o2mail.de", "ewe.net", "ewetel.net", "osnanet.de", "htp-tel.de", "netcologne.de", "nexgo.de", "1und1.de", "ionos.de", "online.ms",
  "posteo.de", "posteo.net", "mailbox.org", "proton.me", "protonmail.com", "protonmail.ch", "pm.me", "tutanota.com", "tutanota.de", "tuta.io", "tutamail.com", "hey.com", "fastmail.com", "zoho.com", "zohomail.eu", "yandex.com", "yandex.ru", "mail.ru", "qq.com", "163.com",
  "bluewin.ch", "hispeed.ch", "sunrise.ch", "a1.net", "aon.at", "chello.at", "orange.fr", "wanadoo.fr", "free.fr", "laposte.net", "libero.it", "virgilio.it", "btinternet.com", "comcast.net", "verizon.net", "att.net",
]);

export function isPublicMailDomain(domain: string): boolean {
  return PUBLIC_MAIL_DOMAINS.has(domain.trim().toLowerCase());
}
