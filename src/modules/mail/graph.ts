import type { MailConfig } from "@/lib/env";
import { AppError } from "@/lib/errors";
import { logger } from "@/lib/logger";

/**
 * Adapter für Microsoft Graph (Postfachzugriff per Client-Credentials, ohne Benutzer).
 *
 * Grundsätze:
 *  - Jede Anfrage trägt `Prefer: IdType="ImmutableId"`: Die Kennung einer Nachricht bleibt gleich, solange sie
 *    im Postfach bleibt – auch wenn ein Entwurf gesendet wird und dabei in „Gesendete Elemente“ wandert.
 *  - Token und Geheimnisse werden nie protokolliert.
 *  - Drosselung (429) und vorübergehende Ausfälle (503/504) werden begrenzt wiederholt; die Wartezeit folgt
 *    dem Header `Retry-After`. Alles Weitere entscheidet der Aufrufer anhand von `GraphError`.
 *
 * Verwendete Berechtigungen (Anwendungsrollen): Mail.ReadWrite (lesen, als gelesen markieren, Entwürfe und
 * Anhänge anlegen) und Mail.Send (Entwurf senden).
 */

export type GraphErrorKind = "auth" | "forbidden" | "not_found" | "throttled" | "unavailable" | "network" | "rejected" | "too_large" | "sync_reset" | "unexpected";

export type GraphErrorDetails = {
  operation: string;
  status?: number;
  /** Fehlercode von Graph bzw. der Anmeldung, z. B. `ErrorItemNotFound` oder `invalid_client`. */
  code?: string;
  retryAfterMs?: number;
};

/** Fehler eines Graph-Aufrufs. `message` ist deutsch und für Administratoren bestimmt. */
export class GraphError extends Error {
  constructor(
    public readonly kind: GraphErrorKind,
    message: string,
    public readonly details: GraphErrorDetails,
  ) {
    super(message);
    this.name = "GraphError";
  }

  get status(): number | undefined {
    return this.details.status;
  }

  /** Vorübergehend: ein späterer Versuch kann ohne Eingriff gelingen. */
  get transient(): boolean {
    return this.kind === "throttled" || this.kind === "unavailable" || this.kind === "network";
  }

  /** Betrifft das Postfach als Ganzes (Anmeldung, Berechtigung, Postfach nicht gefunden) – nicht eine einzelne Nachricht. */
  get mailboxLevel(): boolean {
    return this.kind === "auth" || this.kind === "forbidden";
  }
}

export function isGraphNotFound(err: unknown): err is GraphError {
  return err instanceof GraphError && err.kind === "not_found";
}

/** Deutsche, für Administratoren verständliche Beschreibung eines Fehlers der E-Mail-Verarbeitung (ohne interne Details). */
export function describeMailError(err: unknown): string {
  if (err instanceof GraphError || err instanceof AppError) return err.message;
  const code = (err as { code?: string } | null)?.code;
  if (typeof code === "string" && /^P\d{4}$/.test(code)) return `Datenbankfehler (${code}) beim Speichern der Nachricht.`;
  return `Unerwarteter Fehler: ${err instanceof Error ? err.message.slice(0, 300) : String(err).slice(0, 300)}`;
}

export type GraphRecipient = { emailAddress?: { address?: string | null; name?: string | null } | null };
export type GraphBody = { contentType?: string | null; content?: string | null };
export type GraphHeader = { name: string; value: string };

export type GraphDeltaItem = {
  id: string;
  removed: boolean;
  receivedDateTime: string | null;
  internetMessageId: string | null;
  subject: string | null;
  from: GraphRecipient | null;
  isDraft: boolean;
  hasAttachments: boolean;
};

export type GraphMessage = {
  id: string;
  internetMessageId: string | null;
  conversationId: string | null;
  subject: string | null;
  from: GraphRecipient | null;
  sender: GraphRecipient | null;
  toRecipients: GraphRecipient[];
  ccRecipients: GraphRecipient[];
  replyTo: GraphRecipient[];
  receivedDateTime: string | null;
  sentDateTime: string | null;
  hasAttachments: boolean;
  isDraft: boolean;
  isRead: boolean;
  body: GraphBody | null;
  uniqueBody: GraphBody | null;
  internetMessageHeaders: GraphHeader[];
  parentFolderId: string | null;
  /** Der Inhalt war zu groß und wurde nicht abgerufen (`body` und `uniqueBody` sind dann `null`). */
  bodyOmitted: boolean;
};

export type GraphMessageState = {
  id: string;
  isDraft: boolean;
  internetMessageId: string | null;
  conversationId: string | null;
  sentDateTime: string | null;
  parentFolderId: string | null;
};

export type GraphAttachmentKind = "file" | "item" | "reference" | "unknown";
export type GraphAttachmentInfo = {
  id: string;
  kind: GraphAttachmentKind;
  name: string;
  /** Vom Absender gemeldeter Typ – nicht vertrauenswürdig, nur zur Anzeige. */
  contentType: string | null;
  size: number;
  isInline: boolean;
};

export type GraphFolder = { id: string; displayName: string; totalItemCount: number; unreadItemCount: number };

export type GraphDraftContent = {
  subject: string;
  bodyHtml: string;
  to: { address: string; name?: string | null }[];
  cc: { address: string; name?: string | null }[];
};

type FetchLike = typeof fetch;
type RetryPolicy = "safe" | "throttle-only" | "throttle-429";
type CallOptions = {
  json?: unknown;
  headers?: Record<string, string>;
  /**
   * `safe`: auch nach Netzwerkfehlern und 5xx wiederholen (idempotente Aufrufe). `throttle-only`: nur nach 429/503
   * („später wiederholen“). `throttle-429`: nur nach 429 – für das Senden, bei dem selbst ein 503 nicht sicher
   * ausschließt, dass die Nachricht bereits angenommen wurde.
   */
  retry?: RetryPolicy;
  timeoutMs?: number;
  /** Obergrenze für die Antwort in Bytes (Standard: `DEFAULT_JSON_MAX_BYTES`). */
  maxBytes?: number;
  /** Aufruf betrifft das Postfach als Ganzes (404 = Postfach nicht gefunden) statt einer einzelnen Nachricht. */
  mailboxScope?: boolean;
};

