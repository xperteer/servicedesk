import { Parser } from "htmlparser2";
import sanitizeHtml from "sanitize-html";
import { wellFormed } from "@/lib/text";

const RICH_TEXT_TAGS = ["p", "br", "strong", "b", "em", "i", "u", "s", "code", "pre", "blockquote", "ul", "ol", "li", "a", "h1", "h2", "h3", "h4", "hr", "span", "div", "table", "thead", "tbody", "tr", "th", "td"];

/**
 * Einzige zulässige Bildquelle in gespeicherten Nachrichten: ein Anhang des Systems, ausgeliefert über die
 * angemeldete API (dort wird der Kundenumfang geprüft und nur Rasterbilder werden eingebettet angezeigt).
 * Fremde Adressen – auch relative – sind nie erlaubt; es werden also keine entfernten Inhalte nachgeladen.
 */
const INLINE_ATTACHMENT_SRC = /^\/api\/v1\/attachments\/[A-Za-z0-9_-]{1,64}\?inline=1$/;

export function inlineAttachmentUrl(attachmentId: string): string {
  return `/api/v1/attachments/${attachmentId}?inline=1`;
}

/**
 * Entfernt Steuerzeichen, die in gespeichertem Text nichts verloren haben – allen voran U+0000, das PostgreSQL
 * in Text- und JSON-Spalten ablehnt (eine einzige solche Nachricht ließe sich sonst nie speichern).
 * Tabulator, Zeilenvorschub und Wagenrücklauf bleiben erhalten. Unpaarige Surrogate (z. B. ein vom Absendersystem
 * mitten im Emoji abgeschnittener Text) werden durch U+FFFD ersetzt: In JSON-Spalten lehnt PostgreSQL auch sie ab.
 */
export function stripControlChars(text: string): string {
  return wellFormed(text.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, ""));
}

const ENTITIES: Record<string, string> = { "&amp;": "&", "&lt;": "<", "&gt;": ">", "&quot;": '"', "&#39;": "'", "&nbsp;": " " };

/**
 * Größte Verschachtelungstiefe, bis zu der HTML als HTML verarbeitet wird. Gewöhnliche Nachrichten – auch lange
 * Antwortketten – bleiben weit darunter. Der HTML-Parser braucht für tief verschachtelte Elemente quadratische Zeit
 * (200.000 ineinander geschachtelte Elemente, gut 1 MB, kosten rund 30 Sekunden Rechenzeit): Ohne diese Grenze könnte
 * eine einzige präparierte E-Mail den Worker bzw. den Webserver lahmlegen.
 */
export const MAX_HTML_NESTING_DEPTH = 1000;

class NestingLimitExceeded extends Error {}

/**
 * Ist das HTML tiefer verschachtelt als `limit`? Geprüft wird mit demselben Parser, den die Bereinigung verwendet
 * (gleiche Regeln für implizit geschlossene Elemente); die Prüfung bricht ab, sobald die Grenze überschritten ist,
 * und bleibt deshalb selbst schnell.
 */
export function exceedsNestingDepth(html: string, limit = MAX_HTML_NESTING_DEPTH): boolean {
  // Ohne mehr als `limit` öffnende Tags kann die Tiefe die Grenze nicht überschreiten (der häufigste Fall).
  let tags = 0;
  for (let at = html.indexOf("<"); at !== -1 && tags <= limit; at = html.indexOf("<", at + 1)) {
    const next = html.charCodeAt(at + 1) | 0x20;
    if (next >= 0x61 && next <= 0x7a) tags++;
  }
  if (tags <= limit) return false;
  let depth = 0;
  const parser = new Parser(
    {
      onopentagname() {
        if (++depth > limit) throw new NestingLimitExceeded();
      },
      onclosetag() {
        depth--;
      },
    },
    { decodeEntities: false },
  );
  try {
    parser.write(html);
    parser.end();
    return false;
  } catch (err) {
    if (err instanceof NestingLimitExceeded) return true;
    throw err;
  }
}

/** Entfernt alle Tags in linearer Zeit, ohne das HTML zu parsen (Notbehelf für nicht verarbeitbares HTML). */
function stripTagsLinear(html: string): string {
  let out = "";
  let at = 0;
  for (;;) {
    const open = html.indexOf("<", at);
    if (open === -1) return out + html.slice(at);
    const close = html.indexOf(">", open + 1);
    if (close === -1) return out + html.slice(at, open);
    out += `${html.slice(at, open)} `;
    at = close + 1;
  }
}

