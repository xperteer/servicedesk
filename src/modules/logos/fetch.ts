import { isPublicMailDomain } from "@/modules/mail/addresses";
import { acceptableLogo, acceptableOgImage, GOOD_LOGO_PX, logoCandidates, MAX_HTML_BYTES, MAX_LOGO_BYTES, sniffImage, type LogoCandidate, type SniffedImage } from "./image";
import { LogoFetchError, safeGet, validateFetchUrl, type FetchOptions } from "./net";

/**
 * Logosuche auf der Website eines Kunden: ausschließlich `https://<domain>` selbst (Startseite, dort verlinkte Icons,
 * `/favicon.ico`) – nie über Dienste Dritter, damit Kundendomains niemandem sonst bekannt werden.
 */

/** Gesamtfrist je Domain (Startseite, Weiterleitungen und alle Bildabrufe zusammen). */
export const LOGO_FETCH_TIMEOUT_MS = 5_000;
/** Höchstens so viele Bilddateien werden je Domain geladen. */
const MAX_IMAGE_ATTEMPTS = 6;
/** Höchstens so viele Domains eines Kunden werden je Suche versucht. */
const MAX_DOMAINS = 3;

export type FoundLogo = { data: Buffer; image: SniffedImage; sourceUrl: string; domain: string };
export type LogoSearchOptions = FetchOptions & { timeoutMs?: number };

/** Domains eines Kunden, die für die Logosuche in Frage kommen: keine Freemail-Anbieter, nur gültige Namen. */
export function logoDomains(domains: readonly string[]): string[] {
  const result: string[] = [];
  for (const raw of domains) {
    const domain = raw.trim().toLowerCase();
    if (!domain || isPublicMailDomain(domain) || result.includes(domain)) continue;
    try {
      validateFetchUrl(`https://${domain}/`);
    } catch {
      continue;
    }
    result.push(domain);
  }
  return result;
}

function decodeHtml(body: Buffer, contentType: string | null): string {
  const charset = /charset=["']?([\w-]+)/i.exec(contentType ?? "")?.[1]?.toLowerCase();
  try {
    return new TextDecoder(charset && charset !== "utf8" ? charset : "utf-8").decode(body);
  } catch {
    return body.toString("latin1");
  }
}

/** Sucht das Logo einer einzelnen Domain. Wirft `LogoFetchError` mit deutschem Grund, wenn keines gefunden wurde. */
export async function findLogoForDomain(domain: string, options: LogoSearchOptions = {}): Promise<FoundLogo> {
  const deadline = Date.now() + (options.timeoutMs ?? LOGO_FETCH_TIMEOUT_MS);
  const home = validateFetchUrl(`https://${domain}/`);
  let candidates: LogoCandidate[];
  let homeError: string | null = null;
  try {
    const page = await safeGet(home, { maxBytes: MAX_HTML_BYTES, truncate: true, deadline, accept: "text/html,application/xhtml+xml;q=0.9,*/*;q=0.5" }, options);
    candidates = logoCandidates(decodeHtml(page.body, page.contentType), page.url);
    // Leitete die Startseite auf eine andere Domain um, kommt das Favicon der ursprünglichen Domain zusätzlich in Frage.
    const own = new URL("/favicon.ico", home);
    if (!candidates.some((c) => c.url.href === own.href)) candidates.push({ url: own, kind: "favicon.ico", declaredSize: 0, score: 0 });
  } catch (err) {
    if (!(err instanceof LogoFetchError)) throw err;
    homeError = err.message;
    // Ohne lesbare Startseite bleibt das Favicon; ist schon die Domain nicht erreichbar, lohnt kein weiterer Versuch.
    if (/nicht auflösbar|nicht öffentliche Adresse|Zeitüberschreitung/.test(err.message)) throw err;
    candidates = [{ url: new URL("/favicon.ico", home), kind: "favicon.ico", declaredSize: 0, score: 0 }];
  }

  let best: FoundLogo | null = null;
  let attempts = 0;
  // Gemeldet wird der Grund des am höchsten bewerteten Kandidaten – meist aussagekräftiger als ein fehlendes Favicon.
  let firstError: string | null = null;
  for (const candidate of candidates) {
    if (attempts >= MAX_IMAGE_ATTEMPTS || Date.now() >= deadline) break;
    attempts++;
    try {
      const file = await safeGet(candidate.url, { maxBytes: MAX_LOGO_BYTES, deadline, accept: "image/png,image/webp,image/jpeg,image/gif,image/x-icon,image/vnd.microsoft.icon;q=0.9,*/*;q=0.1" }, options);
      // Maßgeblich ist allein der Inhalt (Magic Bytes) – nicht Content-Type oder Dateiendung.
      const image = sniffImage(file.body);
      if (!acceptableLogo(image)) {
        firstError ??= image ? "Das gefundene Bild ist zu klein." : "Die gefundene Datei ist kein unterstütztes Rasterbild (PNG, JPEG, GIF, WebP, ICO).";
        continue;
      }
      if (candidate.kind === "og:image" && !acceptableOgImage(image)) {
        firstError ??= "Das Vorschaubild der Website ist kein Logo (nicht quadratisch oder zu groß).";
        continue;
      }
      const found: FoundLogo = { data: file.body, image, sourceUrl: file.url.href, domain };
      if (Math.min(image.width, image.height) >= GOOD_LOGO_PX) return found;
      if (!best || image.width * image.height > best.image.width * best.image.height) best = found;
    } catch (err) {
      if (!(err instanceof LogoFetchError)) throw err;
      firstError ??= err.message;
      if (/Zeitüberschreitung/.test(err.message)) break;
    }
  }
  if (best) return best;
  throw new LogoFetchError(homeError ? `${homeError} ${firstError ?? ""}`.trim() : `Auf ${domain} wurde kein geeignetes Logo gefunden${firstError ? ` (${firstError.replace(/\.$/, "")})` : ""}.`);
}

/**
 * Sucht das Logo eines Kunden über seine Domains (in der hinterlegten Reihenfolge, höchstens drei). Liefert das
 * erste gefundene Logo; sonst `LogoFetchError` mit dem Grund für die erste Domain.
 */
export async function findLogo(domains: readonly string[], options: LogoSearchOptions = {}): Promise<FoundLogo> {
  const usable = logoDomains(domains).slice(0, MAX_DOMAINS);
  if (usable.length === 0) {
    throw new LogoFetchError(domains.length ? "Keine geeignete Domain: Freemail-Adressen gehören keinem Kunden." : "Beim Kunden ist keine E-Mail-Domain hinterlegt.");
  }
  let firstError: string | null = null;
  for (const domain of usable) {
    try {
      return await findLogoForDomain(domain, options);
    } catch (err) {
      if (!(err instanceof LogoFetchError)) throw err;
      firstError ??= err.message;
    }
  }
  throw new LogoFetchError(firstError ?? "Kein Logo gefunden.");
}