const MAX_RETRIES = 3;
/** Längste Wartezeit, die innerhalb eines Aufrufs abgewartet wird; darüber entscheidet der Aufrufer (späterer Lauf). */
const MAX_INLINE_WAIT_MS = 20_000;
const DEFAULT_TIMEOUT_MS = 30_000;
const TRANSFER_TIMEOUT_MS = 180_000;
/** Obergrenze für JSON-Antworten (Listen, Metadaten). Antworten werden nie unbegrenzt in den Speicher gelesen. */
const DEFAULT_JSON_MAX_BYTES = 8 * 1024 * 1024;
/** Obergrenze für eine Nachricht samt Inhalt (`body` und `uniqueBody`); darüber wird sie ohne Inhalt abgerufen. */
const MESSAGE_MAX_BYTES = 30 * 1024 * 1024;
/** Höchstzahl der Seiten einer Anhangsliste (Schutz vor endlosen Fortsetzungsadressen). */
const MAX_ATTACHMENT_PAGES = 20;
/** Direktes Anhängen ist nur unter 3 MB erlaubt; darüber ist eine Upload-Sitzung nötig (bis 150 MB). */
export const DIRECT_ATTACHMENT_LIMIT_BYTES = 3 * 1024 * 1024;
/** Dieselbe Grenze dezimal gelesen – siehe `addAttachment`. */
const DIRECT_ATTACHMENT_DECIMAL_LIMIT_BYTES = 3_000_000;
export const UPLOAD_SESSION_MAX_BYTES = 150 * 1024 * 1024;
/** Je PUT höchstens 4 MB; wir bleiben mit 3 MB deutlich darunter. */
const UPLOAD_CHUNK_BYTES = 3 * 1024 * 1024;

const MESSAGE_SELECT_WITHOUT_BODY = "id,internetMessageId,conversationId,subject,from,sender,toRecipients,ccRecipients,replyTo,receivedDateTime,sentDateTime,hasAttachments,isDraft,isRead,internetMessageHeaders,parentFolderId";
const MESSAGE_SELECT = `${MESSAGE_SELECT_WITHOUT_BODY},body,uniqueBody`;
const STATE_SELECT = "id,isDraft,internetMessageId,conversationId,sentDateTime,parentFolderId";
const DELTA_SELECT = "id,receivedDateTime,internetMessageId,subject,from,isDraft,hasAttachments";
const ATTACHMENT_SELECT = "id,name,contentType,size,isInline";
/** Eigenschaftssatz „Internet Headers“: Eine benannte Eigenschaft darin wird beim Senden als Kopfzeile ausgegeben. */
const INTERNET_HEADERS_PROPERTY_SET = "{00020386-0000-0000-C000-000000000046}";
export const SERVICEDESK_HEADER = "x-servicedesk-message";
/** Bittet Exchange und Outlook des Empfängers, auf diese E-Mail keine Abwesenheitsnotiz o. Ä. zu senden (Eingangsbestätigungen). */
export const AUTO_RESPONSE_SUPPRESS_HEADER: GraphHeader = { name: "x-auto-response-suppress", value: "All" };

type CachedToken = { token: string; expiresAt: number };
const tokenCache = new Map<string, CachedToken>();

/** Nur für Tests: zwischengespeicherte Token verwerfen. */
export function resetGraphTokenCache(): void {
  tokenCache.clear();
}

let sleepImpl: (ms: number) => Promise<void> = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
/** Nur für Tests: Wartezeiten ersetzen. */
export function setGraphSleep(fn: ((ms: number) => Promise<void>) | undefined): void {
  sleepImpl = fn ?? ((ms) => new Promise((resolve) => setTimeout(resolve, ms)));
}

function parseRetryAfter(value: string | null, now: number): number | undefined {
  if (!value) return undefined;
  const seconds = Number(value);
  if (Number.isFinite(seconds) && seconds >= 0) return Math.round(seconds * 1000);
  const date = Date.parse(value);
  return Number.isNaN(date) ? undefined : Math.max(0, date - now);
}

function recipient(r: { address: string; name?: string | null }): GraphRecipient {
  return { emailAddress: r.name ? { address: r.address, name: r.name } : { address: r.address } };
}

function attachmentKind(odataType: unknown): GraphAttachmentKind {
  const type = typeof odataType === "string" ? odataType.toLowerCase() : "";
  if (type.endsWith("fileattachment")) return "file";
  if (type.endsWith("itemattachment")) return "item";
  if (type.endsWith("referenceattachment")) return "reference";
  return "unknown";
}

/** Liest die Anwendungsrollen (`roles`) aus einem Zugriffstoken – nur zur Diagnose, ohne Signaturprüfung. */
export function tokenRoles(token: string): string[] | null {
  const payload = token.split(".")[1];
  if (!payload) return null;
  try {
    const claims = JSON.parse(Buffer.from(payload, "base64url").toString("utf8")) as { roles?: unknown };
    return Array.isArray(claims.roles) ? claims.roles.filter((r): r is string => typeof r === "string") : [];
  } catch {
    return null;
  }
}

export class GraphMailClient {
  private readonly userBase: string;
  private readonly origin: string;

  constructor(
    private readonly config: MailConfig,
    private readonly fetchImpl: FetchLike = fetch,
  ) {
    this.userBase = `${config.graphBaseUrl}/users/${encodeURIComponent(config.mailbox)}`;
    this.origin = new URL(config.graphBaseUrl).origin;
  }

