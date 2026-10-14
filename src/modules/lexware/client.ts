import { z } from "zod";

/**
 * Adapter für die Public API von Lexware Office (früher lexoffice) – ausschließlich lesend.
 *
 *  - Anmeldung: `Authorization: Bearer <API-Schlüssel>`; Schlüssel laufen nicht ab. 401 heißt: Schlüssel ungültig.
 *  - Ratenbegrenzung: 2 Anfragen je Sekunde und Schlüssel. Der Adapter hält zwischen zwei Anfragen mindestens
 *    `minIntervalMs` (Standard 510 ms) Abstand und wartet bei 429 – mit `Retry-After`, sonst exponentiell.
 *  - Vorübergehende Fehler (5xx, Netzwerk, Zeitüberschreitung) werden begrenzt wiederholt.
 *  - Antworten gelten als nicht vertrauenswürdig: Seiten werden mit Zod geprüft, einzelne Kontakte erst beim
 *    Abbilden (`mapping.ts`), damit ein fehlerhafter Kontakt nicht den ganzen Abgleich verhindert.
 */

/** Höchstgröße je Seite (Vorgabe der API). */
export const LEXWARE_PAGE_SIZE = 250;
/** Sicherheitsgrenze gegen Endlosschleifen bei fehlerhaften Antworten (250 000 Kontakte). */
const MAX_PAGES = 1000;
const MAX_RESPONSE_BYTES = 20 * 1024 * 1024;
const REQUEST_TIMEOUT_MS = 30_000;
const MAX_RATE_LIMIT_RETRIES = 5;
const MAX_TRANSIENT_RETRIES = 2;

export type LexwareErrorKind = "auth" | "forbidden" | "rate_limit" | "server" | "network" | "invalid_response" | "request";

/** Fehler beim Zugriff auf Lexware Office; die Meldung ist für Benutzer bestimmt (Deutsch). */
export class LexwareError extends Error {
  constructor(
    message: string,
    public readonly kind: LexwareErrorKind,
    public readonly status: number | null = null,
  ) {
    super(message);
    this.name = "LexwareError";
  }
}

export function describeLexwareError(err: unknown): string {
  if (err instanceof LexwareError) return err.message;
  if (err instanceof Error) return `Unerwarteter Fehler beim Zugriff auf Lexware Office: ${err.message}`;
  return "Unerwarteter Fehler beim Zugriff auf Lexware Office.";
}

// ───────────── Zeitsteuerung (für Tests austauschbar) ─────────────

type Timing = { minIntervalMs: number; sleep: (ms: number) => Promise<void>; now: () => number };
const defaultTiming: Timing = { minIntervalMs: 510, sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)), now: () => Date.now() };
let timing: Timing = defaultTiming;
/** Frühester Zeitpunkt der nächsten Anfrage – gemeinsam für alle Clients dieses Prozesses (die Grenze gilt je Schlüssel). */
let nextRequestAt = 0;

/** Nur für Tests: Wartezeiten ersetzen bzw. zurücksetzen (`undefined`). */
export function setLexwareTiming(overrides: Partial<Timing> | undefined): void {
  timing = overrides ? { ...defaultTiming, ...overrides } : defaultTiming;
  nextRequestAt = 0;
}

async function throttle(): Promise<void> {
  const now = timing.now();
  const wait = nextRequestAt - now;
  nextRequestAt = Math.max(now, nextRequestAt) + timing.minIntervalMs;
  if (wait > 0) await timing.sleep(wait);
}

// ───────────── Antworten ─────────────

const pageSchema = z.object({
  content: z.array(z.unknown()),
  totalPages: z.number().int().min(0),
  totalElements: z.number().int().min(0).optional(),
  last: z.boolean().optional(),
  number: z.number().int().min(0).optional(),
});
export type LexwarePage = z.infer<typeof pageSchema>;

const profileSchema = z.looseObject({
  organizationId: z.string().max(100).optional(),
  companyName: z.string().max(500).nullish(),
});
export type LexwareProfile = z.infer<typeof profileSchema>;

function retryAfterMs(header: string | null): number | null {
  if (!header) return null;
  const seconds = Number(header);
  if (Number.isFinite(seconds) && seconds >= 0) return Math.min(seconds, 60) * 1000;
  const date = Date.parse(header);
  return Number.isNaN(date) ? null : Math.min(Math.max(date - Date.now(), 0), 60_000);
}

async function readLimited(res: Response): Promise<string> {
  if (Number(res.headers.get("content-length") ?? 0) > MAX_RESPONSE_BYTES) throw new LexwareError("Die Antwort von Lexware Office ist unerwartet groß.", "invalid_response", res.status);
  if (!res.body) return "";
  const reader = res.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > MAX_RESPONSE_BYTES) {
      await reader.cancel().catch(() => undefined);
      throw new LexwareError("Die Antwort von Lexware Office ist unerwartet groß.", "invalid_response", res.status);
    }
    chunks.push(value);
  }
  return Buffer.concat(chunks).toString("utf8");
}

