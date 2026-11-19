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

// ───────────────────────────── Textfarben aus E-Mails ─────────────────────────────

/**
 * Farbgruppen für farbigen Text und Markierungen aus E-Mails (Kunden antworten gern farbig im zitierten Text). Das
 * `style`-Attribut selbst wird nie übernommen: Aus der Farbe wird eine dieser Gruppen (`data-color`,
 * `data-highlight`), die Oberfläche zeichnet sie in Tönen, die im hellen wie im dunklen Design lesbar sind.
 */
export const MAIL_COLORS = ["red", "orange", "yellow", "green", "teal", "blue", "purple", "pink"] as const;
export type MailColor = (typeof MAIL_COLORS)[number];

const NAMED_COLORS: Record<string, string> = {
  red: "#ff0000", darkred: "#8b0000", crimson: "#dc143c", firebrick: "#b22222", maroon: "#800000", tomato: "#ff6347", orangered: "#ff4500",
  orange: "#ffa500", darkorange: "#ff8c00", brown: "#a52a2a", chocolate: "#d2691e", gold: "#ffd700", yellow: "#ffff00", olive: "#808000",
  green: "#008000", darkgreen: "#006400", lime: "#00ff00", limegreen: "#32cd32", forestgreen: "#228b22", seagreen: "#2e8b57",
  teal: "#008080", darkcyan: "#008b8b", cyan: "#00ffff", aqua: "#00ffff", turquoise: "#40e0d0",
  blue: "#0000ff", darkblue: "#00008b", navy: "#000080", mediumblue: "#0000cd", royalblue: "#4169e1", dodgerblue: "#1e90ff", steelblue: "#4682b4",
  purple: "#800080", indigo: "#4b0082", darkviolet: "#9400d3", blueviolet: "#8a2be2", violet: "#ee82ee",
  magenta: "#ff00ff", fuchsia: "#ff00ff", deeppink: "#ff1493", hotpink: "#ff69b4", pink: "#ffc0cb",
};

function parseRgb(value: string): [number, number, number] | null {
  const v = value.trim().toLowerCase().replace(/\s*!important$/, "");
  const hex = /^#([0-9a-f]{3}|[0-9a-f]{6})$/.exec(NAMED_COLORS[v] ?? v)?.[1];
  if (hex) {
    const full = hex.length === 3 ? [...hex].map((c) => c + c).join("") : hex;
    return [parseInt(full.slice(0, 2), 16), parseInt(full.slice(2, 4), 16), parseInt(full.slice(4, 6), 16)];
  }
  const rgb = /^rgba?\(\s*(\d{1,3})\s*[, ]\s*(\d{1,3})\s*[, ]\s*(\d{1,3})\s*(?:[,/]\s*[\d.]+%?\s*)?\)$/.exec(v);
  if (rgb) {
    const parts = [Number(rgb[1]), Number(rgb[2]), Number(rgb[3])] as [number, number, number];
    return parts.every((n) => n <= 255) ? parts : null;
  }
  return null;
}

/**
 * Farbgruppe einer CSS-Farbe; `null` für Schwarz, Weiß und Grautöne (die übliche Textfarbe eines Mailprogramms ist
 * keine Hervorhebung) sowie für alles, was keine einfache Farbangabe ist.
 */
export function mailColorOf(value: string | undefined, kind: "text" | "highlight" = "text"): MailColor | null {
  if (!value || value.length > 40) return null;
  const rgb = parseRgb(value);
  if (!rgb) return null;
  const [r, g, b] = rgb.map((n) => n / 255) as [number, number, number];
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  const lightness = (max + min) / 2;
  const delta = max - min;
  const saturation = delta === 0 ? 0 : delta / (1 - Math.abs(2 * lightness - 1));
  // Text: fast schwarze und fast weiße Töne sind normale Schrift. Markierung: nur helle, deutlich farbige Flächen.
  if (saturation < 0.25 || delta < 0.12) return null;
  if (kind === "text" ? lightness < 0.1 || lightness > 0.9 : lightness < 0.35) return null;
  let hue = max === r ? ((g - b) / delta) % 6 : max === g ? (b - r) / delta + 2 : (r - g) / delta + 4;
  hue = (hue * 60 + 360) % 360;
  if (hue < 15 || hue >= 345) return "red";
  if (hue < 45) return "orange";
  if (hue < 70) return "yellow";
  if (hue < 165) return "green";
  if (hue < 200) return "teal";
  if (hue < 255) return "blue";
  if (hue < 290) return "purple";
  return "pink";
}

/** Wert einer CSS-Eigenschaft aus einem `style`-Attribut (die letzte Angabe gilt). */
function styleValue(style: string | undefined, property: "color" | "background-color" | "background"): string | undefined {
  if (!style || style.length > 4000) return undefined;
  let found: string | undefined;
  for (const declaration of style.split(";")) {
    const colon = declaration.indexOf(":");
    if (colon > 0 && declaration.slice(0, colon).trim().toLowerCase() === property) found = declaration.slice(colon + 1).trim();
  }
  return found;
}