  get mailbox(): string {
    return this.config.mailbox;
  }

  // ───────────────────────────── Anmeldung ─────────────────────────────

  private get cacheKey(): string {
    return `${this.config.loginBaseUrl}|${this.config.tenantId}|${this.config.clientId}`;
  }

  /** Zugriffstoken per Client-Credentials; wird bis kurz vor Ablauf wiederverwendet. */
  async getToken(forceNew = false): Promise<string> {
    const cached = tokenCache.get(this.cacheKey);
    if (!forceNew && cached && cached.expiresAt > Date.now()) return cached.token;
    const operation = "Anmeldung bei Microsoft";
    const url = `${this.config.loginBaseUrl}/${encodeURIComponent(this.config.tenantId)}/oauth2/v2.0/token`;
    let res: Response;
    try {
      res = await this.fetchImpl(url, {
        method: "POST",
        headers: { "content-type": "application/x-www-form-urlencoded", accept: "application/json" },
        body: new URLSearchParams({
          client_id: this.config.clientId,
          client_secret: this.config.clientSecret,
          scope: "https://graph.microsoft.com/.default",
          grant_type: "client_credentials",
        }),
        signal: AbortSignal.timeout(DEFAULT_TIMEOUT_MS),
      });
    } catch (err) {
      throw new GraphError("network", `Die Microsoft-Anmeldung ist nicht erreichbar (${describeNetworkError(err)}).`, { operation });
    }
    const body = (await res.json().catch(() => null)) as { access_token?: string; expires_in?: number; error?: string; error_description?: string } | null;
    if (!res.ok || !body?.access_token) {
      const code = body?.error ?? `HTTP ${res.status}`;
      if (res.status === 429 || res.status >= 500) {
        throw new GraphError("unavailable", `Die Microsoft-Anmeldung ist vorübergehend nicht verfügbar (${res.status}).`, { operation, status: res.status, code, retryAfterMs: parseRetryAfter(res.headers.get("retry-after"), Date.now()) });
      }
      // Die Beschreibung von Entra ID enthält den AADSTS-Code, aber keine Geheimnisse; nur die erste Zeile übernehmen.
      const hint = (body?.error_description ?? "").split(/\r?\n/)[0]?.slice(0, 300) ?? "";
      const advice =
        code === "invalid_client"
          ? "Der geheime Clientschlüssel ist falsch oder abgelaufen (MAIL_GRAPH_CLIENT_SECRET bzw. ENTRA_CLIENT_SECRET prüfen)."
          : code === "unauthorized_client" || code === "invalid_request"
            ? "Mandant oder Anwendungs-ID stimmen nicht (MAIL_GRAPH_TENANT_ID / MAIL_GRAPH_CLIENT_ID prüfen)."
            : "Bitte die App-Registrierung prüfen.";
      throw new GraphError("auth", `Die Anmeldung der App-Registrierung bei Microsoft ist fehlgeschlagen (${code}). ${advice}${hint ? ` Meldung: ${hint}` : ""}`, { operation, status: res.status, code });
    }
    const lifetimeMs = Math.max(60, Number(body.expires_in ?? 3600)) * 1000;
    // Fünf Minuten vor Ablauf erneuern (bei sehr kurzlebigen Token nach 80 % der Laufzeit).
    const margin = Math.min(5 * 60_000, lifetimeMs * 0.2);
    tokenCache.set(this.cacheKey, { token: body.access_token, expiresAt: Date.now() + lifetimeMs - margin });
    return body.access_token;
  }

  // ───────────────────────────── Anfragekern ─────────────────────────────

  /** Von Graph gelieferte Fortsetzungsadressen dürfen nur auf den konfigurierten Graph-Endpunkt zeigen – nur dorthin geht das Token. */
  private assertGraphUrl(url: string, operation: string): void {
    let origin: string;
    try {
      origin = new URL(url).origin;
    } catch {
      origin = "";
    }
    if (origin !== this.origin) throw new GraphError("sync_reset", "Die gespeicherte Fortsetzungsadresse gehört nicht zu Microsoft Graph und wird verworfen.", { operation });
  }

