import { z } from "zod";

/**
 * Adapter für die Web API von TeamViewer (https://webapi.teamviewer.com/api/v1) mit einem Skript-Token.
 *
 * Verwendet werden nur:
 *  - `GET  /ping`                          – Token gültig? (`token_valid`)
 *  - `GET  /users?email=…`                 – TeamViewer-Benutzer eines Mitarbeiters (Recht „Benutzerverwaltung: anzeigen“)
 *  - `POST /sessions`                      – Servicefall anlegen (Recht „Sitzungsverwaltung: anlegen“)
 *  - `GET  /sessions/{code}`               – Zustand eines Servicefalls
 *  - `PUT  /sessions/{code}`               – Servicefall schließen (`state: "closed"`)
 *  - `GET  /reports/connections?session_code=…` – Verbindungsberichte (Dauer); nicht in jeder Lizenz enthalten
 *
 * Antworten gelten als nicht vertrauenswürdig und werden mit Zod geprüft; Links müssen https sein.
 * Vorübergehende Fehler (5xx, Netzwerk) werden einmal wiederholt; 429 (z. B. mehr als 10 neue Servicefälle je Stunde
 * bei TeamViewer Business) wird als verständliche Meldung weitergegeben, nicht wiederholt.
 */

const REQUEST_TIMEOUT_MS = 20_000;
const MAX_RESPONSE_BYTES = 2 * 1024 * 1024;

export type TeamViewerErrorKind = "auth" | "forbidden" | "not_found" | "rate_limit" | "server" | "network" | "invalid_response" | "request";

/** Fehler beim Zugriff auf TeamViewer; die Meldung ist für Benutzer bestimmt (Deutsch). */
export class TeamViewerError extends Error {
  constructor(
    message: string,
    public readonly kind: TeamViewerErrorKind,
    public readonly status: number | null = null,
  ) {
    super(message);
    this.name = "TeamViewerError";
  }
}

export function describeTeamViewerError(err: unknown): string {
  if (err instanceof TeamViewerError) return err.message;
  if (err instanceof Error) return `Unerwarteter Fehler beim Zugriff auf TeamViewer: ${err.message}`;
  return "Unerwarteter Fehler beim Zugriff auf TeamViewer.";
}

/** Wartezeit zwischen Wiederholungen – für Tests austauschbar. */
let sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));
export function setTeamViewerSleep(fn: ((ms: number) => Promise<void>) | undefined): void {
  sleep = fn ?? ((ms) => new Promise<void>((resolve) => setTimeout(resolve, ms)));
}

const httpsUrl = z
  .string()
  .max(2000)
  .refine((v) => {
    try {
      return new URL(v).protocol === "https:";
    } catch {
      return false;
    }
  }, "kein https-Link");

const sessionSchema = z.looseObject({
  code: z.string().regex(/^[A-Za-z0-9-]{3,40}$/),
  state: z.string().max(40).optional(),
  supporter_link: httpsUrl.optional(),
  end_customer_link: httpsUrl.optional(),
  webclient_supporter_link: httpsUrl.nullish(),
  valid_until: z.string().max(60).nullish(),
  assigned_userid: z.string().max(60).nullish(),
});
export type TeamViewerSession = {
  code: string;
  state: "OPEN" | "CLOSED";
  supporterLink: string | null;
  endCustomerLink: string | null;
  webSupporterLink: string | null;
  validUntil: Date | null;
};

const connectionSchema = z.looseObject({
  id: z.union([z.string(), z.number()]).optional(),
  start_date: z.string().max(60).nullish(),
  end_date: z.string().max(60).nullish(),
  session_code: z.string().max(40).nullish(),
});
const reportSchema = z.looseObject({
  records: z.array(z.unknown()).max(10_000),
});
export type TeamViewerConnection = { start: Date; end: Date | null };

const userSchema = z.looseObject({
  id: z.string().max(60),
  email: z.string().max(320).nullish(),
  active: z.boolean().optional(),
});
const usersSchema = z.looseObject({ users: z.array(z.unknown()).max(1000) });

function toDate(value: string | null | undefined): Date | null {
  if (!value) return null;
  const d = new Date(value);
  return Number.isNaN(d.getTime()) ? null : d;
}

