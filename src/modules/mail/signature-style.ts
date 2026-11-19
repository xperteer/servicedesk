import { readFile } from "node:fs/promises";
import path from "node:path";
import sanitizeHtml from "sanitize-html";
import { SIGNATURE_LOGO_MARKER } from "@/lib/signature-placeholders";

/**
 * Gestaltung der Signatur für den Versand. Gespeichert ist die Signatur als bereinigter Text ohne jede Formatierung
 * (so steht sie auch im Ticket); erst die ausgehende E-Mail erhält Schrift, Farben und das eingebettete Logo – als
 * feste, hier festgelegte Stile, nie aus dem gespeicherten Inhalt. Aufbau der Signatur:
 *
 *   - Text bis zur Trennlinie (ein Absatz „---“): Gruß, Name (fett → Markenfarbe), Position, Kontakt; Links in Markenblau.
 *   - `{{logo}}`: das xperteer-Logo, als eingebettetes Bild (kein Nachladen beim Empfänger).
 *   - alles nach der Trennlinie: Pflichtangaben und rechtlicher Hinweis, klein und grau.
 *
 * Tabellen-Layout und Inline-Stile, weil Outlook nur das zuverlässig darstellt.
 */

/** Anfang und Ende der Signatur im gespeicherten Inhalt (compose.ts setzt sie; beide überstehen die Bereinigung). */
export const SIGNATURE_START = '<span data-type="sd-signature"></span>';
export const SIGNATURE_END = '<span data-type="sd-signature-end"></span>';

/**
 * Kopf automatischer E-Mails an Kunden (Eingangsbestätigung, Lösungsmeldung, Umfrage, Erinnerung einer Regel): Die
 * Markierung steht am Anfang des gespeicherten Inhalts; der Versand setzt dort Logo und „ServiceDesk“ ein.
 */
export const BRAND_HEADER_MARKER = '<span data-type="sd-brand"></span>';

/** Stellt einer automatischen E-Mail den Kopf mit Logo voran (im Ticket unsichtbar). */
export function withBrandHeader(fragmentHtml: string): string {
  return fragmentHtml.includes(BRAND_HEADER_MARKER) ? fragmentHtml : BRAND_HEADER_MARKER + fragmentHtml;
}

export const SIGNATURE_LOGO_CID = "sd-signature-logo";
const LOGO_FILE = path.join("public", "brand", "xperteer-logo-mail.png");
/** Anzeigegröße des Logos (Seitenverhältnis 5 : 1). */
const LOGO_WIDTH = 170;
const LOGO_HEIGHT = 34;

const FONT = "'Segoe UI',Arial,Helvetica,sans-serif";
const NAVY = "#2f3a81";
const BLUE = "#0089d3";
const INK = "#3b4252";
const MUTED = "#8a93a3";

type Part = "main" | "legal";
const TEXT: Record<Part, string> = {
  main: `font-family:${FONT};font-size:10pt;line-height:1.5;color:${INK}`,
  legal: `font-family:${FONT};font-size:8pt;line-height:1.45;color:${MUTED}`,
};

function styleOf(tag: string, part: Part): string | null {
  switch (tag) {
    case "p":
    case "div":
    case "li":
      return `margin:0 0 ${part === "main" ? 8 : 5}px 0;${TEXT[part]}`;
    case "td":
    case "th":
      return `padding:0;vertical-align:top;${TEXT[part]}`;
    case "table":
      return "border-collapse:collapse";
    case "strong":
    case "b":
      return part === "main" ? `color:${NAVY};font-weight:700` : "font-weight:600";
    case "a":
      return part === "main" ? `color:${BLUE};text-decoration:none` : `color:${MUTED};text-decoration:underline`;
    case "u":
      // Outlook unterstreicht Links ohnehin; die Unterstreichung aus übernommenen Signaturen entfällt.
      return "text-decoration:none";
    default:
      return null;
  }
}

/** Setzt die festen Stile; vom Eingang bleiben nur Linkziel, Zellverbund und die Logo-Markierung. */
function styled(html: string, part: Part): string {
  return sanitizeHtml(html, {
    allowedTags: ["p", "br", "strong", "b", "em", "i", "u", "s", "ul", "ol", "li", "a", "span", "div", "table", "thead", "tbody", "tr", "th", "td"],
    allowedAttributes: { "*": ["style"], a: ["href", "style"], td: ["colspan", "rowspan", "style"], th: ["colspan", "rowspan", "style"], span: ["data-type"] },
    allowedSchemes: ["http", "https", "mailto", "tel"],
    allowProtocolRelative: false,
    disallowedTagsMode: "discard",
    transformTags: {
      "*": (tagName, attribs) => {
        const keep: Record<string, string> = {};
        if (tagName === "a" && attribs.href) keep.href = attribs.href;
        if ((tagName === "td" || tagName === "th") && attribs.colspan) keep.colspan = attribs.colspan;
        if ((tagName === "td" || tagName === "th") && attribs.rowspan) keep.rowspan = attribs.rowspan;
        if (tagName === "span" && attribs["data-type"] === "sd-logo") keep["data-type"] = "sd-logo";
        const style = styleOf(tagName, part);
        return { tagName, attribs: style ? { ...keep, style } : keep };
      },
    },
  });
}