function errorFor(status: number): LexwareError {
  if (status === 401) return new LexwareError("API-Schlüssel ungültig: Lexware Office hat die Anmeldung abgelehnt (401). Bitte den Schlüssel in Lexware Office prüfen bzw. neu erzeugen und hier erneut hinterlegen.", "auth", status);
  if (status === 403) return new LexwareError("Lexware Office verweigert den Zugriff (403): Der API-Schlüssel darf keine Kontakte lesen, oder das Lexware-Paket enthält die Public API nicht.", "forbidden", status);
  if (status === 404) return new LexwareError("Lexware Office kennt die angefragte Adresse nicht (404). Ist LEXWARE_API_BASE_URL richtig eingestellt?", "request", status);
  if (status === 429) return new LexwareError("Lexware Office meldet zu viele Anfragen (429) – auch nach mehreren Wartezeiten. Der nächste Abgleich versucht es erneut.", "rate_limit", status);
  if (status >= 500) return new LexwareError(`Lexware Office ist vorübergehend nicht verfügbar (HTTP ${status}).`, "server", status);
  return new LexwareError(`Lexware Office hat die Anfrage abgelehnt (HTTP ${status}).`, "request", status);
}

export class LexwareClient {
  private readonly baseUrl: string;

  constructor(
    private readonly apiKey: string,
    baseUrl: string,
  ) {
    this.baseUrl = baseUrl.replace(/\/+$/, "");
  }

  /** GET mit Drosselung und Wiederholungen; liefert das geparste JSON. */
  private async get(path: string): Promise<unknown> {
    let rateRetries = 0;
    let transientRetries = 0;
    for (;;) {
      await throttle();
      let res: Response;
      try {
        res = await fetch(`${this.baseUrl}${path}`, {
          method: "GET",
          headers: { Authorization: `Bearer ${this.apiKey}`, Accept: "application/json" },
          redirect: "error",
          signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
        });
      } catch (err) {
        const timeout = err instanceof Error && (err.name === "TimeoutError" || err.name === "AbortError");
        if (transientRetries < MAX_TRANSIENT_RETRIES) {
          transientRetries++;
          await timing.sleep(1000 * 3 ** (transientRetries - 1));
          continue;
        }
        throw new LexwareError(timeout ? "Lexware Office antwortet nicht (Zeitüberschreitung)." : "Lexware Office ist nicht erreichbar (Netzwerkfehler).", "network");
      }
      if (res.status === 429) {
        await res.body?.cancel().catch(() => undefined);
        if (rateRetries >= MAX_RATE_LIMIT_RETRIES) throw errorFor(429);
        // Ohne Retry-After: 1, 2, 4, 8, 16 s; danach gilt wieder der Mindestabstand.
        const wait = retryAfterMs(res.headers.get("retry-after")) ?? 1000 * 2 ** rateRetries;
        rateRetries++;
        await timing.sleep(wait);
        continue;
      }
      if (res.status >= 500 && transientRetries < MAX_TRANSIENT_RETRIES) {
        await res.body?.cancel().catch(() => undefined);
        transientRetries++;
        await timing.sleep(1000 * 3 ** (transientRetries - 1));
        continue;
      }
      if (!res.ok) {
        await res.body?.cancel().catch(() => undefined);
        throw errorFor(res.status);
      }
      const text = await readLimited(res);
      try {
        return JSON.parse(text) as unknown;
      } catch {
        throw new LexwareError("Lexware Office hat keine gültige JSON-Antwort geliefert.", "invalid_response", res.status);
      }
    }
  }

  /** Profil der Organisation, zu der der Schlüssel gehört (Verbindungstest). */
  async getProfile(): Promise<LexwareProfile> {
    const parsed = profileSchema.safeParse(await this.get("/v1/profile"));
    if (!parsed.success) throw new LexwareError("Das Profil von Lexware Office hat ein unerwartetes Format.", "invalid_response");
    return parsed.data;
  }

  /** Eine Seite der Kontakte mit Kundenrolle (Seiten beginnen bei 0). */
  async getCustomerPage(page: number, size = LEXWARE_PAGE_SIZE): Promise<LexwarePage> {
    const parsed = pageSchema.safeParse(await this.get(`/v1/contacts?customer=true&page=${page}&size=${size}`));
    if (!parsed.success) throw new LexwareError("Die Kontaktliste von Lexware Office hat ein unerwartetes Format.", "invalid_response");
    return parsed.data;
  }

  /** Alle Seiten nacheinander; `onPage` verarbeitet jede Seite, bevor die nächste geholt wird. */
  async forEachCustomerPage(onPage: (page: LexwarePage, index: number) => Promise<void>): Promise<{ pages: number; totalElements: number | null }> {
    let index = 0;
    let totalElements: number | null = null;
    for (;;) {
      const page = await this.getCustomerPage(index);
      totalElements ??= page.totalElements ?? null;
      await onPage(page, index);
      index++;
      const done = page.last === true || index >= page.totalPages || page.content.length === 0;
      if (done) return { pages: index, totalElements };
      if (index >= MAX_PAGES) throw new LexwareError(`Abbruch nach ${MAX_PAGES} Seiten – die Antwort von Lexware Office endet nicht.`, "invalid_response");
    }
  }
}
