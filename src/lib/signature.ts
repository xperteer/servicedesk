/**
 * Erkennt die Signatur am Ende einer Kundennachricht, damit die Ticketansicht sie eingeklappt zeigen kann.
 *
 * Eingabe ist bereinigtes HTML (sanitizeEmailHtml). Die Erkennung ist eine Heuristik und rein anzeigend: Nichts wird
 * gelöscht, nur der Teil bis zur Signatur-Grenze hinter einem Button verborgen. Erkannt wird
 *  - der Signaturtrenner „-- “ als eigene Zeile, oder
 *  - eine Grußformel („Mit freundlichen Grüßen“ …) mit darauf folgendem Block.
 * Zitierte Vorgänger-E-Mails (blockquote oder Kopfzeile „Am … schrieb“) bleiben immer sichtbar. Ist der eingeklappte Teil
 * lang, gilt er nicht als Signatur und bleibt ebenfalls sichtbar.
 */

export type SignatureSplit = { main: string; signature: string; rest: string };

/** Obergrenzen für den eingeklappten Teil: eine echte Signatur ist kurz. */
// Großzügig, damit auch lange Firmen-Disclaimer eingeklappt werden; die Grenze verhindert nur, dass echter Text verschwindet.
const MAX_SIGNATURE_CHARS = 2500;
const MAX_SIGNATURE_LINES = 40;
/** Wie viele Absätze unmittelbar vor dem Anker höchstens zur Signatur gehören. */
const MAX_ANCHOR_BLOCKS = 14;

const BLOCK_TAG = /^<\/?(p|div|br|li|tr|blockquote|h[1-6]|table|thead|tbody|ul|ol|hr|pre)\b/i;
const DELIMITER = /^--$/;
const CLOSING_PHRASE = /^(mit (freundlichen|besten|herzlichen|lieben) (grüßen|grüssen|gruß|gruss)|viele grüße|viele grüsse|beste grüße|beste grüsse|liebe grüße|liebe grüsse|herzliche grüße|best regards|kind regards|warm regards|with kind regards|sincerely|mfg|lg)(?=[\s,.!]|$)[ ,.!]*/i;
const HISTORY = /^(am .{4,}schrieb|on .{4,}wrote|von:|from:|-{2,}\s*(original|urspr|forwarded|weitergeleitet))/i;

/** `table`: Nummer der äußeren Tabelle, in der der Absatz steht (-1 außerhalb). */
type Block = { html: string; text: string; quote: boolean; table: number };

