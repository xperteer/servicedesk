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

const BLOCK_TAG = /^<\/?(p|div|br|li|tr|blockquote|h[1-6]|table|thead|tbody|ul|ol|hr|pre)\b/i;
const DELIMITER = /^--$/;
const CLOSING_PHRASE = /^(mit (freundlichen|besten|herzlichen|lieben) (grüßen|grüssen|gruß|gruss)|viele grüße|viele grüsse|beste grüße|beste grüsse|liebe grüße|liebe grüsse|herzliche grüße|best regards|kind regards|warm regards|with kind regards|sincerely|mfg|lg)(?=[\s,.!]|$)[ ,.!]*/i;
const HISTORY = /^(am .{4,}schrieb|on .{4,}wrote|von:|from:|-{2,}\s*(original|urspr|forwarded|weitergeleitet))/i;

type Block = { html: string; text: string; quote: boolean };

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
  const flush = () => {
    if (current) blocks.push({ html: current, text: textOf(current), quote: false });
    current = "";
  };
  for (const token of html.split(/(<[^>]*>)/)) {
    if (!token) continue;
    if (token.startsWith("<") && BLOCK_TAG.test(token)) flush();
    current += token;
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

export function splitSignature(html: string, marker?: string | null): SignatureSplit | null {
  const blocks = toBlocks(html);
  let start = marker ? splitByMarker(blocks, marker) : -1;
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
