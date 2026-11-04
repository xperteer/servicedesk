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
const MAX_SIGNATURE_CHARS = 600;
const MAX_SIGNATURE_LINES = 12;

const BLOCK_TAG = /^<\/?(p|div|br|li|tr|blockquote|h[1-6]|table|thead|tbody|ul|ol|hr|pre)\b/i;
const DELIMITER = /^--$/;
const CLOSING = /^(mit (freundlichen|besten|herzlichen|lieben) (grüßen|grüssen|gruß|gruss)|viele grüße|viele grüsse|beste grüße|beste grüsse|liebe grüße|liebe grüsse|herzliche grüße|best regards|kind regards|warm regards|with kind regards|sincerely|mfg|lg)[ ,.!]*$/i;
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

export function splitSignature(html: string): SignatureSplit | null {
  const blocks = toBlocks(html);
  let start = -1;
  for (let i = 0; i < blocks.length && start < 0; i++) {
    const block = blocks[i]!;
    if (DELIMITER.test(block.text)) {
      start = i;
      break;
    }
    if (block.text && CLOSING.test(block.text)) {
      // Der Gruß bleibt sichtbar, eingeklappt wird alles danach.
      const next = blocks.findIndex((b, j) => j > i && b.text.length > 0);
      if (next >= 0) start = next;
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
  if (lines === 0 || lines > MAX_SIGNATURE_LINES || chars > MAX_SIGNATURE_CHARS) return null;

  const join = (list: Block[]) => list.map((b) => b.html).join("");
  return { main: join(blocks.slice(0, start)), signature: join(folded), rest: join(blocks.slice(end)) };
}