  private async call(operation: string, method: string, url: string, options: CallOptions = {}): Promise<Response> {
    this.assertGraphUrl(url, operation);
    const retry = options.retry ?? "safe";
    let refreshed = false;
    for (let attempt = 0; ; attempt++) {
      const token = await this.getToken();
      const headers: Record<string, string> = {
        authorization: `Bearer ${token}`,
        accept: "application/json",
        prefer: 'IdType="ImmutableId"',
        ...(options.json !== undefined ? { "content-type": "application/json" } : {}),
        ...options.headers,
      };
      if (options.headers?.prefer) headers.prefer = `IdType="ImmutableId", ${options.headers.prefer}`;
      let res: Response;
      try {
        res = await this.fetchImpl(url, {
          method,
          headers,
          body: options.json !== undefined ? JSON.stringify(options.json) : undefined,
          signal: AbortSignal.timeout(options.timeoutMs ?? DEFAULT_TIMEOUT_MS),
        });
      } catch (err) {
        // Nach einer Zeitüberschreitung nicht sofort wiederholen: Jeder weitere Versuch würde erneut bis zum Zeitlimit
        // warten und den Worker so lange für alle übrigen Aufgaben blockieren. Der nächste planmäßige Lauf holt es nach.
        if (retry === "safe" && attempt < MAX_RETRIES && !isTimeout(err)) {
          await sleepImpl(500 * 2 ** attempt);
          continue;
        }
        throw new GraphError("network", `Microsoft Graph ist nicht erreichbar (${describeNetworkError(err)}).`, { operation });
      }
      if (res.ok) return res;

      const error = await readGraphError(res);
      const details: GraphErrorDetails = { operation, status: res.status, code: error.code };
      if (res.status === 401) {
        // Token abgelaufen oder widerrufen: genau einmal mit frischem Token wiederholen.
        tokenCache.delete(this.cacheKey);
        if (!refreshed) {
          refreshed = true;
          attempt--;
          continue;
        }
        throw new GraphError("auth", `Microsoft Graph hat das Zugriffstoken abgelehnt (401${codeSuffix(error.code)}). Bitte App-Registrierung und Berechtigungen prüfen.`, details);
      }
      if (res.status === 429 || res.status === 503 || res.status === 504 || res.status === 500 || res.status === 502) {
        const retryAfterMs = parseRetryAfter(res.headers.get("retry-after"), Date.now());
        const wait = retryAfterMs ?? 1000 * 2 ** attempt;
        // 429: sicher nicht ausgeführt. 503: laut Microsoft „später wiederholen“ – beim Senden genügt uns das nicht.
        const repeatable = retry === "safe" || res.status === 429 || (res.status === 503 && retry === "throttle-only");
        if (repeatable && attempt < MAX_RETRIES && wait <= MAX_INLINE_WAIT_MS) {
          await sleepImpl(wait);
          continue;
        }
        if (res.status === 429) {
          throw new GraphError("throttled", "Microsoft Graph drosselt die Anfragen (429). Der Vorgang wird später wiederholt.", { ...details, retryAfterMs: wait });
        }
        throw new GraphError("unavailable", `Microsoft Graph ist vorübergehend nicht verfügbar (${res.status}${codeSuffix(error.code)}).`, { ...details, retryAfterMs: wait });
      }
      throw this.mapError(res.status, error, details, options.mailboxScope === true);
    }
  }

  private mapError(status: number, error: { code?: string; message?: string }, details: GraphErrorDetails, mailboxScope: boolean): GraphError {
    const code = codeSuffix(error.code);
    const mailbox = this.config.mailbox;
    if (status === 403) {
      return new GraphError(
        "forbidden",
        `Die App-Registrierung hat keinen Zugriff auf das Postfach ${mailbox} (403${code}). Bitte die Anwendungsberechtigungen Mail.ReadWrite und Mail.Send sowie deren Beschränkung auf dieses Postfach in Exchange Online prüfen.`,
        details,
      );
    }
    if (status === 404) {
      // Unbekanntes Postfach meldet Graph auch bei Zugriffen auf einzelne Nachrichten mit eigenen Codes.
      const mailboxMissing = mailboxScope || /^(ErrorInvalidUser|MailboxNotEnabledForRESTAPI|Request_ResourceNotFound|ErrorNonExistentMailbox)$/i.test(error.code ?? "");
      return mailboxMissing
        ? new GraphError("forbidden", `Das Postfach ${mailbox} wurde nicht gefunden oder ist für die App-Registrierung nicht erreichbar (404${code}). Bitte MAIL_MAILBOX und die Zugriffsrichtlinie prüfen.`, details)
        : new GraphError("not_found", `Die Nachricht ist im Postfach ${mailbox} nicht (mehr) vorhanden (404${code}).`, details);
    }
    if (status === 410) return new GraphError("sync_reset", "Microsoft Graph verlangt eine neue vollständige Synchronisation (410).", details);
    if (status === 413) return new GraphError("too_large", "Microsoft Graph hat die Nachricht bzw. einen Anhang als zu groß abgelehnt (413).", details);
    if (status === 400 || status === 405 || status === 409 || status === 422) {
      return new GraphError("rejected", `Microsoft Graph hat die Anfrage abgelehnt (${status}${code})${error.message ? `: ${error.message.slice(0, 300)}` : "."}`, details);
    }
    return new GraphError("unexpected", `Unerwartete Antwort von Microsoft Graph (${status}${code})${error.message ? `: ${error.message.slice(0, 300)}` : "."}`, details);
  }

  private async json<T>(operation: string, method: string, url: string, options: CallOptions = {}): Promise<T> {
    const res = await this.call(operation, method, url, options);
    if (res.status === 202 || res.status === 204) return undefined as T;
    const raw = await this.readLimited(res, options.maxBytes ?? DEFAULT_JSON_MAX_BYTES, operation, "Die Antwort von Microsoft Graph ist größer als erlaubt.");
    try {
      return JSON.parse(raw.toString("utf8")) as T;
    } catch {
      throw new GraphError("unexpected", "Microsoft Graph hat eine unlesbare Antwort geliefert.", { operation, status: res.status });
    }
  }

  private messageUrl(id: string, suffix = ""): string {
    return `${this.userBase}/messages/${encodeURIComponent(id)}${suffix}`;
  }

  // ───────────────────────────── Lesen ─────────────────────────────

  /** Metadaten eines Standardordners (`inbox`, `drafts`, `sentitems` …). Benötigt Mail.ReadBasic.All / Mail.Read / Mail.ReadWrite. */
  async getFolder(wellKnownName: "inbox" | "drafts" | "sentitems"): Promise<GraphFolder> {
    const f = await this.json<{ id: string; displayName?: string; totalItemCount?: number; unreadItemCount?: number }>(
      "Postfachordner lesen",
      "GET",
      `${this.userBase}/mailFolders/${wellKnownName}?$select=id,displayName,totalItemCount,unreadItemCount`,
      { mailboxScope: true },
    );
    return { id: f.id, displayName: f.displayName ?? wellKnownName, totalItemCount: f.totalItemCount ?? 0, unreadItemCount: f.unreadItemCount ?? 0 };
  }