/** Elemente, deren Textfarbe übernommen wird (Links behalten immer die Linkfarbe). */
const COLOR_TAGS = ["span", "font", "p", "div", "li", "td", "th", "b", "strong", "i", "em", "u", "s", "h1", "h2", "h3", "h4"];
/** Markierungen (Textmarker) nur an Textauszeichnungen – Hintergründe von Absätzen und Zellen sind Layout. */
const HIGHLIGHT_TAGS = new Set(["span", "font", "b", "strong", "i", "em", "u", "mark"]);
const COLOR_VALUES = [...MAIL_COLORS];

/** Farbangaben eines Elements aus einer E-Mail als Farbgruppen; die ursprünglichen Attribute bleiben nie erhalten. */
function colorMarks(tagName: string, attribs: sanitizeHtml.Attributes): sanitizeHtml.Attributes {
  const marks: sanitizeHtml.Attributes = {};
  const color = mailColorOf(styleValue(attribs.style, "color") ?? (tagName === "font" ? attribs.color : undefined));
  if (color) marks["data-color"] = color;
  if (HIGHLIGHT_TAGS.has(tagName)) {
    const highlight = mailColorOf(styleValue(attribs.style, "background-color") ?? styleValue(attribs.style, "background"), "highlight");
    if (highlight) marks["data-highlight"] = highlight;
  }
  return marks;
}

/** Bereits gesetzte, gültige Farbgruppen eines Elements (für die erneute Bereinigung gespeicherter Inhalte). */
function keptColorMarks(attribs: sanitizeHtml.Attributes): sanitizeHtml.Attributes {
  const marks: sanitizeHtml.Attributes = {};
  if ((COLOR_VALUES as string[]).includes(attribs["data-color"] ?? "")) marks["data-color"] = attribs["data-color"]!;
  if ((COLOR_VALUES as string[]).includes(attribs["data-highlight"] ?? "")) marks["data-highlight"] = attribs["data-highlight"]!;
  return marks;
}

const SYSTEM_SPAN_TYPES = new Set(["sd-signature", "sd-signature-end", "sd-logo", "sd-brand"]);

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
    return { tagName, attribs: keptColorMarks(attribs) };
  };
}

const richTextOptions: sanitizeHtml.IOptions = {
  allowedTags: [...RICH_TEXT_TAGS, "img"],
  allowedAttributes: {
    // Farbgruppen aus E-Mails (siehe MAIL_COLORS) – nie ein `style`; die Werte prüft die Umwandlung „*“ unten.
    "*": ["data-color", "data-highlight"],
    a: ["href", "title", "rel", "target"],
    th: ["colspan", "rowspan"],
    td: ["colspan", "rowspan"],
    img: ["src", "alt"],
    span: ["data-type", "data-id", "data-label"],
  },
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
    // Läuft nach der Umwandlung des einzelnen Elements: Farbgruppen nur mit einem der festen Werte.
    "*": (tagName, attribs) => {
      if (attribs["data-color"] === undefined && attribs["data-highlight"] === undefined) return { tagName, attribs };
      const { "data-color": _color, "data-highlight": _highlight, ...rest } = attribs;
      return { tagName, attribs: { ...rest, ...keptColorMarks(attribs) } };
    },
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
 * Farbiger Text in E-Mails: Vor der üblichen Behandlung des Elements wird seine Farbe als Farbgruppe gemerkt.
 * `<font color>` (ältere Mailprogramme) wird zu einem `span`.
 */
const emailColorTransforms: Record<string, (tagName: string, attribs: sanitizeHtml.Attributes) => sanitizeHtml.Tag> = Object.fromEntries(
  [...COLOR_TAGS, "mark"].map((tag) => [
    tag,
    (tagName: string, attribs: sanitizeHtml.Attributes): sanitizeHtml.Tag => {
      const marks = colorMarks(tagName, attribs);
      const name = tagName === "font" || tagName === "mark" ? "span" : tagName;
      if (name === "span") return { tagName: name, attribs: { ...mentionSpan(false)(name, { ...attribs, "data-color": "", "data-highlight": "" }).attribs, ...marks } };
      if (name === "td" || name === "th") return { tagName: name, attribs: { ...cellSpans(name, attribs).attribs, ...marks } };
      return { tagName: name, attribs: marks };
    },
  ]),
);

/**
 * Bereinigt HTML aus einer eingegangenen E-Mail (nicht vertrauenswürdig):
 *  - nur die Positivliste der Textformatierung bleibt; Skripte, Styles, Formulare, Rahmen, Event-Handler und
 *    sämtliche `style`-Attribute (Verstecken oder Überlagern von Inhalten) entfallen – von farbigem Text und
 *    Textmarker-Markierungen bleibt nur die Farbgruppe (`data-color`, `data-highlight`, siehe MAIL_COLORS);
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
      ...emailColorTransforms,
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