/** Zu tief verschachteltes HTML wird nicht geparst, sondern auf seinen Text reduziert. */
function flattenIfTooDeep(html: string): string {
  if (!exceedsNestingDepth(html)) return html;
  const text = stripTagsLinear(html)
    .replace(/&(amp|lt|gt|quot|#39|nbsp);/g, (m) => ENTITIES[m] ?? m)
    .replace(/[ \t]+/g, " ")
    .trim();
  return textToHtml(text);
}

/**
 * Bereinigung mit vorab und nachträglich entfernten Steuerzeichen (vorab: damit sie keine Prüfung unterlaufen)
 * und mit Schutz vor übertief verschachteltem HTML.
 */
function sanitize(html: string, options: sanitizeHtml.IOptions): string {
  return stripControlChars(sanitizeHtml(flattenIfTooDeep(stripControlChars(html)), options));
}

/** Zusammenfassen von Zellen: nur kleine Zahlen (Browser begrenzen ohnehin; fremde Zeichenketten haben dort nichts verloren). */
function cellSpans(tagName: string, attribs: sanitizeHtml.Attributes): sanitizeHtml.Tag {
  const clean: sanitizeHtml.Attributes = { ...attribs };
  for (const name of ["colspan", "rowspan"]) {
    if (clean[name] !== undefined && !/^\d{1,3}$/.test(clean[name])) delete clean[name];
  }
  return { tagName, attribs: clean };
}

const SYSTEM_SPAN_TYPES = new Set(["sd-signature", "sd-signature-end", "sd-logo"]);

/** Kennung eines Benutzers in einer Erwähnung (cuid). */
const MENTION_ID = /^[a-z0-9]{8,40}$/;

/**
 * Erwähnung („@Name“) aus dem Editor: `<span data-type="mention" data-id="…" data-label="…">@Name</span>`. Nur mit
 * `mentions: true` bleibt sie als Erwähnung erhalten (interne Notizen) – mit gültiger Kennung und ohne weitere Attribute.
 * Sonst bleibt nur der Text („@Name“): Öffentliche Antworten, Weiterleitungen und E-Mails kennen keine Erwähnungen.
 */
function mentionSpan(allow: boolean) {
  return (tagName: string, attribs: sanitizeHtml.Attributes): sanitizeHtml.Tag => {
    const id = attribs["data-id"] ?? "";
    if (allow && attribs["data-type"] === "mention" && MENTION_ID.test(id)) {
      const label = (attribs["data-label"] ?? "").replace(/\s+/g, " ").trim().slice(0, 120);
      return { tagName, attribs: { "data-type": "mention", "data-id": id, ...(label ? { "data-label": label } : {}) } };
    }
    // Markierungen des Systems in ausgehenden E-Mails: Anfang/Ende der Signatur und die Stelle des Logos. Sie tragen
    // keinen Inhalt und keine weiteren Attribute; erst der Versand macht daraus die gestaltete Signatur.
    if (SYSTEM_SPAN_TYPES.has(attribs["data-type"] ?? "")) return { tagName, attribs: { "data-type": attribs["data-type"]! } };
    return { tagName, attribs: {} };
  };
}

const richTextOptions: sanitizeHtml.IOptions = {
  allowedTags: [...RICH_TEXT_TAGS, "img"],
  allowedAttributes: { a: ["href", "title", "rel", "target"], th: ["colspan", "rowspan"], td: ["colspan", "rowspan"], img: ["src", "alt"], span: ["data-type", "data-id", "data-label"] },
  allowedSchemes: ["http", "https", "mailto", "tel"],
  allowedSchemesAppliedToAttributes: ["href"],
  allowProtocolRelative: false,
  disallowedTagsMode: "discard",
  transformTags: {
    // Links öffnen immer in neuem Tab und geben keinen Referrer/Opener weiter.
    a: (tagName, attribs) => ({ tagName, attribs: { ...attribs, rel: "noopener noreferrer nofollow", target: "_blank" } }),
    td: cellSpans,
    th: cellSpans,
    span: mentionSpan(false),
  },
  // Bilder nur als eingebettete Anhänge des Systems (siehe INLINE_ATTACHMENT_SRC); alles andere entfällt.
  exclusiveFilter: (frame) => frame.tag === "img" && !INLINE_ATTACHMENT_SRC.test(frame.attribs.src ?? ""),
};

/**
 * Bereinigt vom Editor stammendes HTML. Erlaubt ist nur einfache Textformatierung;
 * Skripte, Styles, Event-Handler, fremde Protokolle und entfernte Bilder entfallen.
 * `mentions`: Erwähnungen behalten (nur interne Notizen von Mitarbeitern) – sonst bleibt von ihnen nur der Text.
 */
export function sanitizeRichText(html: string, options: { mentions?: boolean } = {}): string {
  if (!options.mentions) return sanitize(html, richTextOptions);
  return sanitize(html, { ...richTextOptions, transformTags: { ...richTextOptions.transformTags, span: mentionSpan(true) } });
}

/** Kennungen der in bereinigtem HTML erwähnten Benutzer (in Reihenfolge, ohne Doppelte). */
export function mentionedUserIds(html: string): string[] {
  const ids: string[] = [];
  const parser = new Parser(
    {
      onopentag(name, attribs) {
        if (name === "span" && attribs["data-type"] === "mention" && MENTION_ID.test(attribs["data-id"] ?? "") && !ids.includes(attribs["data-id"]!)) ids.push(attribs["data-id"]!);
      },
    },
    { decodeEntities: true },
  );
  parser.write(html);
  parser.end();
  return ids;
}

/** Elemente, deren Inhalt in E-Mails nie als Text übernommen wird (Kopfbereich, Skripte, eingebettete Dokumente). */
const EMAIL_NON_TEXT_TAGS = ["head", "title", "style", "script", "noscript", "template", "textarea", "option", "select", "iframe", "frame", "frameset", "object", "embed", "applet", "svg", "math", "audio", "video", "canvas", "map", "xml"];

/** Linkziele in E-Mails: nur absolute Adressen mit erlaubtem Protokoll. */
const ABSOLUTE_LINK = /^(?:https?:\/\/[^\s/]|mailto:|tel:)/i;

function altText(attribs: sanitizeHtml.Attributes): string {
  return (attribs.alt ?? "").replace(/\s+/g, " ").trim().slice(0, 200);
}

/** Ersatz für ein nicht übernommenes Bild: sein Alternativtext – oder nichts (typisch für Zählpixel und Layoutbilder). */
function imagePlaceholder(attribs: sanitizeHtml.Attributes): sanitizeHtml.Tag {
  const alt = altText(attribs);
  return alt ? { tagName: "span", attribs: {}, text: `[Bild: ${alt}]` } : { tagName: "sd-removed", attribs: {} };
}

/** Content-ID eines eingebetteten Bildes in Vergleichsform (ohne spitze Klammern, Kleinbuchstaben). */
export function normalizeContentId(value: string): string {
  let id = value.trim();
  try {
    id = decodeURIComponent(id);
  } catch {
    // ungültige Prozentkodierung: unverändert vergleichen
  }
  return id.replace(/^<|>$/g, "").trim().toLowerCase();
}

/**
 * Bereinigt HTML aus einer eingegangenen E-Mail (nicht vertrauenswürdig):
 *  - nur die Positivliste der Textformatierung bleibt; Skripte, Styles, Formulare, Rahmen, Event-Handler und
 *    sämtliche `style`-Attribute (Verstecken oder Überlagern von Inhalten) entfallen;
 *  - es werden keine entfernten Ressourcen geladen: Bilder mit fremder Adresse (auch Zählpixel) werden entfernt
 *    und – falls vorhanden – durch ihren Alternativtext ersetzt;
 *  - eingebettete Bilder (`cid:`) werden nur übernommen, wenn `resolveCid` dafür die Adresse eines gespeicherten
 *    Anhangs liefert;
 *  - Links behalten ihr Ziel nur, wenn es absolut ist (http, https, mailto, tel). Relative Adressen – in einer
 *    E-Mail ohnehin sinnlos – würden in der Oberfläche auf Seiten und Schnittstellen des ServiceDesk selbst zeigen.
 */
export function sanitizeEmailHtml(html: string, options: { resolveCid?: (contentId: string) => string | null } = {}): string {
  return sanitize(html, {
    ...richTextOptions,
    nonTextTags: EMAIL_NON_TEXT_TAGS,
    // `frame.tag` ist der ursprüngliche Elementname: Ein durch seinen Alternativtext ersetztes Bild hat kein `src`
    // mehr und bleibt als Text erhalten; ein Bild mit `src` muss ein eingebetteter Anhang des Systems sein.
    exclusiveFilter: (frame) => frame.tag === "img" && frame.attribs.src !== undefined && !INLINE_ATTACHMENT_SRC.test(frame.attribs.src),
    transformTags: {
      ...richTextOptions.transformTags,
      a: (tagName, attribs): sanitizeHtml.Tag => {
        const next: sanitizeHtml.Attributes = { ...attribs, rel: "noopener noreferrer nofollow", target: "_blank" };
        const href = (attribs.href ?? "").trim();
        if (ABSOLUTE_LINK.test(href)) next.href = href;
        else delete next.href;
        return { tagName, attribs: next };
      },
      img: (_tagName, attribs): sanitizeHtml.Tag => {
        const src = (attribs.src ?? "").trim();
        const cid = /^cid:/i.test(src) ? normalizeContentId(src.slice(4)) : null;
        const resolved = cid ? (options.resolveCid?.(cid) ?? null) : null;
        if (resolved && INLINE_ATTACHMENT_SRC.test(resolved)) return { tagName: "img", attribs: { src: resolved, alt: altText(attribs) } };
        return imagePlaceholder(attribs);
      },
    },
  });
}

/** Ersetzt eingebettete Bilder durch ihren Alternativtext – für ausgehende E-Mails, in denen interne Adressen nicht funktionieren. */
export function replaceInlineImages(html: string): string {
  return sanitize(html, {
    ...richTextOptions,
    exclusiveFilter: undefined,
    transformTags: {
      ...richTextOptions.transformTags,
      img: (_tagName, attribs) => imagePlaceholder(attribs),
    },
  });
}

/**
 * HTML einer Nachricht für das Kundenportal: Eingebettete Bilder bleiben nur, wenn ihr Anhang zu den für den Kunden
 * sichtbaren Anhängen gehört (`visibleAttachmentIds`); ihre Adresse zeigt dann auf die Anhang-Route des Portals.
 * Alle anderen Bilder werden durch ihren Alternativtext ersetzt – eine Adresse der Mitarbeiter-API erscheint nie.
 */
export function portalMessageHtml(html: string, visibleAttachmentIds: ReadonlySet<string>): string {
  return sanitize(html, {
    ...richTextOptions,
    allowedAttributes: { ...richTextOptions.allowedAttributes, img: ["src", "alt"] },
    exclusiveFilter: undefined,
    transformTags: {
      ...richTextOptions.transformTags,
      img: (_tagName, attribs): sanitizeHtml.Tag => {
        const match = /^\/api\/v1\/attachments\/([A-Za-z0-9_-]{1,64})\?inline=1$/.exec(attribs.src ?? "");
        if (match && visibleAttachmentIds.has(match[1]!)) return { tagName: "img", attribs: { src: `/api/portal/attachments/${match[1]}?inline=1`, alt: altText(attribs) } };
        return imagePlaceholder(attribs);
      },
    },
  });
}

export function escapeHtml(text: string): string {
  return text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&#39;");
}

/** Wandelt HTML in lesbaren Klartext um (für Suche, Vorschau und spätere KI-Verarbeitung). */
export function htmlToText(html: string): string {
  const withBreaks = flattenIfTooDeep(html)
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<\/(p|div|li|pre|blockquote|h[1-6]|tr)>/gi, "\n")
    .replace(/<li[^>]*>/gi, "• ")
    .replace(/<\/(td|th)>/gi, "\t");
  const stripped = sanitizeHtml(withBreaks, { allowedTags: [], allowedAttributes: {} });
  return stripControlChars(stripped)
    .replace(/&(amp|lt|gt|quot|#39|nbsp);/g, (m) => ENTITIES[m] ?? m)
    // Leerraum am Zeilenende zeilenweise entfernen – bewusst ohne Regex über Zeilengrenzen,
    // das bei langen Leerzeichenfolgen quadratische Laufzeit hätte.
    .split("\n")
    .map((line) => line.trimEnd())
    .join("\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

/** Wandelt Klartext in sicheres HTML um (Absätze und Zeilenumbrüche bleiben erhalten). */
export function textToHtml(text: string): string {
  const escaped = text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
  return escaped
    .split(/\n{2,}/)
    .map((p) => `<p>${p.replace(/\n/g, "<br>")}</p>`)
    .join("");
}

export function isEmptyHtml(html: string): boolean {
  return htmlToText(html).length === 0;
}
