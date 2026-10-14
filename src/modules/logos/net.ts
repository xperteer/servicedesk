import { lookup as dnsLookup } from "node:dns/promises";
import type { IncomingMessage } from "node:http";
import https from "node:https";
import { isIP, type LookupFunction } from "node:net";
import { createBrotliDecompress, createGunzip, createInflate } from "node:zlib";

/**
 * Abruf fremder Websites für die Logosuche – geschützt gegen Server-Side Request Forgery (SSRF).
 *
 * Die Domain stammt letztlich aus nicht vertrauenswürdigen Daten (Absender eingehender E-Mails, von Mitarbeitern
 * gepflegte Kundendomains). Deshalb gilt für jede Anfrage, auch für jede Weiterleitung:
 *  - nur `https:` auf Port 443, keine Zugangsdaten in der Adresse, keine IP-Adressen als Host;
 *  - der Name wird hier aufgelöst, und es werden ausschließlich öffentliche Adressen akzeptiert (keine privaten,
 *    Loopback-, Link-Local-, CGNAT-, Multicast- oder reservierten Bereiche, auch nicht als IPv4-in-IPv6);
 *  - die Verbindung geht genau an die geprüfte Adresse (eigene `lookup`-Funktion für den Socket) – ein zweites
 *    Auflösen mit anderem Ergebnis (DNS-Rebinding) ist damit ausgeschlossen; zusätzlich wird die tatsächliche
 *    Gegenstelle nach dem Verbindungsaufbau erneut geprüft;
 *  - höchstens 3 Weiterleitungen, gemeinsame Frist für alle Anfragen, Größenbegrenzung beim Lesen (auch nach dem
 *    Entpacken).
 * Proxy-Variablen der Umgebung werden bewusst nicht verwendet: Die Prüfung der Zieladresse muss hier stattfinden.
 */

export class LogoFetchError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "LogoFetchError";
  }
}

// ───────────── Adressprüfung ─────────────

type Range = { base: bigint; bits: number };

function parseIPv4(ip: string): bigint | null {
  const parts = ip.split(".");
  if (parts.length !== 4) return null;
  let value = 0n;
  for (const part of parts) {
    if (!/^\d{1,3}$/.test(part) || Number(part) > 255) return null;
    value = (value << 8n) | BigInt(Number(part));
  }
  return value;
}

/** IPv6 als 128-Bit-Zahl; versteht „::“ und eine IPv4-Schreibweise am Ende. Zonen (`%eth0`) gelten als ungültig. */
function parseIPv6(ip: string): bigint | null {
  if (ip.includes("%")) return null;
  let text = ip.toLowerCase();
  const tail: number[] = [];
  const dotted = /^(.*:)(\d{1,3}(?:\.\d{1,3}){3})$/.exec(text);
  if (dotted) {
    const value = parseIPv4(dotted[2]!);
    if (value === null) return null;
    tail.push(Number((value >> 16n) & 0xffffn), Number(value & 0xffffn));
    // „::ffff:“ → „::ffff“, „::“ bleibt „::“
    text = dotted[1]!.endsWith("::") ? dotted[1]! : dotted[1]!.slice(0, -1);
  }
  const halves = text.split("::");
  if (halves.length > 2) return null;
  const parse = (s: string) => (s === "" ? [] : s.split(":").map((h) => (/^[0-9a-f]{1,4}$/i.test(h) ? parseInt(h, 16) : Number.NaN)));
  const head = parse(halves[0]!);
  const rest = halves.length === 2 ? parse(halves[1]!) : [];
  const total = head.length + rest.length + tail.length;
  if ((halves.length === 1 && total !== 8) || (halves.length === 2 && total > 7)) return null;
  const groups = [...head, ...Array<number>(8 - total).fill(0), ...rest, ...tail];
  if (groups.length !== 8 || groups.some((g) => Number.isNaN(g))) return null;
  return groups.reduce((acc, g) => (acc << 16n) | BigInt(g), 0n);
}

const v4 = (cidr: string): Range => {
  const [ip, bits] = cidr.split("/");
  return { base: parseIPv4(ip!)!, bits: Number(bits) };
};
const v6 = (cidr: string): Range => {
  const [ip, bits] = cidr.split("/");
  return { base: parseIPv6(ip!)!, bits: Number(bits) };
};