/** Trennlinie: ein Absatz nur aus „---“ (der Editor der Verwaltung kennt keine Linie) oder ein `<hr>`. */
const HR = /<hr\s*\/?>|<p>\s*(?:-{3,}|_{3,})\s*<\/p>/;

function styleSignature(inner: string, logoAvailable: boolean): { html: string; usesLogo: boolean } {
  const cut = inner.search(HR);
  const main = styled(cut < 0 ? inner : inner.slice(0, cut), "main");
  const legal = cut < 0 ? "" : styled(inner.slice(cut).replace(new RegExp(HR.source, "g"), ""), "legal");
  const usesLogo = logoAvailable && main.includes(SIGNATURE_LOGO_MARKER);
  const logo = `<img src="cid:${SIGNATURE_LOGO_CID}" alt="xperteer – we run your business" width="${LOGO_WIDTH}" height="${LOGO_HEIGHT}" style="display:block;border:0;outline:none;width:${LOGO_WIDTH}px;height:${LOGO_HEIGHT}px;margin:4px 0 2px 0">`;
  const row = (content: string, part: Part, padding: string) => `<tr><td style="padding:${padding};${TEXT[part]}">${content}</td></tr>`;
  const divider = `<tr><td style="padding:6px 0 10px 0"><table role="presentation" cellpadding="0" cellspacing="0" border="0" style="border-collapse:collapse"><tr><td style="width:48px;height:2px;line-height:2px;font-size:0;background-color:${BLUE}">&nbsp;</td></tr></table></td></tr>`;
  const html =
    `<table role="presentation" cellpadding="0" cellspacing="0" border="0" style="border-collapse:collapse;margin-top:8px">` +
    row(main.split(SIGNATURE_LOGO_MARKER).join(usesLogo ? logo : ""), "main", "0") +
    (legal.trim() ? divider + row(legal, "legal", "0") : "") +
    `</table>`;
  return { html, usesLogo };
}

/** Kopf automatischer E-Mails: Logo (ohne Datei der Schriftzug „xperteer“), daneben „ServiceDesk“, darunter eine feine Linie. */
function brandHeader(logoAvailable: boolean): string {
  const mark = logoAvailable
    ? `<img src="cid:${SIGNATURE_LOGO_CID}" alt="xperteer" width="150" height="30" style="display:block;border:0;outline:none;width:150px;height:30px">`
    : `<span style="font-family:${FONT};font-size:15pt;font-weight:700;letter-spacing:2px;color:${NAVY}">XPERTEER</span>`;
  return (
    `<table role="presentation" cellpadding="0" cellspacing="0" border="0" width="100%" style="border-collapse:collapse;margin:0 0 18px 0"><tr><td style="padding:0 0 12px 0;border-bottom:1px solid #e1e5ea">` +
    `<table role="presentation" cellpadding="0" cellspacing="0" border="0" style="border-collapse:collapse"><tr>` +
    `<td style="padding:0;vertical-align:middle">${mark}</td>` +
    `<td style="padding:0 0 0 12px;vertical-align:middle"><span style="display:inline-block;border-left:1px solid #c9d0da;padding:2px 0 2px 12px;font-family:${FONT};font-size:13pt;font-weight:600;color:${NAVY}">ServiceDesk</span></td>` +
    `</tr></table></td></tr></table>`
  );
}

/**
 * Gestaltet jede markierte Signatur im Inhalt einer ausgehenden E-Mail (in Weiterleitungen können zitierte eigene
 * Antworten weitere enthalten). Inhalte ohne Markierung bleiben unverändert.
 */
export function styleMailSignatures(fragmentHtml: string, options: { logoAvailable: boolean }): { html: string; usesLogo: boolean } {
  // Kopf automatischer E-Mails: nur ganz am Anfang des Inhalts (nicht in zitierten Nachrichten).
  const branded = fragmentHtml.startsWith(BRAND_HEADER_MARKER);
  let out = branded ? brandHeader(options.logoAvailable) : "";
  let rest = fragmentHtml;
  let usesLogo = branded && options.logoAvailable;
  for (;;) {
    const start = rest.indexOf(SIGNATURE_START);
    const end = start < 0 ? -1 : rest.indexOf(SIGNATURE_END, start + SIGNATURE_START.length);
    if (start < 0 || end < 0) break;
    const signature = styleSignature(rest.slice(start + SIGNATURE_START.length, end), options.logoAvailable);
    usesLogo ||= signature.usesLogo;
    out += rest.slice(0, start) + signature.html;
    rest = rest.slice(end + SIGNATURE_END.length);
  }
  // Übrig gebliebene Markierungen (unvollständiges Paar, Logo außerhalb einer Signatur) haben in der E-Mail nichts verloren.
  const html = (out + rest).split(BRAND_HEADER_MARKER).join("").split(SIGNATURE_START).join("").split(SIGNATURE_END).join("").split(SIGNATURE_LOGO_MARKER).join("");
  return { html, usesLogo };
}

let logoCache: Promise<Buffer | null> | null = null;

/** Das Logo für die Signatur (PNG aus `public/brand`); `null`, wenn die Datei fehlt – dann erscheint keines. */
export function signatureLogo(): Promise<Buffer | null> {
  logoCache ??= readFile(path.join(process.cwd(), LOGO_FILE)).catch(() => null);
  return logoCache;
}
