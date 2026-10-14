import { Parser } from "htmlparser2";

/**
 * Logo-Dateien und ihre Fundstellen auf einer Website – reine Funktionen ohne Netzwerk (unit-getestet).
 */

/** Höchstgröße einer Logodatei – beim Abruf wie beim Hochladen. */
export const MAX_LOGO_BYTES = 256 * 1024;
/** Höchstgröße der gelesenen Startseite; Logos stehen im `<head>`, der Rest wird nicht gebraucht. */
export const MAX_HTML_BYTES = 512 * 1024;
/** Ab dieser Kantenlänge gilt ein Logo als gut genug, um die Suche zu beenden. */
export const GOOD_LOGO_PX = 64;
/** Kleinere Bilder (Zählpixel, Platzhalter) werden nicht übernommen. */
export const MIN_LOGO_PX = 16;

export type LogoMime = "image/png" | "image/jpeg" | "image/gif" | "image/webp" | "image/x-icon";
export type SniffedImage = { mime: LogoMime; width: number; height: number };

export const LOGO_MIME_LABEL: Record<LogoMime, string> = { "image/png": "PNG", "image/jpeg": "JPEG", "image/gif": "GIF", "image/webp": "WebP", "image/x-icon": "ICO" };

/**
 * Erkennt das Bildformat ausschließlich am Inhalt (Magic Bytes) und liest die Abmessungen. Zulässig sind PNG, JPEG,
 * GIF, WebP und ICO. SVG und alles andere wird abgelehnt (`null`) – SVG kann Skripte enthalten; die Angabe des
 * Servers (Content-Type) zählt nie.
 */
export function sniffImage(data: Buffer): SniffedImage | null {
  if (data.length < 12) return null;
  // PNG: Signatur, danach IHDR mit Breite und Höhe
  if (data.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) {
    if (data.length < 24 || data.toString("latin1", 12, 16) !== "IHDR") return null;
    return sized("image/png", data.readUInt32BE(16), data.readUInt32BE(20));
  }
  // GIF87a / GIF89a: logische Bildschirmgröße (Little Endian)
  const head = data.toString("latin1", 0, 6);
  if (head === "GIF87a" || head === "GIF89a") return sized("image/gif", data.readUInt16LE(6), data.readUInt16LE(8));
  // JPEG: SOI, Abmessungen aus dem ersten SOF-Segment
  if (data[0] === 0xff && data[1] === 0xd8 && data[2] === 0xff) {
    const size = jpegSize(data);
    return size ? sized("image/jpeg", size.width, size.height) : null;
  }
  // WebP: RIFF-Container mit Kennung „WEBP“
  if (data.toString("latin1", 0, 4) === "RIFF" && data.toString("latin1", 8, 12) === "WEBP") {
    const size = webpSize(data);
    return size ? sized("image/webp", size.width, size.height) : null;
  }
  // ICO: reserviert 0, Typ 1, mindestens ein Bild; Größe des größten Eintrags (0 bedeutet 256)
  if (data.readUInt16LE(0) === 0 && data.readUInt16LE(2) === 1) {
    const count = data.readUInt16LE(4);
    if (count === 0 || count > 64 || data.length < 6 + count * 16) return null;
    let width = 0;
    let height = 0;
    for (let i = 0; i < count; i++) {
      const entry = 6 + i * 16;
      const w = data[entry] || 256;
      const h = data[entry + 1] || 256;
      const offset = data.readUInt32LE(entry + 12);
      const bytes = data.readUInt32LE(entry + 8);
      if (bytes === 0 || offset + bytes > data.length) return null;
      if (w * h > width * height) {
        width = w;
        height = h;
      }
    }
    return sized("image/x-icon", width, height);
  }
  return null;
}

function sized(mime: LogoMime, width: number, height: number): SniffedImage | null {
  if (!Number.isFinite(width) || !Number.isFinite(height) || width < 1 || height < 1 || width > 20_000 || height > 20_000) return null;
  return { mime, width, height };
}

function jpegSize(data: Buffer): { width: number; height: number } | null {
  let offset = 2;
  while (offset + 9 < data.length) {
    if (data[offset] !== 0xff) return null;
    const marker = data[offset + 1]!;
    if (marker === 0xff) {
      offset++;
      continue;
    }
    if (marker === 0xd8 || marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) {
      offset += 2;
      continue;
    }
    const length = data.readUInt16BE(offset + 2);
    if (length < 2) return null;
    // SOF0–SOF15 außer DHT (C4), JPG (C8), DAC (CC)
    if (marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc) {
      return { height: data.readUInt16BE(offset + 5), width: data.readUInt16BE(offset + 7) };
    }
    offset += 2 + length;
  }
  return null;
}

function webpSize(data: Buffer): { width: number; height: number } | null {
  if (data.length < 30) return null;
  const chunk = data.toString("latin1", 12, 16);
  if (chunk === "VP8 ") return { width: data.readUInt16LE(26) & 0x3fff, height: data.readUInt16LE(28) & 0x3fff };
  if (chunk === "VP8L") {
    if (data[20] !== 0x2f) return null;
    const bits = data.readUInt32LE(21);
    return { width: (bits & 0x3fff) + 1, height: ((bits >> 14) & 0x3fff) + 1 };
  }
  if (chunk === "VP8X") return { width: data.readUIntLE(24, 3) + 1, height: data.readUIntLE(27, 3) + 1 };
  return null;
}