/** Nicht öffentlich erreichbare bzw. reservierte IPv4-Bereiche (IANA Special-Purpose Registry). */
const BLOCKED_V4: Range[] = [
  "0.0.0.0/8", // „dieses Netz“
  "10.0.0.0/8", // privat
  "100.64.0.0/10", // CGNAT
  "127.0.0.0/8", // Loopback
  "169.254.0.0/16", // Link-Local, u. a. 169.254.169.254 (Metadatendienst von Azure, AWS, GCP)
  "172.16.0.0/12", // privat
  "192.0.0.0/24", // IETF-Protokollzuweisungen
  "192.0.2.0/24", // Dokumentation
  "192.88.99.0/24", // 6to4-Relay
  "192.168.0.0/16", // privat
  "198.18.0.0/15", // Benchmark
  "198.51.100.0/24", // Dokumentation
  "203.0.113.0/24", // Dokumentation
  "224.0.0.0/4", // Multicast
  "240.0.0.0/4", // reserviert, inkl. 255.255.255.255
].map(v4);

/** Gesperrte IPv6-Bereiche innerhalb von 2000::/3 (alles außerhalb von 2000::/3 ist ohnehin nicht global). */
const BLOCKED_V6: Range[] = [
  "2001::/23", // IETF-Protokollzuweisungen, u. a. Teredo (2001::/32)
  "2001:db8::/32", // Dokumentation
  "2002::/16", // 6to4 – kapselt beliebige IPv4-Adressen
  "3fff::/20", // Dokumentation
].map(v6);
const GLOBAL_UNICAST_V6 = v6("2000::/3");
const MAPPED_V4 = v6("::ffff:0:0/96");
const NAT64_V4 = v6("64:ff9b::/96");

function inRange(value: bigint, range: Range, width: number): boolean {
  const shift = BigInt(width - range.bits);
  return value >> shift === range.base >> shift;
}

/** true, wenn die Adresse öffentlich routbar ist und damit als Ziel der Logosuche zulässig. */
export function isPublicAddress(ip: string): boolean {
  const family = isIP(ip);
  if (family === 4) {
    const value = parseIPv4(ip);
    return value !== null && !BLOCKED_V4.some((r) => inRange(value, r, 32));
  }
  if (family === 6) {
    const value = parseIPv6(ip);
    if (value === null) return false;
    // IPv4 in IPv6 (::ffff:a.b.c.d, NAT64): maßgeblich ist die eingebettete IPv4-Adresse.
    if (inRange(value, MAPPED_V4, 128) || inRange(value, NAT64_V4, 128)) {
      const embedded = value & 0xffffffffn;
      return !BLOCKED_V4.some((r) => inRange(embedded, r, 32));
    }
    return inRange(value, GLOBAL_UNICAST_V6, 128) && !BLOCKED_V6.some((r) => inRange(value, r, 128));
  }
  return false;
}

// ───────────── Adressen ─────────────

/** Gültiger, öffentlicher DNS-Name: mindestens ein Punkt, nur Buchstaben, Ziffern, Bindestriche (IDN in Punycode). */
const HOSTNAME = /^(?=.{4,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z][a-z0-9-]{0,61}[a-z0-9]$/;

/**
 * Prüft eine Adresse, bevor sie abgerufen wird (auch jede Weiterleitung). Liefert die normalisierte URL oder wirft
 * `LogoFetchError` mit deutschem Grund.
 */
export function validateFetchUrl(raw: string | URL): URL {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new LogoFetchError("Ungültige Adresse.");
  }
  if (url.protocol !== "https:") throw new LogoFetchError("Nur HTTPS-Adressen werden abgerufen.");
  if (url.port !== "" && url.port !== "443") throw new LogoFetchError("Nur der Standard-Port 443 ist zulässig.");
  if (url.username || url.password) throw new LogoFetchError("Adressen mit Zugangsdaten werden nicht abgerufen.");
  const host = url.hostname.toLowerCase();
  if (isIP(host.replace(/^\[|\]$/g, "")) || !HOSTNAME.test(host)) throw new LogoFetchError("Nur öffentliche Domainnamen werden abgerufen.");
  url.hash = "";
  return url;
}

// ───────────── Abruf ─────────────

export type Resolver = (hostname: string) => Promise<string[]>;