function textOf(html: string): string {
  return html
    .replace(/<[^>]*>/g, "")
    .replace(/&nbsp;|&#160;/gi, " ")
    .replace(/&amp;/gi, "&")
    .replace(/\s+/g, " ")
    .trim();
}

/** Zerlegt das HTML an Blockgrenzen. Die Blöcke ergeben hintereinander gelesen wieder exakt das Original. */
function toBlocks(html: string): Block[] {
  const blocks: Block[] = [];
  let current = "";
  let currentTable = -1;
  let depth = 0;
  let tableId = -1;
  const flush = () => {
    if (current) blocks.push({ html: current, text: textOf(current), quote: false, table: currentTable });
    current = "";
  };
  for (const token of html.split(/(<[^>]*>)/)) {
    if (!token) continue;
    // Öffnende Blocktags beginnen einen neuen Absatz; schließende gehören noch zum Absatz davor.
    if (token.startsWith("<") && !token.startsWith("</") && BLOCK_TAG.test(token)) flush();
    if (/^<table\b/i.test(token) && ++depth === 1) tableId++;
    if (!current) currentTable = depth > 0 ? tableId : -1;
    current += token;
    if (/^<\/table\b/i.test(token)) depth = Math.max(0, depth - 1);
  }
  flush();
  for (const block of blocks) block.quote = /^<blockquote\b/i.test(block.html.trimStart());
  return blocks;
}

/** Vergleichsform eines Textes: Groß-/Kleinschreibung, Leerraum und abschließende Satzzeichen egal. */
export function normalizeMarker(text: string): string {
  return text.replace(/\s+/g, " ").trim().toLowerCase().replace(/[\s,.:!;]+$/, "");
}

/** Textzeilen (Absätze, Zeilenumbrüche) eines bereinigten HTML – für die Prüfung eines Signatur-Musters. */
export function blockTexts(html: string): string[] {
  return toBlocks(html).map((b) => b.text).filter((t) => t.length > 0);
}

/** Ein gelerntes Signatur-Muster gilt nur, wenn es in einzelnen Zeilen steht: höchstens 80 Zeichen, eine Zeile. */
export function isUsableMarker(marker: string): boolean {
  return marker.length >= 1 && marker.length <= 80 && !/[\r\n]/.test(marker) && normalizeMarker(marker).length > 0;
}

/** Ob das Muster in der Nachricht als Zeilenanfang vorkommt (Gruß mit Name in derselben Zeile zählt). */
export function markerOccurs(html: string, marker: string): boolean {
  const wanted = normalizeMarker(marker);
  return blockTexts(html).some((t) => normalizeMarker(t).startsWith(wanted));
}

/**
 * Signatur anhand eines gelernten Musters des Kunden. Trifft das Muster nicht zu, bleibt es bei der Heuristik. Mit
 * Muster gilt keine Längenbegrenzung: Der Kunde hat diese Signatur bestätigt.
 */
function splitByMarker(blocks: Block[], marker: string): number {
  const wanted = normalizeMarker(marker);
  for (let i = 0; i < blocks.length; i++) {
    const text = normalizeMarker(blocks[i]!.text);
    if (!text || !text.startsWith(wanted)) continue;
    if (text === wanted && !DELIMITER.test(blocks[i]!.text)) {
      // Nur die Grußformel: sie bleibt sichtbar, eingeklappt wird danach.
      const next = blocks.findIndex((b, j) => j > i && b.text.length > 0);
      return next >= 0 ? next : -1;
    }
    return i;
  }
  return -1;
}

/** Gelerntes Muster eines Kunden: Grußzeile bzw. Trenner (`marker`) oder eine Firmen-Zeile aus der Signatur (`anchor`). */
export type SignatureRule = { marker?: string | null; anchor?: string | null; anchorOffset?: number | null };

/**
 * Sucht die letzte Zeile der eigenen Nachricht, die den Anker enthält (Firmenname, Adresszeile …), und klappt ab dem
 * ersten Absatz nach der Leerzeile davor ein. Ohne Leerzeile davor: Nur wenn der Block davor nicht zu lang ist.
 */
function splitByAnchor(blocks: Block[], anchor: string, offset: number | null): number {
  const wanted = normalizeMarker(anchor);
  const limit = blocks.findIndex((b, j) => j > 0 && (b.quote || HISTORY.test(b.text)));
  const searchEnd = limit < 0 ? blocks.length : limit;
  // Die erste Fundstelle zählt: Die Firmenzeile steht im Signaturblock und wiederholt sich oft in der Fußzeile darunter.
  for (let i = 0; i < searchEnd; i++) {
    if (!normalizeMarker(blocks[i]!.text).includes(wanted)) continue;
    // Steht der Anker in einer Tabelle (typische Outlook-Signatur: Foto links, Angaben rechts), beginnt die Signatur
    // mit der Tabelle – sofern darin kein Nachrichtentext steht.
    const table = blocks[i]!.table;
    if (table >= 0) {
      const tableStart = blocks.findIndex((b) => b.table === table);
      if (blocks.slice(tableStart, i).every((b) => !b.text || !looksLikeBody(b.text))) return tableStart;
    }
    if (offset !== null) {
      // Gelernter Abstand: so viele Textzeilen über dem Anker beginnt die Signatur (Leerzeilen zählen nicht).
      // Eine Zeile, die nach Nachrichtentext aussieht, wird nie eingeklappt.
      let start = i;
      let remaining = offset;
      for (let j = i - 1; j >= 0 && remaining > 0; j--) {
        const text = blocks[j]!.text;
        if (!text) continue;
        if (looksLikeBody(text)) break;
        start = j;
        remaining--;
      }
      return start;
    }
    // Ohne gelernten Abstand: nach oben bis zur zweiten Leerzeile (eine Leerzeile darf im Signaturblock stehen, z. B.
    // zwischen Funktion und Firmenzeile), nie über Nachrichtentext hinweg.
    let start = i;
    let gaps = 0;
    let lines = 0;
    for (let j = i - 1; j >= 0; j--) {
      const text = blocks[j]!.text;
      if (!text) {
        if (j + 1 <= i && blocks[j + 1]!.text) gaps++;
        if (gaps >= 2) break;
        continue;
      }
      if (looksLikeBody(text) || ++lines > MAX_ANCHOR_BLOCKS) break;
      start = j;
    }
    return start;
  }
  return -1;
}

/** Nachrichtentext statt Signatur: Grußformel, lange Zeile oder ein ganzer Satz. */
function looksLikeBody(text: string): boolean {
  return CLOSING_PHRASE.test(text) || text.length > 70 || (/[.!?]$/.test(text) && text.length > 25);
}

/**
 * Abstand der ersten Signaturzeile über dem Anker (Textzeilen, ohne Leerzeilen) in einer Beispielnachricht; `null`, wenn
 * eine der beiden Zeilen fehlt. Die erste Signaturzeile ist die nächstgelegene über dem Anker.
 */
export function anchorOffset(html: string, anchor: string, firstLine: string | null | undefined): number | null {
  const first = normalizeMarker(firstLine ?? "");
  if (!first) return null;
  const texts = blockTexts(html).map(normalizeMarker);
  const a = texts.findIndex((t) => t.includes(normalizeMarker(anchor)));
  if (a < 0) return null;
  for (let j = a; j >= 0; j--) {
    if (texts[j]!.startsWith(first)) return a - j <= MAX_ANCHOR_BLOCKS ? a - j : null;
  }
  return null;
}

export function splitSignature(html: string, rule?: string | SignatureRule | null): SignatureSplit | null {
  const blocks = toBlocks(html);
  const marker = typeof rule === "string" ? rule : (rule?.marker ?? null);
  const anchor = typeof rule === "object" && rule ? (rule.anchor ?? null) : null;
  let start = marker ? splitByMarker(blocks, marker) : -1;
  const offset = typeof rule === "object" && rule ? (rule.anchorOffset ?? null) : null;
  if (start < 0 && anchor) start = splitByAnchor(blocks, anchor, offset);
  const learned = start >= 0;
  for (let i = 0; i < blocks.length && start < 0; i++) {
    const block = blocks[i]!;
    if (DELIMITER.test(block.text)) {
      start = i;
      break;
    }
    const closing = CLOSING_PHRASE.exec(block.text);
    if (closing) {
      // Steht der Name im selben Absatz wie der Gruß, wird dieser Absatz eingeklappt; sonst bleibt der Gruß sichtbar.
      if (block.text.slice(closing[0].length).trim()) {
        start = i;
      } else {
        const next = blocks.findIndex((b, j) => j > i && b.text.length > 0);
        if (next >= 0) start = next;
      }
      break;
    }
  }
  if (start < 0) start = signatureTable(blocks);
  if (start < 0) return null;

  let end = blocks.length;
  for (let j = start; j < blocks.length; j++) {
    const block = blocks[j]!;
    if (block.quote || HISTORY.test(block.text)) {
      end = j;
      break;
    }
  }

  const folded = blocks.slice(start, end);
  const lines = folded.filter((b) => b.text.length > 0).length;
  const chars = folded.reduce((sum, b) => sum + b.text.length, 0);
  if (lines === 0) return null;
  if (!learned && (lines > MAX_SIGNATURE_LINES || chars > MAX_SIGNATURE_CHARS)) return null;

  const join = (list: Block[]) => list.map((b) => b.html).join("");
  return { main: join(blocks.slice(0, start)), signature: join(folded), rest: join(blocks.slice(end)) };
}

/**
 * Prüft ein von der KI vorgeschlagenes Muster gegen echte Nachrichten. Gilt nur, wenn es in mindestens zwei Dritteln
 * der Nachrichten als Zeilenanfang vorkommt (bei einer einzigen Nachricht genügt sie); sonst `null`. Die KI selbst wird nie geglaubt.
 */
export function confirmMarker(candidate: string | null | undefined, samples: string[]): string | null {
  const marker = candidate?.trim() ?? "";
  if (!isUsableMarker(marker) || samples.length === 0) return null;
  const hits = samples.filter((html) => markerOccurs(html, marker)).length;
  return hits >= 1 && hits * 3 >= samples.length * 2 ? marker : null;
}

/** Prüft eine von der KI vorgeschlagene Firmen-Zeile: Sie muss (wie ein Muster) in den Nachrichten nachweisbar vorkommen. */
export function confirmAnchor(candidate: string | null | undefined, samples: string[]): string | null {
  const anchor = candidate?.trim() ?? "";
  if (!isUsableMarker(anchor) || normalizeMarker(anchor).length < 6 || samples.length === 0) return null;
  const wanted = normalizeMarker(anchor);
  const hits = samples.filter((html) => blockTexts(html).some((t) => normalizeMarker(t).includes(wanted))).length;
  return hits >= 1 && hits * 3 >= samples.length * 2 ? anchor : null;
}

/**
 * Anker für die eigene Signatur (Postfach): die erste Zeile der Signatur ohne Platzhalter und ohne reine Nummern.
 * Damit lassen sich die Signaturen des Teams in Antworten und Notizen ausblenden, auch wenn sie ohne Grußformel stehen.
 */
export function ownSignatureAnchor(signatureHtml: string | null | undefined): string | null {
  if (!signatureHtml) return null;
  const line = blockTexts(signatureHtml).find((t) => !t.includes("{{") && t.length >= 6 && /[a-zäöüß]/i.test(t));
  return line ?? null;
}

const PHONE = /(\+|\b0)\d[\d\s/().-]{6,}\d/;
const WEB = /\bwww\.|https?:\/\/|\b[\w.-]+\.(de|com|net|eu|at|ch|org)\b/i;
const EMAIL = /[\w.+-]+@[\w-]+\.[\w.-]+/;
const COMPANY = /\b(gmbh|ag|kg|ohg|e\.\s?k\.|ug|ltd|inc|llc|se)\b/i;
const IMAGE = /\[bild:/i;
const ADDRESS = /\b\d{5}\s+\p{L}/u;

/**
 * Signatur als HTML-Tabelle erkennen (Outlook-Vorlagen: Foto links, Name, Firma, Telefon, Website rechts). Gilt für die
 * erste Tabelle der eigenen Nachricht, vor der schon Text steht, die kurz ist und typische Signaturangaben enthält
 * (mindestens zwei von Telefon, Website, E-Mail, Firmenform, Bild, Postleitzahl) – nie für Datentabellen mit Sätzen.
 */
function signatureTable(blocks: Block[]): number {
  const limit = blocks.findIndex((b, j) => j > 0 && (b.quote || HISTORY.test(b.text)));
  const searchEnd = limit < 0 ? blocks.length : limit;
  const seen = new Set<number>();
  for (let i = 0; i < searchEnd; i++) {
    const table = blocks[i]!.table;
    if (table < 0 || seen.has(table)) continue;
    seen.add(table);
    if (!blocks.slice(0, i).some((b) => b.text)) continue;
    const texts = blocks.filter((b) => b.table === table).map((b) => b.text).filter(Boolean);
    const all = texts.join("\n");
    if (texts.length === 0 || texts.length > 15 || all.length > 700 || texts.some(looksLikeBody)) continue;
    const score = [PHONE, WEB, EMAIL, COMPANY, IMAGE, ADDRESS].filter((re) => re.test(all)).length;
    if (score >= 2) return i;
  }
  return -1;
}