function toSession(raw: unknown): TeamViewerSession {
  // GET /sessions/{code} liefert je nach Version das Objekt selbst oder `{ sessions: [ … ] }`.
  const candidate = raw && typeof raw === "object" && Array.isArray((raw as { sessions?: unknown }).sessions) ? (raw as { sessions: unknown[] }).sessions[0] : raw;
  const parsed = sessionSchema.safeParse(candidate);
  if (!parsed.success) throw new TeamViewerError("TeamViewer hat einen Servicefall in unerwartetem Format geliefert.", "invalid_response");
  const s = parsed.data;
  return {
    code: s.code,
    state: s.state?.toLowerCase() === "closed" ? "CLOSED" : "OPEN",
    supporterLink: s.supporter_link ?? null,
    endCustomerLink: s.end_customer_link ?? null,
    webSupporterLink: s.webclient_supporter_link ?? null,
    validUntil: toDate(s.valid_until),
  };
}

async function readLimited(res: Response): Promise<string> {
  if (Number(res.headers.get("content-length") ?? 0) > MAX_RESPONSE_BYTES) throw new TeamViewerError("Die Antwort von TeamViewer ist unerwartet groß.", "invalid_response", res.status);
  const text = await res.text();
  if (text.length > MAX_RESPONSE_BYTES) throw new TeamViewerError("Die Antwort von TeamViewer ist unerwartet groß.", "invalid_response", res.status);
  return text;
}

function errorFor(status: number, what: string): TeamViewerError {
  if (status === 401) return new TeamViewerError("Token ungültig: TeamViewer hat die Anmeldung abgelehnt (401). Bitte das Skript-Token in der TeamViewer Management Console prüfen bzw. neu erzeugen und hier erneut hinterlegen.", "auth", status);
  if (status === 403) return new TeamViewerError(`TeamViewer verweigert den Zugriff (403) auf ${what}: Dem Skript-Token fehlt das nötige Recht, oder die Lizenz enthält diese Funktion nicht.`, "forbidden", status);
  if (status === 404) return new TeamViewerError(`TeamViewer kennt ${what} nicht (404).`, "not_found", status);
  if (status === 429) return new TeamViewerError("TeamViewer meldet zu viele Anfragen (429). Bei TeamViewer Business sind höchstens 10 neue Servicefälle je Stunde möglich – bitte später erneut versuchen.", "rate_limit", status);
  if (status >= 500) return new TeamViewerError(`TeamViewer ist vorübergehend nicht verfügbar (HTTP ${status}).`, "server", status);
  return new TeamViewerError(`TeamViewer hat die Anfrage abgelehnt (HTTP ${status}, ${what}).`, "request", status);
}

export class TeamViewerClient {
  private readonly baseUrl: string;

  constructor(
    private readonly token: string,
    baseUrl: string,
  ) {
    this.baseUrl = `${baseUrl.replace(/\/+$/, "")}/api/v1`;
  }

  private async request(method: "GET" | "POST" | "PUT", path: string, what: string, body?: unknown): Promise<unknown> {
    let attempt = 0;
    for (;;) {
      let res: Response;
      try {
        res = await fetch(`${this.baseUrl}${path}`, {
          method,
          headers: {
            Authorization: `Bearer ${this.token}`,
            Accept: "application/json",
            ...(body === undefined ? {} : { "Content-Type": "application/json" }),
          },
          body: body === undefined ? undefined : JSON.stringify(body),
          redirect: "error",
          signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
        });
      } catch (err) {
        // Anlegen nicht wiederholen: Ein zweiter Versuch könnte einen zweiten Servicefall erzeugen.
        if (attempt === 0 && method !== "POST") {
          attempt++;
          await sleep(1000);
          continue;
        }
        const timeout = err instanceof Error && (err.name === "TimeoutError" || err.name === "AbortError");
        throw new TeamViewerError(timeout ? "TeamViewer antwortet nicht (Zeitüberschreitung)." : "TeamViewer ist nicht erreichbar (Netzwerkfehler).", "network");
      }
      if (res.status >= 500 && attempt === 0 && method !== "POST") {
        await res.body?.cancel().catch(() => undefined);
        attempt++;
        await sleep(1000);
        continue;
      }
      if (!res.ok) {
        await res.body?.cancel().catch(() => undefined);
        throw errorFor(res.status, what);
      }
      const text = await readLimited(res);
      if (!text.trim()) return null; // z. B. 204 nach PUT
      try {
        return JSON.parse(text) as unknown;
      } catch {
        throw new TeamViewerError("TeamViewer hat keine gültige JSON-Antwort geliefert.", "invalid_response", res.status);
      }
    }
  }

  /** true, wenn TeamViewer das Token annimmt. */
  async ping(): Promise<boolean> {
    const parsed = z.looseObject({ token_valid: z.boolean() }).safeParse(await this.request("GET", "/ping", "die Token-Prüfung"));
    if (!parsed.success) throw new TeamViewerError("Die Token-Prüfung von TeamViewer hat ein unerwartetes Format.", "invalid_response");
    return parsed.data.token_valid;
  }