/** Zulässig als Logo: erkanntes Format und mindestens `MIN_LOGO_PX` Kantenlänge. */
export function acceptableLogo(image: SniffedImage | null): image is SniffedImage {
  return image !== null && Math.min(image.width, image.height) >= MIN_LOGO_PX;
}

// ───────────── Fundstellen auf der Startseite ─────────────

export type LogoCandidate = {
  url: URL;
  kind: "apple-touch-icon" | "icon" | "og:image" | "favicon.ico";
  /** Größte Angabe aus `sizes` (0 = unbekannt). */
  declaredSize: number;
  score: number;
};

function largestSize(sizes: string | undefined): number {
  if (!sizes) return 0;
  return Math.max(0, ...sizes.split(/\s+/).map((s) => /^(\d{1,4})x(\d{1,4})$/i.exec(s)).map((m) => (m ? Math.min(Number(m[1]), Number(m[2])) : 0)));
}

const looksLikeSvg = (href: string, type: string | undefined) => /svg/i.test(type ?? "") || /\.svgz?(?:$|[?#])/i.test(href);

/**
 * Liest die Startseite und liefert mögliche Logos in der Reihenfolge, in der sie versucht werden:
 * Apple-Touch-Icons (meist 180 × 180 PNG), dann Icons mit Größenangabe ab 64 px, dann übrige Icons, dann `og:image`
 * (wird nach dem Laden nur übernommen, wenn es annähernd quadratisch und klein ist), zuletzt `/favicon.ico`.
 * SVG-Icons und `data:`-Adressen werden übergangen; relative Adressen werden gegen `<base href>` bzw. die Adresse
 * der Seite aufgelöst. Nur `https:`-Adressen kommen in Frage.
 */
export function logoCandidates(html: string, pageUrl: URL): LogoCandidate[] {
  let base = pageUrl;
  const raw: { href: string; kind: LogoCandidate["kind"]; declaredSize: number; type?: string }[] = [];
  let ogImage: string | null = null;
  const parser = new Parser(
    {
      onopentag(name, attribs) {
        if (name === "base" && attribs.href && base === pageUrl) {
          try {
            base = new URL(attribs.href, pageUrl);
          } catch {
            // ungültige Basisadresse: ignorieren
          }
        }
        if (name === "link" && attribs.href && attribs.rel) {
          const rel = attribs.rel.toLowerCase().split(/\s+/);
          const kind = rel.includes("apple-touch-icon") || rel.includes("apple-touch-icon-precomposed") ? "apple-touch-icon" : rel.includes("icon") ? "icon" : null;
          if (kind) raw.push({ href: attribs.href, kind, declaredSize: largestSize(attribs.sizes), type: attribs.type });
        }
        if (name === "meta" && !ogImage && (attribs.property ?? attribs.name ?? "").toLowerCase() === "og:image" && attribs.content) ogImage = attribs.content;
      },
    },
    { decodeEntities: true, lowerCaseTags: true, lowerCaseAttributeNames: true },
  );
  parser.write(html);
  parser.end();

  const result: LogoCandidate[] = [];
  const seen = new Set<string>();
  const add = (href: string, kind: LogoCandidate["kind"], declaredSize: number, score: number, relativeTo: URL = base) => {
    let url: URL;
    try {
      url = new URL(href.trim(), relativeTo);
    } catch {
      return;
    }
    if (url.protocol !== "https:") return;
    url.hash = "";
    if (seen.has(url.href)) return;
    seen.add(url.href);
    result.push({ url, kind, declaredSize, score });
  };
  for (const c of raw) {
    if (c.href.trim().toLowerCase().startsWith("data:") || looksLikeSvg(c.href, c.type)) continue;
    const isPng = /png/i.test(c.type ?? "") || /\.png(?:$|[?#])/i.test(c.href);
    const score =
      c.kind === "apple-touch-icon"
        ? 3000 + (c.declaredSize || 180)
        : c.declaredSize >= GOOD_LOGO_PX
          ? 2000 + c.declaredSize + (isPng ? 1 : 0)
          : 1000 + c.declaredSize + (isPng ? 1 : 0);
    add(c.href, c.kind, c.declaredSize, score);
  }
  if (ogImage && !looksLikeSvg(ogImage, undefined)) add(ogImage, "og:image", 0, 500);
  // Das Favicon liegt per Konvention im Wurzelverzeichnis der Seite selbst – unabhängig von `<base href>`.
  add("/favicon.ico", "favicon.ico", 0, 100, pageUrl);
  // Stabil sortieren: bei gleicher Wertung gilt die Reihenfolge im Dokument.
  return result.map((c, i) => ({ c, i })).sort((a, b) => b.c.score - a.c.score || a.i - b.i).map(({ c }) => c);
}

/** `og:image` ist meist ein großes Vorschaubild für soziale Netzwerke – nur annähernd quadratische, kleine Bilder taugen als Logo. */
export function acceptableOgImage(image: SniffedImage): boolean {
  const ratio = image.width / image.height;
  return ratio >= 0.8 && ratio <= 1.25 && Math.max(image.width, image.height) <= 1024;
}