export type FetchOptions = {
  /** Namensauflösung; Standard: Betriebssystem (getaddrinfo). Tests setzen eine eigene ein. */
  resolve?: Resolver;
  /** Prüfung der aufgelösten Adresse; Standard: `isPublicAddress`. Nur Tests weichen davon ab. */
  isAllowedAddress?: (ip: string) => boolean;
  /** Nur Tests: anderer Zielport (die geprüfte URL bleibt bei 443) und eigene Zertifizierungsstelle. */
  port?: number;
  ca?: string | Buffer;
  userAgent?: string;
};

const defaultResolve: Resolver = async (hostname) => (await dnsLookup(hostname, { all: true, verbatim: true })).map((a) => a.address);

export type FetchResult = { url: URL; status: number; contentType: string | null; body: Buffer; truncated: boolean };

const REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308]);
export const MAX_REDIRECTS = 3;

/**
 * GET mit Weiterleitungen (höchstens `MAX_REDIRECTS`, jede erneut geprüft). `maxBytes` begrenzt den gelesenen
 * Inhalt; `truncate: true` liefert dann den Anfang (für HTML), sonst schlägt der Abruf fehl (Bilder).
 */
export async function safeGet(raw: string | URL, limits: { maxBytes: number; truncate?: boolean; deadline: number; accept: string }, options: FetchOptions = {}): Promise<FetchResult> {
  let url = validateFetchUrl(raw);
  for (let hop = 0; ; hop++) {
    const res = await requestOnce(url, limits, options);
    if (REDIRECT_STATUSES.has(res.status)) {
      res.message.resume();
      const location = res.message.headers.location;
      if (!location) throw new LogoFetchError(`Weiterleitung ohne Ziel (HTTP ${res.status}).`);
      if (hop >= MAX_REDIRECTS) throw new LogoFetchError(`Zu viele Weiterleitungen (mehr als ${MAX_REDIRECTS}).`);
      url = validateFetchUrl(new URL(location, url));
      continue;
    }
    if (res.status !== 200) {
      res.message.resume();
      throw new LogoFetchError(`HTTP ${res.status} von ${url.hostname}.`);
    }
    const { body, truncated } = await readLimited(res.message, limits, url);
    return { url, status: res.status, contentType: res.message.headers["content-type"] ?? null, body, truncated };
  }
}

function remaining(deadline: number): number {
  const ms = deadline - Date.now();
  if (ms <= 0) throw new LogoFetchError("Zeitüberschreitung beim Abruf der Website.");
  return ms;
}

function requestOnce(url: URL, limits: { deadline: number; accept: string }, options: FetchOptions): Promise<{ status: number; message: IncomingMessage }> {
  const resolve = options.resolve ?? defaultResolve;
  const allowed = options.isAllowedAddress ?? isPublicAddress;
  const hostname = url.hostname;

  // Die einzige Stelle, an der der Socket eine Adresse erhält: aufgelöst und geprüft wird hier, verbunden wird mit
  // genau diesem Ergebnis.
  const lookup: LookupFunction = (_host, lookupOptions, callback) => {
    resolve(hostname)
      .then((addresses) => {
        const vetted = addresses.find((a) => isIP(a) && allowed(a));
        if (!vetted) {
          const reason = addresses.length ? `${hostname} zeigt auf eine nicht öffentliche Adresse.` : `${hostname} ist nicht auflösbar.`;
          throw new LogoFetchError(reason);
        }
        const family = isIP(vetted);
        if ((lookupOptions as { all?: boolean }).all) (callback as unknown as (err: null, list: { address: string; family: number }[]) => void)(null, [{ address: vetted, family }]);
        else callback(null, vetted, family);
      })
      .catch((err: unknown) => {
        const error = err instanceof LogoFetchError ? err : new LogoFetchError(`${hostname} ist nicht auflösbar.`);
        callback(error as NodeJS.ErrnoException, "", 0);
      });
  };

  return new Promise((resolvePromise, reject) => {
    let timeout: NodeJS.Timeout | undefined;
    const req = https.request(
      {
        protocol: "https:",
        host: hostname,
        servername: hostname,
        port: options.port ?? 443,
        path: `${url.pathname}${url.search}`,
        method: "GET",
        lookup,
        agent: false,
        ca: options.ca,
        rejectUnauthorized: true,
        headers: {
          host: hostname,
          accept: limits.accept,
          "accept-encoding": "gzip, deflate, br",
          "accept-language": "de,en;q=0.8",
          "user-agent": options.userAgent ?? "Mozilla/5.0 (compatible; xperteer-ServiceDesk-Logo/1.0)",
        },
      },
      (message) => {
        clearTimeout(timeout);
        // Die Restfrist gilt auch für das Lesen des Inhalts.
        const left = Math.max(1, limits.deadline - Date.now());
        timeout = setTimeout(() => message.destroy(new LogoFetchError("Zeitüberschreitung beim Abruf der Website.")), left);
        message.once("close", () => clearTimeout(timeout));
        resolvePromise({ status: message.statusCode ?? 0, message });
      },
    );
    req.on("socket", (socket) => {
      socket.once("connect", () => {
        // Zweite Prüfung an der tatsächlichen Gegenstelle.
        if (!socket.remoteAddress || !allowed(socket.remoteAddress)) req.destroy(new LogoFetchError(`${hostname} zeigt auf eine nicht öffentliche Adresse.`));
      });
    });
    req.on("error", (err) => {
      clearTimeout(timeout);
      reject(err instanceof LogoFetchError ? err : new LogoFetchError(describeNetworkError(err, hostname)));
    });
    try {
      timeout = setTimeout(() => req.destroy(new LogoFetchError("Zeitüberschreitung beim Abruf der Website.")), remaining(limits.deadline));
    } catch (err) {
      req.destroy();
      reject(err);
      return;
    }
    req.end();
  });
}