  /** Prüft den Lesezugriff auf Nachrichten des Posteingangs (liefert höchstens eine Kennung). */
  async probeInboxRead(): Promise<number> {
    const page = await this.json<{ value?: { id: string }[] }>("Posteingang lesen", "GET", `${this.userBase}/mailFolders/inbox/messages?$select=id&$top=1`, { mailboxScope: true });
    return page.value?.length ?? 0;
  }

  /**
   * Eine Seite der Delta-Abfrage des Posteingangs.
   * `link` ist die zuletzt gelieferte Fortsetzungsadresse (@odata.nextLink oder @odata.deltaLink); ohne sie beginnt
   * eine neue Runde ab `since` (einziger unterstützter Filter: `receivedDateTime ge …`).
   * Achtung: Graph liefert auch Änderungen älterer Nachrichten (z. B. gelesen/ungelesen) und Löschungen –
   * der Aufrufer muss selbst nach Eingangszeit filtern.
   */
  async deltaInboxPage(link: string | null, since: Date, pageSize = 25): Promise<{ items: GraphDeltaItem[]; nextLink: string | null; deltaLink: string | null }> {
    const url =
      link ??
      `${this.userBase}/mailFolders/inbox/messages/delta?$select=${DELTA_SELECT}&$filter=${encodeURIComponent(`receivedDateTime ge ${since.toISOString().replace(/\.\d{3}Z$/, "Z")}`)}`;
    let page: { value?: Record<string, unknown>[]; "@odata.nextLink"?: string; "@odata.deltaLink"?: string };
    try {
      page = await this.json("Posteingang synchronisieren", "GET", url, { headers: { prefer: `odata.maxpagesize=${pageSize}` }, mailboxScope: true });
    } catch (err) {
      // Abgelaufener oder unbekannter Synchronisationsstand: neu beginnen (Duplikate fängt der Aufrufer ab).
      if (link && err instanceof GraphError && (err.kind === "rejected" || err.kind === "forbidden" || err.kind === "unexpected") && /syncstate|resync|deltatoken|skiptoken/i.test(`${err.details.code ?? ""} ${err.message}`)) {
        throw new GraphError("sync_reset", "Der gespeicherte Synchronisationsstand ist abgelaufen; die Synchronisation beginnt neu.", err.details);
      }
      throw err;
    }
    const items = (page.value ?? []).map((raw): GraphDeltaItem => ({
      id: String(raw.id),
      removed: raw["@removed"] !== undefined,
      receivedDateTime: typeof raw.receivedDateTime === "string" ? raw.receivedDateTime : null,
      internetMessageId: typeof raw.internetMessageId === "string" ? raw.internetMessageId : null,
      subject: typeof raw.subject === "string" ? raw.subject : null,
      from: (raw.from as GraphRecipient | undefined) ?? null,
      isDraft: raw.isDraft === true,
      hasAttachments: raw.hasAttachments === true,
    }));
    return { items, nextLink: page["@odata.nextLink"] ?? null, deltaLink: page["@odata.deltaLink"] ?? null };
  }

  /**
   * Vollständige Nachricht einschließlich Kopfzeilen und `uniqueBody` (beides nur per `$select` erhältlich).
   * Ist die Antwort größer als `MESSAGE_MAX_BYTES`, wird die Nachricht ohne Inhalt abgerufen (`bodyOmitted`) –
   * eine übergroße E-Mail belegt so weder unbegrenzt Speicher noch scheitert sie endgültig.
   */
  async getMessage(id: string): Promise<GraphMessage> {
    const operation = "Nachricht lesen";
    type Raw = Partial<GraphMessage> & { id: string };
    let m: Raw;
    let bodyOmitted = false;
    try {
      m = await this.json<Raw>(operation, "GET", this.messageUrl(id, `?$select=${MESSAGE_SELECT}`), { maxBytes: MESSAGE_MAX_BYTES, timeoutMs: TRANSFER_TIMEOUT_MS });
    } catch (err) {
      if (!(err instanceof GraphError) || err.kind !== "too_large") throw err;
      m = await this.json<Raw>(operation, "GET", this.messageUrl(id, `?$select=${MESSAGE_SELECT_WITHOUT_BODY}`));
      bodyOmitted = true;
    }
    return {
      id: m.id,
      internetMessageId: m.internetMessageId ?? null,
      conversationId: m.conversationId ?? null,
      subject: m.subject ?? null,
      from: m.from ?? null,
      sender: m.sender ?? null,
      toRecipients: m.toRecipients ?? [],
      ccRecipients: m.ccRecipients ?? [],
      replyTo: m.replyTo ?? [],
      receivedDateTime: m.receivedDateTime ?? null,
      sentDateTime: m.sentDateTime ?? null,
      hasAttachments: m.hasAttachments === true,
      isDraft: m.isDraft === true,
      isRead: m.isRead === true,
      body: bodyOmitted ? null : (m.body ?? null),
      uniqueBody: bodyOmitted ? null : (m.uniqueBody ?? null),
      internetMessageHeaders: Array.isArray(m.internetMessageHeaders) ? m.internetMessageHeaders.filter((h) => typeof h?.name === "string" && typeof h?.value === "string") : [],
      parentFolderId: m.parentFolderId ?? null,
      bodyOmitted,
    };
  }

  /** Zustand einer Nachricht (Entwurf oder gesendet); `null`, wenn sie unter dieser Kennung nicht (mehr) existiert. */
  async getMessageState(id: string): Promise<GraphMessageState | null> {
    try {
      const m = await this.json<Partial<GraphMessageState> & { id: string }>("Nachrichtenstatus lesen", "GET", this.messageUrl(id, `?$select=${STATE_SELECT}`));
      return { id: m.id, isDraft: m.isDraft === true, internetMessageId: m.internetMessageId ?? null, conversationId: m.conversationId ?? null, sentDateTime: m.sentDateTime ?? null, parentFolderId: m.parentFolderId ?? null };
    } catch (err) {
      if (isGraphNotFound(err)) return null;
      throw err;
    }
  }

