import { normalizeAddress, parseAddress } from "@/modules/mail/addresses";

export { splitDisplayName } from "@/modules/mail/addresses";

/**
 * Hilfsfunktionen der Oberfläche rund um E-Mails – ohne Abhängigkeiten zu React oder zum Server,
 * damit sie für sich prüfbar bleiben. Die verbindlichen Regeln setzt der Server durch; hier werden
 * dieselben Regeln gespiegelt, damit Fehler schon bei der Eingabe sichtbar sind.
 */

/** Adresse mit optionalem Anzeigenamen, wie sie die API liefert. */
export type MailAddressDto = { address: string; name?: string | null };

/**
 * Zerlegt eine Eingabe in E-Mail-Adressen. Angenommen werden einzelne Adressen, „Name <adresse>“ und
 * eingefügte Listen, getrennt durch Komma, Semikolon, Zeilenumbruch oder Leerzeichen.
 */
export function parseRecipientInput(text: string): { valid: MailAddressDto[]; invalid: string[] } {
  const valid: MailAddressDto[] = [];
  const invalid: string[] = [];
  const add = (entry: { address: string; name?: string | null } | null, raw: string) => {
    if (!entry) invalid.push(raw);
    else if (!valid.some((v) => v.address === entry.address)) valid.push({ address: entry.address, name: entry.name ?? null });
  };
  for (const part of text.split(/[,;\n\r]+/)) {
    const piece = part.trim();
    if (!piece) continue;
    if (/<[^<>]+>/.test(piece)) {
      add(parseAddress(piece), piece);
      continue;
    }
    for (const token of piece.split(/\s+/).filter(Boolean)) {
      const address = normalizeAddress(token);
      add(address ? { address } : null, token);
    }
  }
  return { valid, invalid };
}

export type RecipientLimits = { to: number; cc: number };

/**
 * Prüft die Empfänger einer E-Mail-Antwort nach den Regeln des Servers. Liefert eine Meldung für den
 * Benutzer oder `null`, wenn alles in Ordnung ist.
 */
export function validateRecipients(input: { to: readonly string[]; cc: readonly string[] }, options: { mailbox: string | null; limits: RecipientLimits }): string | null {
  const { mailbox, limits } = options;
  for (const address of [...input.to, ...input.cc]) {
    if (!normalizeAddress(address)) return `„${address}“ ist keine gültige E-Mail-Adresse.`;
    if (mailbox && address.toLowerCase() === mailbox) return "Das Support-Postfach selbst kann nicht Empfänger einer Antwort sein.";
  }
  if (input.to.length === 0) return "Für den Versand per E-Mail fehlt ein Empfänger im Feld „An“.";
  if (input.to.length > limits.to) return `Höchstens ${limits.to} Empfänger im Feld „An“.`;
  if (input.cc.filter((address) => !input.to.includes(address)).length > limits.cc) return `Höchstens ${limits.cc} Empfänger im Feld „CC“.`;
  return null;
}

/** „Name <adresse>“ bzw. nur die Adresse. */
export function formatAddress(a: { address: string; name?: string | null }): string {
  return a.name ? `${a.name} <${a.address}>` : a.address;
}

/** Kurzform einer Empfängerliste: „a@x.de“, „a@x.de und b@y.de“, „a@x.de und 2 weitere“. */
export function summarizeRecipients(list: readonly { address: string }[] | readonly string[]): string {
  const addresses = list.map((r) => (typeof r === "string" ? r : r.address));
  if (addresses.length === 0) return "";
  if (addresses.length === 1) return addresses[0]!;
  if (addresses.length === 2) return `${addresses[0]} und ${addresses[1]}`;
  return `${addresses[0]} und ${addresses.length - 1} weitere`;
}

type PendingMail = { status: string; nextAttemptAt: string | null } | null;

/**
 * Abstand der nächsten Aktualisierung, solange eine E-Mail des Verlaufs auf den Versand wartet oder gerade
 * gesendet wird – mit wachsendem Abstand: Der Versand dauert in der Regel wenige Sekunden; steht ein späterer
 * automatischer Versuch fest, wird erst kurz danach wieder nachgesehen. `null`: nichts unterwegs.
 */
export function pendingMailPollInterval(comments: readonly { createdAt: string; mail: PendingMail | { direction: string } }[], now: number = Date.now()): number | null {
  let interval: number | null = null;
  for (const comment of comments) {
    const mail = comment.mail as PendingMail;
    if (!mail || (mail.status !== "QUEUED" && mail.status !== "SENDING")) continue;
    // Maßgeblich ist der vorgesehene (nächste) Versandzeitpunkt; für eine frische Antwort ist das ihr Anlegezeitpunkt.
    const reference = new Date(mail.nextAttemptAt ?? comment.createdAt).getTime();
    const since = now - reference;
    let next: number;
    if (since < 0) next = Math.min(60_000, Math.max(5_000, -since + 3_000));
    else if (since < 20_000) next = 2_000;
    else if (since < 60_000) next = 5_000;
    else if (since < 5 * 60_000) next = 15_000;
    else next = 60_000;
    interval = interval === null ? next : Math.min(interval, next);
  }
  return interval;
}

/** Summe der Anhänge in MB (für den Vergleich mit der Grenze für E-Mail-Anhänge). */
export function megabytes(bytes: number): number {
  return bytes / 1024 / 1024;
}

export function formatMegabytes(bytes: number): string {
  return `${megabytes(bytes).toFixed(1).replace(".", ",")} MB`;
}
