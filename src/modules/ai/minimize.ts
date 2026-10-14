/**
 * Datensparsamkeit: An KI-Anbieter geht nur, was für die Aufgabe nötig ist. Aus Nachrichtentexten werden zitierte
 * Vorgänger-E-Mails, Signaturen und offensichtliche Zugangsdaten entfernt und die Länge begrenzt. Das ist eine
 * Heuristik für die häufigen Fälle (Outlook, Gmail, Apple Mail, „-- “-Signaturtrenner) – keine Garantie; deshalb gilt
 * zusätzlich die KI-Regel je Kunde (`Organization.aiProcessing`).
 */

const HISTORY_MARKERS: RegExp[] = [
  /^-{2,}\s*(original(nachricht| message)|ursprüngliche nachricht|weitergeleitete nachricht|forwarded message)\s*-{0,}\s*$/i,
  /^_{5,}\s*$/,
  /^am\s.{4,120}\sschrieb\s.{1,160}:\s*$/i,
  /^on\s.{4,120}\swrote:\s*$/i,
];
const HEADER_START = /^(von|from)\s*:\s*\S/i;
const HEADER_FOLLOW = /^(gesendet|sent|datum|date|an|to|betreff|subject)\s*:\s*/i;
const SIGNATURE_DELIMITER = /^--\s?$/;
/** „Passwort: geheim“, „api key = abc“ … → Wert entfernt. */
const SECRET_PATTERN = /\b(passw(?:or)?t|password|kennwort|pwd|pin|api[-_ ]?key|access[-_ ]?key|secret|token|geheimnis|zugangscode)(\s*[:=]\s*)(\S+)/gi;

/** Entfernt zitierte Vorgänger-E-Mails (ab der ersten Kopfzeile bzw. Zitatmarke) und Zeilen mit „>“. */
export function stripQuotedHistory(text: string): string {
  const lines = text.replace(/\r\n?/g, "\n").split("\n");
  const kept: string[] = [];
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!.trim();
    if (HISTORY_MARKERS.some((re) => re.test(line))) break;
    // Kopfblock einer weitergeleiteten oder beantworteten E-Mail: „Von: …“ gefolgt von „Gesendet:“/„An:“ …
    if (HEADER_START.test(line) && lines.slice(i + 1, i + 4).some((next) => HEADER_FOLLOW.test(next.trim()))) break;
    if (line.startsWith(">")) continue;
    kept.push(lines[i]!);
  }
  return kept.join("\n");
}

/** Schneidet am Signaturtrenner „-- “ ab. */
export function stripSignature(text: string): string {
  const lines = text.split("\n");
  const index = lines.findIndex((line) => SIGNATURE_DELIMITER.test(line));
  return index > 0 ? lines.slice(0, index).join("\n") : text;
}

export function redactSecrets(text: string): string {
  return text.replace(SECRET_PATTERN, (_match, label: string, separator: string) => `${label}${separator}[entfernt]`);
}

/** Alles zusammen: Verlauf und Signatur entfernen, Zugangsdaten schwärzen, Leerraum zusammenfassen, Länge begrenzen. */
export function minimizeText(text: string, maxChars: number): string {
  const cleaned = redactSecrets(stripSignature(stripQuotedHistory(text)))
    // Steuerzeichen (außer Zeilenumbruch und Tabulator) haben in einem Prompt nichts verloren.
    .replace(/[\u0000-\u0008\u000b-\u001f\u007f]/g, "")
    .replace(/[ \t]+\n/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .replace(/[ \t]{2,}/g, " ")
    .trim();
  return cleaned.length > maxChars ? `${cleaned.slice(0, maxChars - 1).trimEnd()}…` : cleaned;
}