  /** Anhänge einer Nachricht – ohne Inhalte (kein Base64-Ballast), über alle Seiten. */
  async listAttachments(messageId: string, limit = 200): Promise<GraphAttachmentInfo[]> {
    const result: GraphAttachmentInfo[] = [];
    let url: string | null = this.messageUrl(messageId, `/attachments?$select=${ATTACHMENT_SELECT}`);
    for (let pages = 0; url && result.length < limit && pages < MAX_ATTACHMENT_PAGES; pages++) {
      const page: { value?: Record<string, unknown>[]; "@odata.nextLink"?: string } = await this.json("Anhänge auflisten", "GET", url);
      for (const raw of page.value ?? []) {
        result.push({
          id: String(raw.id),
          kind: attachmentKind(raw["@odata.type"]),
          name: typeof raw.name === "string" ? raw.name : "",
          contentType: typeof raw.contentType === "string" ? raw.contentType : null,
          size: typeof raw.size === "number" ? raw.size : 0,
          isInline: raw.isInline === true,
        });
      }
      url = page["@odata.nextLink"] ?? null;
    }
    return result.slice(0, limit);
  }

  /** Liest eine Antwort vollständig, bricht aber ab, sobald sie größer als `maxBytes` wird (gemeldete Größen sind nur Hinweise). */
  private async readLimited(res: Response, maxBytes: number, operation: string, tooLargeMessage = "Der Anhang ist größer als erlaubt."): Promise<Buffer> {
    if (!res.body) return Buffer.alloc(0);
    const reader = res.body.getReader();
    const chunks: Uint8Array[] = [];
    let total = 0;
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > maxBytes) {
        await reader.cancel().catch(() => undefined);
        throw new GraphError("too_large", tooLargeMessage, { operation });
      }
      chunks.push(value);
    }
    return Buffer.concat(chunks, total);
  }

  /** Rohinhalt eines Dateianhangs (`/$value`). */
  async downloadAttachment(messageId: string, attachmentId: string, maxBytes: number): Promise<Buffer> {
    const operation = "Anhang laden";
    const res = await this.call(operation, "GET", this.messageUrl(messageId, `/attachments/${encodeURIComponent(attachmentId)}/$value`), { headers: { accept: "*/*" }, timeoutMs: TRANSFER_TIMEOUT_MS });
    return this.readLimited(res, maxBytes, operation);
  }

  /**
   * Dateianhang samt Content-ID (Eigenschaft des abgeleiteten Typs `fileAttachment`, Inhalt Base64-kodiert).
   * Für eingebettete Bilder: Nur über die Content-ID lässt sich ein `cid:`-Verweis im Text zuordnen.
   */
  async getFileAttachment(messageId: string, attachmentId: string, maxBytes: number): Promise<{ contentId: string | null; data: Buffer }> {
    const operation = "Anhang laden";
    const res = await this.call(operation, "GET", this.messageUrl(messageId, `/attachments/${encodeURIComponent(attachmentId)}`), { timeoutMs: TRANSFER_TIMEOUT_MS });
    // Base64 vergrößert den Inhalt um ein Drittel; dazu etwas Platz für die übrigen Felder.
    const raw = await this.readLimited(res, Math.ceil(maxBytes * 1.4) + 16_384, operation);
    let parsed: { contentId?: unknown; contentBytes?: unknown };
    try {
      parsed = JSON.parse(raw.toString("utf8")) as typeof parsed;
    } catch {
      throw new GraphError("unexpected", "Microsoft Graph hat eine unlesbare Antwort geliefert.", { operation, status: res.status });
    }
    if (typeof parsed.contentBytes !== "string") throw new GraphError("rejected", "Der Anhang ist kein Dateianhang.", { operation });
    const data = Buffer.from(parsed.contentBytes, "base64");
    if (data.length > maxBytes) throw new GraphError("too_large", "Der Anhang ist größer als erlaubt.", { operation });
    return { contentId: typeof parsed.contentId === "string" && parsed.contentId.trim() ? parsed.contentId : null, data };
  }

  /** Markiert eine Nachricht als gelesen (Mail.ReadWrite). */
  async markRead(id: string): Promise<void> {
    await this.json("Nachricht als gelesen markieren", "PATCH", this.messageUrl(id), { json: { isRead: true } });
  }

  // ───────────────────────────── Senden ─────────────────────────────

  private draftPayload(content: GraphDraftContent): Record<string, unknown> {
    return {
      subject: content.subject,
      body: { contentType: "HTML", content: content.bodyHtml },
      toRecipients: content.to.map(recipient),
      ccRecipients: content.cc.map(recipient),
      bccRecipients: [],
      replyTo: [],
    };
  }

  /** Neuer Entwurf im Postfach (Mail.ReadWrite). Eigene Kopfzeilen sind nur mit Präfix `x-` zulässig. */
  async createDraft(content: GraphDraftContent, marker: string, extraHeaders: readonly GraphHeader[] = []): Promise<{ id: string }> {
    const created = await this.json<{ id: string }>("Entwurf anlegen", "POST", `${this.userBase}/messages`, {
      json: { ...this.draftPayload(content), internetMessageHeaders: [{ name: SERVICEDESK_HEADER, value: marker }, ...extraHeaders] },
      // Nicht idempotent: Eine Wiederholung nach unklarem Ausgang könnte einen zweiten (nie gesendeten) Entwurf hinterlassen.
      retry: "throttle-only",
      mailboxScope: true,
    });
    return { id: created.id };
  }

  /**
   * Antwortentwurf auf eine vorhandene Nachricht (Mail.ReadWrite): Exchange setzt In-Reply-To/References und
   * hält die Unterhaltung zusammen. Empfänger, Betreff und Text werden anschließend ausdrücklich gesetzt.
   */
  async createReplyDraft(replyToMessageId: string): Promise<{ id: string }> {
    const created = await this.json<{ id: string }>("Antwortentwurf anlegen", "POST", this.messageUrl(replyToMessageId, "/createReply"), { retry: "throttle-only" });
    return { id: created.id };
  }

  /** Setzt Betreff, Text und Empfänger eines Entwurfs vollständig (kein zitierter Verlauf, keine automatisch gewählten Empfänger). */
  async updateDraft(id: string, content: GraphDraftContent): Promise<void> {
    await this.json("Entwurf aktualisieren", "PATCH", this.messageUrl(id), { json: this.draftPayload(content) });
  }

  /**
   * Kennzeichnet einen Antwortentwurf mit der Kopfzeile `x-servicedesk-message`. `createReply` übernimmt
   * `internetMessageHeaders` nicht; die Kopfzeile wird deshalb als benannte Eigenschaft gesetzt.
   */
  async tagDraft(id: string, marker: string, extraHeaders: readonly GraphHeader[] = []): Promise<void> {
    const headers = [{ name: SERVICEDESK_HEADER, value: marker }, ...extraHeaders];
    await this.json("Entwurf kennzeichnen", "PATCH", this.messageUrl(id), {
      json: { singleValueExtendedProperties: headers.map((h) => ({ id: `String ${INTERNET_HEADERS_PROPERTY_SET} Name ${h.name}`, value: h.value })) },
    });
  }

  async deleteAttachment(messageId: string, attachmentId: string): Promise<void> {
    try {
      await this.json("Anhang entfernen", "DELETE", this.messageUrl(messageId, `/attachments/${encodeURIComponent(attachmentId)}`));
    } catch (err) {
      if (!isGraphNotFound(err)) throw err;
    }
  }

  /**
   * Hängt eine Datei an einen Entwurf an: unter 3 MB direkt, ab 3 MB über eine Upload-Sitzung (bis 150 MB).
   * Ob „3 MB“ dezimal oder binär gemeint ist, lässt die Dokumentation offen – ebenso, wie Graph eine Upload-Sitzung
   * für eine zu kleine Datei ablehnt. Im schmalen Bereich dazwischen (3.000.000 bis 3.145.727 Bytes) wird deshalb
   * zuerst die Upload-Sitzung versucht und – lehnt Graph sie ab – direkt angehängt.
   */
  async addAttachment(messageId: string, file: { name: string; contentType: string; data: Buffer; contentId?: string }): Promise<void> {
    const size = file.data.length;
    if (size > UPLOAD_SESSION_MAX_BYTES) {
      throw new GraphError("too_large", `Der Anhang „${file.name}“ ist größer als 150 MB und kann nicht per E-Mail gesendet werden.`, { operation: "Anhang hochladen" });
    }
    if (size < DIRECT_ATTACHMENT_DECIMAL_LIMIT_BYTES) return this.postAttachment(messageId, file);
    try {
      await this.uploadLargeAttachment(messageId, file);
    } catch (err) {
      const sessionRejected = err instanceof GraphError && (err.kind === "rejected" || err.kind === "too_large");
      if (!sessionRejected || size >= DIRECT_ATTACHMENT_LIMIT_BYTES) throw err;
      await this.postAttachment(messageId, file);
    }
  }

  private async postAttachment(messageId: string, file: { name: string; contentType: string; data: Buffer; contentId?: string }): Promise<void> {
    await this.json("Anhang hinzufügen", "POST", this.messageUrl(messageId, "/attachments"), {
      // Mit `contentId`: eingebettetes Bild (im Text als `cid:…`), z. B. das Logo der Signatur – kein sichtbarer Anhang.
      json: {
        "@odata.type": "#microsoft.graph.fileAttachment",
        name: file.name,
        contentType: file.contentType,
        contentBytes: file.data.toString("base64"),
        ...(file.contentId ? { isInline: true, contentId: file.contentId } : {}),
      },
      retry: "throttle-only",
      timeoutMs: TRANSFER_TIMEOUT_MS,
    });
  }

  private async uploadLargeAttachment(messageId: string, file: { name: string; contentType: string; data: Buffer }): Promise<void> {
    const operation = "Anhang hochladen";
    const session = await this.json<{ uploadUrl?: string }>(operation, "POST", this.messageUrl(messageId, "/attachments/createUploadSession"), {
      json: { AttachmentItem: { attachmentType: "file", name: file.name, size: file.data.length, contentType: file.contentType } },
      retry: "throttle-only",
    });
    const uploadUrl = session.uploadUrl;
    let target: URL;
    try {
      target = new URL(uploadUrl ?? "");
    } catch {
      throw new GraphError("unexpected", "Microsoft Graph hat keine gültige Upload-Adresse geliefert.", { operation });
    }
    // Die Upload-Adresse ist vorab autorisiert und liegt bei Microsoft auf einem anderen Host (outlook.office.com).
    // Inhalte gehen nur verschlüsselt dorthin – außer der Graph-Endpunkt selbst ist ein lokaler Testserver.
    if (target.protocol !== "https:" && this.origin.startsWith("https:")) {
      throw new GraphError("unexpected", "Microsoft Graph hat eine unverschlüsselte Upload-Adresse geliefert; der Upload wurde abgebrochen.", { operation });
    }
    const total = file.data.length;
    for (let start = 0; start < total; start += UPLOAD_CHUNK_BYTES) {
      const end = Math.min(start + UPLOAD_CHUNK_BYTES, total);
      const chunk = file.data.subarray(start, end);
      let res: Response;
      try {
        // Ohne Authorization-Header: Die Adresse enthält ihr eigenes Token; unser Zugriffstoken verlässt Graph nicht.
        res = await this.fetchImpl(target, {
          method: "PUT",
          // Content-Length ergibt sich aus dem Anfragetext.
          headers: { "content-type": "application/octet-stream", "content-range": `bytes ${start}-${end - 1}/${total}` },
          body: new Uint8Array(chunk),
          signal: AbortSignal.timeout(TRANSFER_TIMEOUT_MS),
        });
      } catch (err) {
        throw new GraphError("network", `Der Upload des Anhangs „${file.name}“ ist fehlgeschlagen (${describeNetworkError(err)}).`, { operation });
      }
      if (!res.ok) {
        const error = await readGraphError(res);
        const transient = res.status === 429 || res.status >= 500;
        throw new GraphError(transient ? "unavailable" : "rejected", `Der Upload des Anhangs „${file.name}“ wurde abgelehnt (${res.status}${codeSuffix(error.code)}).`, {
          operation,
          status: res.status,
          code: error.code,
          retryAfterMs: parseRetryAfter(res.headers.get("retry-after"), Date.now()),
        });
      }
      await res.arrayBuffer().catch(() => undefined);
    }
  }

  /**
   * Sendet einen Entwurf (Mail.Send). Antwort 202: Exchange hat die Nachricht angenommen; die Kopie in
   * „Gesendete Elemente“ entsteht erst danach und ist unter derselben unveränderlichen Kennung abrufbar.
   * Bewusst ohne Wiederholung bei unklarem Ausgang (Netzwerkfehler, 5xx) – den klärt der Aufrufer über
   * `getMessageState`. Nur eine Drosselung (429) wird innerhalb des Aufrufs abgewartet.
   */
  async sendDraft(id: string): Promise<void> {
    // Ohne Anfragetext; `Content-Length: 0` setzt die Laufzeit bei POST ohne Text selbst.
    await this.call("Entwurf senden", "POST", this.messageUrl(id, "/send"), { retry: "throttle-429", timeoutMs: 60_000 });
  }

  /**
   * Sendet eine einfache E-Mail aus dem Postfach in einem Schritt (`sendMail`, Mail.Send) – ohne Entwurf und ohne Kopie in
   * „Gesendete Elemente“. Nur für Benachrichtigungen an Mitarbeiter (modules/notifications/staff-mail.ts), nie für
   * Antworten an Kunden: Diese laufen über die wiederaufsetzbare Zustandsmaschine in outbound.ts.
   * Wie `sendDraft` ohne Wiederholung bei unklarem Ausgang; nur eine Drosselung (429) wird abgewartet.
   */
  async sendMail(
    content: { to: string; subject: string; bodyHtml: string; inlineImages?: readonly { name: string; contentType: string; data: Buffer; contentId: string }[] },
    marker: string,
    extraHeaders: readonly GraphHeader[] = [],
  ): Promise<void> {
    await this.call("E-Mail senden", "POST", `${this.userBase}/sendMail`, {
      json: {
        message: {
          subject: content.subject,
          body: { contentType: "HTML", content: content.bodyHtml },
          toRecipients: [recipient({ address: content.to })],
          // Eingebettete Bilder (im Text als `cid:…`), z. B. das Logo im Kopf – kein sichtbarer Anhang.
          ...(content.inlineImages?.length
            ? {
                attachments: content.inlineImages.map((image) => ({
                  "@odata.type": "#microsoft.graph.fileAttachment",
                  name: image.name,
                  contentType: image.contentType,
                  contentBytes: image.data.toString("base64"),
                  isInline: true,
                  contentId: image.contentId,
                })),
              }
            : {}),
          internetMessageHeaders: [{ name: SERVICEDESK_HEADER, value: marker }, ...extraHeaders],
        },
        saveToSentItems: false,
      },
      retry: "throttle-429",
      mailboxScope: true,
    });
  }

  /** Löscht eine Nachricht (nur für eigene, nie gesendete Entwürfe verwendet). Benötigt Mail.ReadWrite. */
  async deleteMessage(id: string): Promise<void> {
    await this.json("Entwurf löschen", "DELETE", this.messageUrl(id));
  }

  /** Legt einen leeren Entwurf an und löscht ihn wieder – prüft den Schreibzugriff, ohne etwas zu senden. */
  async probeDraftWrite(): Promise<{ deleted: boolean }> {
    const created = await this.json<{ id: string }>("Testentwurf anlegen", "POST", `${this.userBase}/messages`, {
      json: { subject: "ServiceDesk-Verbindungstest (kann gelöscht werden)", body: { contentType: "Text", content: "Dieser Entwurf wurde vom Verbindungstest des ServiceDesk angelegt und wird sofort wieder gelöscht." } },
      retry: "throttle-only",
      mailboxScope: true,
    });
    try {
      await this.deleteMessage(created.id);
      return { deleted: true };
    } catch (err) {
      logger.warn({ err: err instanceof Error ? err.message : String(err) }, "Testentwurf konnte nicht gelöscht werden");
      return { deleted: false };
    }
  }
}

function codeSuffix(code: string | undefined): string {
  return code ? ` ${code}` : "";
}

function isTimeout(err: unknown): boolean {
  return err instanceof Error && (err.name === "TimeoutError" || err.name === "AbortError");
}

function describeNetworkError(err: unknown): string {
  if (err instanceof Error) {
    if (isTimeout(err)) return "Zeitüberschreitung";
    const cause = (err as { cause?: { code?: string; message?: string } }).cause;
    return cause?.code ?? cause?.message ?? err.message;
  }
  return "Netzwerkfehler";
}

async function readGraphError(res: Response): Promise<{ code?: string; message?: string }> {
  try {
    const body = (await res.json()) as { error?: { code?: string; message?: string; innerError?: { code?: string }; innererror?: { code?: string } } };
    return { code: body.error?.code, message: body.error?.message };
  } catch {
    return {};
  }
}