function describeNetworkError(err: Error, hostname: string): string {
  const code = (err as NodeJS.ErrnoException).code ?? "";
  if (code === "ENOTFOUND" || code === "EAI_AGAIN") return `${hostname} ist nicht auflösbar.`;
  if (code === "ECONNREFUSED") return `${hostname} lehnt die Verbindung ab.`;
  if (code.startsWith("ERR_TLS") || code.includes("CERT") || code === "DEPTH_ZERO_SELF_SIGNED_CERT") return `Das Zertifikat von ${hostname} ist ungültig.`;
  return `${hostname} ist nicht erreichbar (${code || err.message}).`;
}

function readLimited(message: IncomingMessage, limits: { maxBytes: number; truncate?: boolean }, url: URL): Promise<{ body: Buffer; truncated: boolean }> {
  const encoding = String(message.headers["content-encoding"] ?? "identity").toLowerCase().trim();
  const declared = Number(message.headers["content-length"] ?? 0);
  if (!limits.truncate && encoding === "identity" && declared > limits.maxBytes) {
    message.destroy();
    return Promise.reject(new LogoFetchError(`Die Datei ist größer als ${Math.round(limits.maxBytes / 1024)} KB.`));
  }
  const decoder = encoding === "gzip" || encoding === "x-gzip" ? createGunzip() : encoding === "deflate" ? createInflate() : encoding === "br" ? createBrotliDecompress() : encoding === "identity" ? null : undefined;
  if (decoder === undefined) {
    message.destroy();
    return Promise.reject(new LogoFetchError(`Unbekannte Kodierung „${encoding}“ von ${url.hostname}.`));
  }
  const stream = decoder ? message.pipe(decoder) : message;
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let total = 0;
    let done = false;
    const finish = (truncated: boolean) => {
      if (done) return;
      done = true;
      message.destroy();
      decoder?.destroy();
      resolve({ body: Buffer.concat(chunks).subarray(0, limits.maxBytes), truncated });
    };
    const fail = (err: unknown) => {
      if (done) return;
      done = true;
      message.destroy();
      decoder?.destroy();
      reject(err instanceof LogoFetchError ? err : new LogoFetchError(`Der Inhalt von ${url.hostname} konnte nicht gelesen werden.`));
    };
    stream.on("data", (chunk: Buffer) => {
      total += chunk.length;
      chunks.push(chunk);
      if (total > limits.maxBytes) {
        if (limits.truncate) finish(true);
        else fail(new LogoFetchError(`Die Datei ist größer als ${Math.round(limits.maxBytes / 1024)} KB.`));
      }
    });
    stream.on("end", () => finish(false));
    stream.on("error", fail);
    message.on("error", fail);
    message.on("aborted", () => fail(new LogoFetchError("Die Verbindung wurde abgebrochen.")));
  });
}