  /** TeamViewer-Benutzer-ID zu einer E-Mail-Adresse (exakter Vergleich, ohne Groß-/Kleinschreibung); null ohne Treffer. */
  async findUserIdByEmail(email: string): Promise<string | null> {
    const parsed = usersSchema.safeParse(await this.request("GET", `/users?email=${encodeURIComponent(email)}`, "die Benutzerliste"));
    if (!parsed.success) throw new TeamViewerError("Die Benutzerliste von TeamViewer hat ein unerwartetes Format.", "invalid_response");
    const wanted = email.trim().toLowerCase();
    for (const raw of parsed.data.users) {
      const user = userSchema.safeParse(raw);
      if (user.success && user.data.email?.trim().toLowerCase() === wanted && user.data.active !== false) return user.data.id;
    }
    return null;
  }

  /** Neuer Servicefall in der Gruppe `groupName` (TeamViewer legt die Gruppe bei Bedarf an). */
  async createSession(input: { groupName: string; description: string; endCustomer?: { name?: string; email?: string }; assignedUserId?: string | null }): Promise<TeamViewerSession & { supporterLink: string; endCustomerLink: string }> {
    const endCustomer =
      input.endCustomer && (input.endCustomer.name || input.endCustomer.email)
        ? {
            ...(input.endCustomer.name ? { name: input.endCustomer.name } : {}),
            ...(input.endCustomer.email ? { email: input.endCustomer.email } : {}),
          }
        : undefined;
    const raw = await this.request("POST", "/sessions", "das Anlegen eines Servicefalls", {
      groupname: input.groupName,
      description: input.description,
      ...(endCustomer ? { end_customer: endCustomer } : {}),
      ...(input.assignedUserId ? { assigned_userid: input.assignedUserId } : {}),
    });
    const session = toSession(raw);
    if (!session.supporterLink || !session.endCustomerLink) throw new TeamViewerError("TeamViewer hat den Servicefall ohne Verbindungslinks geliefert.", "invalid_response");
    return {
      ...session,
      supporterLink: session.supporterLink,
      endCustomerLink: session.endCustomerLink,
    };
  }

  async getSession(code: string): Promise<TeamViewerSession> {
    return toSession(await this.request("GET", `/sessions/${encodeURIComponent(code)}`, "den Servicefall"));
  }

  async closeSession(code: string): Promise<void> {
    await this.request("PUT", `/sessions/${encodeURIComponent(code)}`, "das Schließen des Servicefalls", { state: "closed" });
  }

  /** Verbindungen zu einem Servicefall laut Verbindungsbericht (ältere zuerst). */
  async getConnections(code: string): Promise<TeamViewerConnection[]> {
    const parsed = reportSchema.safeParse(await this.request("GET", `/reports/connections?session_code=${encodeURIComponent(code)}`, "die Verbindungsberichte"));
    if (!parsed.success) throw new TeamViewerError("Die Verbindungsberichte von TeamViewer haben ein unerwartetes Format.", "invalid_response");
    const out: TeamViewerConnection[] = [];
    for (const raw of parsed.data.records) {
      const c = connectionSchema.safeParse(raw);
      if (!c.success) continue;
      // Sicherheitshalber: nur Berichte zu genau diesem Servicefall (falls der Filter nicht greift).
      if (c.data.session_code && c.data.session_code.toLowerCase() !== code.toLowerCase()) continue;
      const start = toDate(c.data.start_date);
      if (!start) continue;
      out.push({ start, end: toDate(c.data.end_date) });
    }
    return out.sort((a, b) => a.start.getTime() - b.start.getTime());
  }
}

/** Dauer in Minuten aus Verbindungen (aufgerundet; laufende Verbindungen zählen bis `now`). */
export function summarizeConnections(
  connections: TeamViewerConnection[],
  now = new Date(),
): {
  startedAt: Date;
  endedAt: Date | null;
  minutes: number;
  count: number;
} | null {
  if (connections.length === 0) return null;
  let ms = 0;
  let endedAt: Date | null = null;
  let running = false;
  for (const c of connections) {
    const end = c.end ?? now;
    if (!c.end) running = true;
    ms += Math.max(0, end.getTime() - c.start.getTime());
    if (c.end && (!endedAt || c.end > endedAt)) endedAt = c.end;
  }
  return {
    startedAt: connections[0]!.start,
    endedAt: running ? null : endedAt,
    minutes: Math.max(1, Math.ceil(ms / 60_000)),
    count: connections.length,
  };
}
