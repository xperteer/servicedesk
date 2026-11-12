import { randomBytes, randomUUID } from "node:crypto";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";

/**
 * Nachbau von Microsoft Graph (Postfach) und der Microsoft-Anmeldung – AUSSCHLIESSLICH für Tests.
 * Der Produktivcode spricht immer mit dem echten Graph; in Tests zeigen MAIL_GRAPH_BASE_URL und
 * MAIL_LOGIN_BASE_URL auf diesen Server.
 *
 * Nachgebildetes Verhalten (laut Dokumentation auf learn.microsoft.com):
 *  - Client-Credentials-Token, 401 bei unbekanntem/abgelaufenem Token;
 *  - Delta-Abfrage des Posteingangs mit Seiten (@odata.nextLink), Abschluss (@odata.deltaLink), `@removed`,
 *    Änderungen alter Nachrichten (gelesen/ungelesen) und verworfenem Stand (410);
 *  - unveränderliche IDs: Ein Entwurf behält seine ID, wenn er gesendet wird und in „Gesendete Elemente“ wandert;
 *  - `internetMessageHeaders` und `uniqueBody` nur mit `$select`;
 *  - Anhänge: Liste ohne Inhalte, `/$value`, JSON mit `contentBytes`, direktes Anhängen nur unter 3 MB,
 *    Upload-Sitzung ab 3 MB (PUT ohne Authorization-Header, Bereiche in Reihenfolge, höchstens 4 MB je Anfrage);
 *  - `createReply` übernimmt Unterhaltung und Verweise, schlägt Empfänger vor und zitiert die Vorlage;
 *  - Fehlereinspeisung: 429 mit Retry-After, 401, 403, 404, 5xx, Verbindungsabbruch nach ausgeführter Aktion und
 *    Fehlerantwort nach ausgeführter Aktion (z. B. ein Gateway meldet 503, obwohl Exchange die Nachricht angenommen hat);
 *  - abgelaufener Delta-Stand: 410 Gone oder – ebenfalls dokumentiert – ein 40X-Fehler mit dem Code `syncStateNotFound`.
 *
 * Quellen: message-delta, delta-query-overview, outlook-immutable-id, message-createreply, user-post-messages,
 * message-update, message-send, message-post-attachments, attachment-createuploadsession, outlook-large-attachments,
 * attachment-get und v2-oauth2-client-creds-grant-flow auf learn.microsoft.com.
 */

type Recipient = { emailAddress: { address: string; name?: string } };
type Body = { contentType: "html" | "text"; content: string };
type Header = { name: string; value: string };

export type FakeAttachment = {
  id: string;
  kind: "file" | "item" | "reference";
  name: string;
  contentType: string;
  isInline: boolean;
  contentId: string | null;
  data: Buffer;
  /** Gemeldete Größe, falls sie von der tatsächlichen abweichen soll. */
  reportedSize?: number;
};

export type FakeMessage = {
  id: string;
  folder: "inbox" | "drafts" | "sentitems";
  isDraft: boolean;
  isRead: boolean;
  subject: string;
  from: Recipient | null;
  toRecipients: Recipient[];
  ccRecipients: Recipient[];
  bccRecipients: Recipient[];
  replyTo: Recipient[];
  body: Body;
  uniqueBody: Body | null;
  internetMessageId: string | null;
  conversationId: string;
  inReplyTo: string | null;
  references: string[];
  headers: Header[];
  customHeaders: Header[];
  receivedDateTime: string;
  sentDateTime: string | null;
  attachments: FakeAttachment[];
  /** Anzahl der Abrufe, die nach dem Senden noch mit 404 beantwortet werden (Kopie in „Gesendete Elemente“ entsteht verzögert). */
  hiddenGets: number;
  /** Aus welcher Nachricht der Entwurf per createReply entstand. */
  replyToId: string | null;
};

export type DeliverInput = {
  from: string | { address: string; name?: string } | null;
  to?: string[];
  cc?: string[];
  replyTo?: string;
  subject: string;
  html?: string;
  text?: string;
  /** Neuer Teil der Nachricht (ohne zitierten Verlauf); Standard: der ganze Inhalt. */
  uniqueHtml?: string;
  headers?: Record<string, string>;
  inReplyTo?: string;
  references?: string[];
  conversationId?: string;
  internetMessageId?: string;
  receivedAt?: Date;
  attachments?: (Partial<FakeAttachment> & { name: string })[];
  isDraft?: boolean;
};

/** Über `sendMail` gesendete E-Mail (Benachrichtigungen an Mitarbeiter) – kein Entwurf, keine Kopie im Postfach. */
export type DirectMail = { to: string[]; subject: string; bodyHtml: string; headers: Header[]; saveToSentItems: boolean };

export type SentMail = { id: string; to: string[]; cc: string[]; bcc: string[]; subject: string; bodyHtml: string; attachments: { name: string; size: number; contentType: string }[]; inlineContentIds: (string | null)[]; headers: Header[]; internetMessageId: string; conversationId: string; inReplyTo: string | null; replyToId: string | null };

type FailureRule = {
  method?: string;
  path: RegExp;
  status: number;
  code?: string;
  retryAfter?: number;
  times: number;
  /** Aktion ausführen, dann die Verbindung ohne Antwort trennen. */
  dropAfterEffect?: boolean;
  /** Aktion ausführen, dann mit dem Fehler `status` antworten. */
  afterEffect?: boolean;
};
type RequestHook = { method?: string; path: RegExp; run: () => Promise<void> | void };
type RequestLog = { method: string; path: string; query: string; headers: IncomingMessage["headers"] };

const INTERNET_HEADERS_SET = "{00020386-0000-0000-c000-000000000046}";
const DIRECT_LIMIT = 3 * 1024 * 1024;
const CHUNK_LIMIT = 4 * 1024 * 1024;

function newId(prefix = "AAkALg"): string {
  return `${prefix}${randomBytes(24).toString("base64url")}`;
}

function recipient(value: string | { address: string; name?: string }): Recipient {
  return typeof value === "string" ? { emailAddress: { address: value } } : { emailAddress: { address: value.address, ...(value.name ? { name: value.name } : {}) } };
}

export class FakeGraph {
  readonly mailbox: string;
  readonly tenantId = "11111111-2222-3333-4444-555555555555";
  readonly clientId = "aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee";
  clientSecret = "fake-secret-für-tests";
  /** `roles`-Anspruch der ausgestellten Token. */
  tokenRoles: string[] = ["Mail.ReadWrite", "Mail.Send"];
  tokenLifetimeSeconds = 3600;

  readonly messages = new Map<string, FakeMessage>();
  readonly sent: SentMail[] = [];
  /** Über `sendMail` gesendet (Benachrichtigungen an Mitarbeiter). */
  readonly directMails: DirectMail[] = [];
  readonly requests: RequestLog[] = [];
  tokenRequests = 0;
  /** Nach dem Senden so viele Abrufe mit 404 beantworten. */
  hideSentForGets = 0;
  /** Eigene Kopie in den Posteingang zustellen, wenn das Postfach selbst Empfänger ist. */
  loopback = true;
  /** Alle Zugriffe auf das Postfach mit 403 ablehnen. */
  forbidden = false;

  private server: Server | undefined;
  private port = 0;
  private readonly tokens = new Set<string>();
  private readonly failures: FailureRule[] = [];
  private readonly hooks: RequestHook[] = [];
  private deltaExpiry: "gone" | "syncStateNotFound" = "gone";
  private changeSeq = 0;
  private readonly changes: { seq: number; id: string; removed: boolean }[] = [];
  private readonly deltaPages = new Map<string, { items: Record<string, unknown>[]; finalSeq: number; select: string[] | null }>();
  private readonly deltaTokens = new Map<string, { seq: number; select: string[] | null }>();
  private readonly uploads = new Map<string, { messageId: string; name: string; contentType: string; size: number; received: Buffer[]; next: number }>();

  constructor(mailbox = "support@xperteer.example") {
    this.mailbox = mailbox.toLowerCase();
  }

  // ───────────────────────────── Lebenszyklus ─────────────────────────────

  /** `port` 0 (Standard): freier Port. Ein fester Port dient den End-to-End-Tests, deren Webserver die Adresse vorab kennen muss. */
  async start(port = 0): Promise<void> {
    this.server = createServer((req, res) => {
      this.handle(req, res).catch((err: unknown) => {
        if (!res.headersSent) this.json(res, 500, { error: { code: "FakeServerError", message: err instanceof Error ? err.message : String(err) } });
        else res.end();
      });
    });
    await new Promise<void>((resolve, reject) => {
      this.server!.once("error", reject);
      this.server!.listen(port, "127.0.0.1", resolve);
    });
    this.port = (this.server.address() as AddressInfo).port;
  }

  async stop(): Promise<void> {
    this.server?.closeAllConnections();
    await new Promise<void>((resolve) => (this.server ? this.server.close(() => resolve()) : resolve()));
  }

  get origin(): string {
    return `http://127.0.0.1:${this.port}`;
  }
  get graphBaseUrl(): string {
    return `${this.origin}/v1.0`;
  }
  get loginBaseUrl(): string {
    return this.origin;
  }

  /** Umgebungsvariablen, mit denen die Anwendung diesen Server verwendet. */
  env(): Record<string, string> {
    return {
      MAIL_MAILBOX: this.mailbox,
      MAIL_GRAPH_TENANT_ID: this.tenantId,
      MAIL_GRAPH_CLIENT_ID: this.clientId,
      MAIL_GRAPH_CLIENT_SECRET: this.clientSecret,
      MAIL_GRAPH_BASE_URL: this.graphBaseUrl,
      MAIL_LOGIN_BASE_URL: this.loginBaseUrl,
    };
  }

  // ───────────────────────────── Steuerung durch Tests ─────────────────────────────

  /** Stellt eine Nachricht in den Posteingang zu. */
  deliver(input: DeliverInput): FakeMessage {
    const id = newId();
    const internetMessageId = input.internetMessageId ?? `<${randomUUID()}@absender.example>`;
    const from = input.from === null ? null : recipient(input.from);
    const body: Body = input.html !== undefined ? { contentType: "html", content: input.html } : { contentType: "text", content: input.text ?? "" };
    const headers: Header[] = [
      { name: "Message-ID", value: internetMessageId },
      ...(from ? [{ name: "From", value: from.emailAddress.address }] : []),
      ...(input.inReplyTo ? [{ name: "In-Reply-To", value: input.inReplyTo }] : []),
      ...(input.references?.length ? [{ name: "References", value: input.references.join(" ") }] : []),
      ...(input.headers && Object.keys(input.headers).some((h) => h.toLowerCase() === "content-type") ? [] : [{ name: "Content-Type", value: input.html !== undefined ? "text/html; charset=utf-8" : "text/plain; charset=utf-8" }]),
      ...Object.entries(input.headers ?? {}).map(([name, value]) => ({ name, value })),
    ];
    const message: FakeMessage = {
      id,
      folder: "inbox",
      isDraft: input.isDraft ?? false,
      isRead: false,
      subject: input.subject,
      from,
      toRecipients: (input.to ?? [this.mailbox]).map(recipient),
      ccRecipients: (input.cc ?? []).map(recipient),
      bccRecipients: [],
      replyTo: input.replyTo ? [recipient(input.replyTo)] : [],
      body,
      uniqueBody: input.uniqueHtml !== undefined ? { contentType: "html", content: input.uniqueHtml } : null,
      internetMessageId,
      conversationId: input.conversationId ?? newId("AAQkConv"),
      inReplyTo: input.inReplyTo ?? null,
      references: input.references ?? [],
      headers,
      customHeaders: [],
      receivedDateTime: (input.receivedAt ?? new Date()).toISOString().replace(/\.\d{3}Z$/, "Z"),
      sentDateTime: (input.receivedAt ?? new Date()).toISOString().replace(/\.\d{3}Z$/, "Z"),
      attachments: (input.attachments ?? []).map((a) => ({
        id: newId("AAMkAtt"),
        kind: a.kind ?? "file",
        name: a.name,
        contentType: a.contentType ?? "application/octet-stream",
        isInline: a.isInline ?? false,
        contentId: a.contentId ?? null,
        data: a.data ?? Buffer.alloc(0),
        reportedSize: a.reportedSize,
      })),
      hiddenGets: 0,
      replyToId: null,
    };
    this.messages.set(id, message);
    this.touch(id);
    return message;
  }

  /** Entfernt eine Nachricht aus dem Postfach (wie Löschen in Outlook). */
  remove(id: string): void {
    if (this.messages.delete(id)) this.touch(id, true);
  }

  /** Simuliert, dass jemand eine Nachricht in Outlook als (un)gelesen markiert – erscheint als Änderung in der Delta-Abfrage. */
  markReadState(id: string, isRead: boolean): void {
    const m = this.messages.get(id);
    if (!m) return;
    m.isRead = isRead;
    this.touch(id);
  }

  /** Nächste passende Anfrage(n) scheitern lassen. `dropAfterEffect`: Aktion ausführen, dann die Verbindung ohne Antwort trennen. */
  failNext(rule: Omit<FailureRule, "times"> & { times?: number }): void {
    this.failures.push({ ...rule, times: rule.times ?? 1 });
  }

  clearFailures(): void {
    this.failures.length = 0;
    this.hooks.length = 0;
  }

  /** Führt `run` einmalig aus, bevor die nächste passende Anfrage bearbeitet wird (z. B. um gleichzeitige Vorgänge nachzustellen). */
  onNext(match: { method?: string; path: RegExp }, run: () => Promise<void> | void): void {
    this.hooks.push({ ...match, run });
  }

  /** Alle ausgestellten Token ungültig machen (nächste Anfrage: 401). */
  revokeTokens(): void {
    this.tokens.clear();
  }

  /**
   * Gespeicherte Delta-Stände verwerfen. Die nächste Fortsetzung scheitert mit 410 Gone – oder, je nach `mode`, mit
   * einem 40X-Fehler und dem Code `syncStateNotFound` (beide Formen nennt die Dokumentation).
   */
  expireDeltaState(mode: "gone" | "syncStateNotFound" = "gone"): void {
    this.deltaTokens.clear();
    this.deltaPages.clear();
    this.deltaExpiry = mode;
  }

  drafts(): FakeMessage[] {
    return [...this.messages.values()].filter((m) => m.folder === "drafts");
  }

  requestsMatching(method: string, path: RegExp): RequestLog[] {
    return this.requests.filter((r) => r.method === method && path.test(r.path));
  }

  resetLog(): void {
    this.requests.length = 0;
  }

  // ───────────────────────────── HTTP ─────────────────────────────

  private touch(id: string, removed = false): void {
    this.changes.push({ seq: ++this.changeSeq, id, removed });
  }

  private json(res: ServerResponse, status: number, body: unknown, headers: Record<string, string> = {}): void {
    const payload = body === undefined ? "" : JSON.stringify(body);
    res.writeHead(status, { "content-type": "application/json", "content-length": Buffer.byteLength(payload), ...headers });
    res.end(payload);
  }

  private error(res: ServerResponse, status: number, code: string, message = code, headers: Record<string, string> = {}): void {
    this.json(res, status, { error: { code, message, innerError: { "request-id": randomUUID(), date: new Date().toISOString() } } }, headers);
  }

  private async readBody(req: IncomingMessage): Promise<Buffer> {
    const chunks: Buffer[] = [];
    for await (const chunk of req) chunks.push(chunk as Buffer);
    return Buffer.concat(chunks);
  }

  private async handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const url = new URL(req.url ?? "/", this.origin);
    const method = req.method ?? "GET";
    const path = decodeURIComponent(url.pathname);

    // ── Anmeldung ──
    const tokenMatch = /^\/([^/]+)\/oauth2\/v2\.0\/token$/.exec(path);
    if (tokenMatch && method === "POST") {
      this.tokenRequests++;
      const form = new URLSearchParams((await this.readBody(req)).toString("utf8"));
      if (tokenMatch[1] !== this.tenantId) return this.json(res, 400, { error: "invalid_request", error_description: "AADSTS90002: Tenant not found.", error_codes: [90002] });
      if (form.get("client_id") !== this.clientId) return this.json(res, 400, { error: "unauthorized_client", error_description: "AADSTS700016: Application was not found in the directory.", error_codes: [700016] });
      if (form.get("client_secret") !== this.clientSecret) return this.json(res, 401, { error: "invalid_client", error_description: "AADSTS7000215: Invalid client secret provided.", error_codes: [7000215] });
      if (form.get("grant_type") !== "client_credentials" || form.get("scope") !== "https://graph.microsoft.com/.default") {
        return this.json(res, 400, { error: "invalid_scope", error_description: "AADSTS70011: The provided value for the input parameter 'scope' is not valid.", error_codes: [70011] });
      }
      const claims = Buffer.from(JSON.stringify({ aud: "https://graph.microsoft.com", roles: this.tokenRoles, jti: randomUUID() })).toString("base64url");
      const token = `eyJhbGciOiJub25lIn0.${claims}.fake`;
      this.tokens.add(token);
      return this.json(res, 200, { token_type: "Bearer", expires_in: this.tokenLifetimeSeconds, access_token: token });
    }

    // ── Upload-Sitzung (anderer „Host“: ohne Authorization-Header) ──
    const uploadMatch = /^\/upload\/([^/]+)$/.exec(path);
    if (uploadMatch) return this.handleUpload(req, res, uploadMatch[1]!);

    // ── Graph ──
    if (!path.startsWith("/v1.0/")) return this.error(res, 404, "FakeUnknownEndpoint", `Unbekannter Pfad ${path}`);
    this.requests.push({ method, path, query: url.search, headers: req.headers });

    const bearer = /^Bearer (.+)$/.exec(req.headers.authorization ?? "")?.[1];
    if (!bearer || !this.tokens.has(bearer)) return this.error(res, 401, "InvalidAuthenticationToken", "Access token has expired or is not yet valid.");
    if (!/IdType="ImmutableId"/.test(String(req.headers.prefer ?? ""))) return this.error(res, 400, "FakeMissingImmutableIdPreference", 'Jede Anfrage muss Prefer: IdType="ImmutableId" senden.');

    const hook = this.hooks.find((h) => (!h.method || h.method === method) && h.path.test(path));
    if (hook) {
      this.hooks.splice(this.hooks.indexOf(hook), 1);
      await hook.run();
    }

    const rule = this.failures.find((f) => (!f.method || f.method === method) && f.path.test(path));
    if (rule && !rule.dropAfterEffect && !rule.afterEffect) {
      if (--rule.times <= 0) this.failures.splice(this.failures.indexOf(rule), 1);
      await this.readBody(req);
      return this.error(res, rule.status, rule.code ?? (rule.status === 429 ? "TooManyRequests" : rule.status === 403 ? "ErrorAccessDenied" : "FakeInjectedError"), "Eingespeister Fehler", rule.retryAfter !== undefined ? { "retry-after": String(rule.retryAfter) } : {});
    }

    const userPrefix = `/v1.0/users/${this.mailbox}`;
    if (!path.toLowerCase().startsWith(userPrefix)) return this.error(res, 404, "ErrorInvalidUser", "The requested user is invalid.");
    if (this.forbidden) return this.error(res, 403, "ErrorAccessDenied", "Access is denied. Check credentials and try again.");
    const rest = path.slice(userPrefix.length);
    const raw = await this.readBody(req);
    const body = raw.length ? (JSON.parse(raw.toString("utf8")) as Record<string, unknown>) : {};

    const respond = (status: number, payload?: unknown, headers: Record<string, string> = {}) => {
      if (rule?.dropAfterEffect) {
        // Aktion wurde ausgeführt – die Antwort geht „verloren“ (Netzwerkabbruch aus Sicht des Aufrufers).
        if (--rule.times <= 0) this.failures.splice(this.failures.indexOf(rule), 1);
        res.destroy();
        return;
      }
      if (rule?.afterEffect) {
        // Aktion wurde ausgeführt – der Aufrufer erhält trotzdem eine Fehlerantwort.
        if (--rule.times <= 0) this.failures.splice(this.failures.indexOf(rule), 1);
        return this.error(res, rule.status, rule.code ?? "FakeInjectedError", "Eingespeister Fehler nach ausgeführter Aktion");
      }
      if (payload === undefined) {
        res.writeHead(status, { "content-length": 0, ...headers });
        res.end();
      } else this.json(res, status, payload, headers);
    };

    let m: RegExpExecArray | null;
    if ((m = /^\/mailFolders\/(inbox|drafts|sentitems)$/i.exec(rest)) && method === "GET") {
      const folder = m[1]!.toLowerCase() as FakeMessage["folder"];
      const items = [...this.messages.values()].filter((x) => x.folder === folder);
      return respond(200, { id: `folder-${folder}`, displayName: folder === "inbox" ? "Posteingang" : folder === "drafts" ? "Entwürfe" : "Gesendete Elemente", totalItemCount: items.length, unreadItemCount: items.filter((x) => !x.isRead).length });
    }
    if (/^\/mailFolders\/inbox\/messages\/delta$/i.test(rest) && method === "GET") return this.handleDelta(url, req, res);
    if (/^\/mailFolders\/inbox\/messages$/i.test(rest) && method === "GET") {
      const top = Number(url.searchParams.get("$top") ?? 10);
      return respond(200, { value: [...this.messages.values()].filter((x) => x.folder === "inbox").slice(0, top).map((x) => ({ id: x.id })) });
    }
    if (rest === "/messages" && method === "POST") return respond(201, this.view(this.createDraft(body), null));
    if (rest === "/sendMail" && method === "POST") {
      // sendMail: Nachricht in einem Schritt senden; mit saveToSentItems = false ohne Kopie im Postfach.
      const message = (body.message ?? {}) as { subject?: string; body?: Body; toRecipients?: Recipient[]; ccRecipients?: Recipient[]; internetMessageHeaders?: Header[] };
      const to = (message.toRecipients ?? []).map((r) => r.emailAddress.address);
      if (to.length === 0 || to.some((a) => a.endsWith("@invalid.example"))) return this.error(res, 400, "ErrorInvalidRecipients", "At least one recipient isn't valid.");
      const headers = message.internetMessageHeaders ?? [];
      if (headers.some((h) => !/^x-/i.test(h.name))) return this.error(res, 400, "InvalidInternetMessageHeader", "The internet message header name should start with 'x-' or 'X-'.");
      this.directMails.push({ to, subject: String(message.subject ?? ""), bodyHtml: String(message.body?.content ?? ""), headers, saveToSentItems: body.saveToSentItems !== false });
      return respond(202);
    }

    if ((m = /^\/messages\/([^/]+)(\/.*)?$/.exec(rest))) {
      const message = this.messages.get(m[1]!);
      const sub = m[2] ?? "";
      if (!message) return this.error(res, 404, "ErrorItemNotFound", "The specified object was not found in the store.");
      if (message.hiddenGets > 0 && method === "GET") {
        message.hiddenGets--;
        return this.error(res, 404, "ErrorItemNotFound", "The specified object was not found in the store.");
      }

      if (sub === "" && method === "GET") return respond(200, this.view(message, url.searchParams.get("$select")?.split(",") ?? null));
      if (sub === "" && method === "PATCH") return this.patchMessage(message, body, respond, res);
      if (sub === "" && method === "DELETE") {
        this.remove(message.id);
        return respond(204);
      }
      if (sub === "/createReply" && method === "POST") return respond(201, this.view(this.createReply(message), null));
      if (sub === "/send" && method === "POST") {
        if (!message.isDraft) return this.error(res, 400, "ErrorInvalidOperation", "Only draft messages can be sent.");
        if (req.headers["content-length"] !== "0") return this.error(res, 400, "FakeContentLengthRequired", "send erwartet Content-Length: 0 ohne Anfragetext.");
        if (message.toRecipients.length === 0) return this.error(res, 400, "ErrorInvalidRecipients", "At least one recipient isn't valid.");
        if (message.toRecipients.some((r) => r.emailAddress.address.endsWith("@invalid.example"))) return this.error(res, 400, "ErrorInvalidRecipients", "At least one recipient isn't valid.");
        this.send(message);
        return respond(202);
      }
      if (sub === "/attachments" && method === "GET") {
        const select = url.searchParams.get("$select")?.split(",") ?? null;
        return respond(200, { value: message.attachments.map((a) => this.attachmentView(a, select, false)) });
      }
      if (sub === "/attachments" && method === "POST") {
        if (!message.isDraft) return this.error(res, 400, "ErrorInvalidOperation", "Attachments can only be added to drafts.");
        const data = Buffer.from(String(body.contentBytes ?? ""), "base64");
        if (data.length >= DIRECT_LIMIT) return this.error(res, 413, "ErrorMessageSizeExceeded", "The attachment is too large; use an upload session.");
        const attachment: FakeAttachment = { id: newId("AAMkAtt"), kind: "file", name: String(body.name ?? ""), contentType: String(body.contentType ?? "application/octet-stream"), isInline: body.isInline === true, contentId: typeof body.contentId === "string" ? body.contentId : null, data };
        message.attachments.push(attachment);
        return respond(201, this.attachmentView(attachment, null, true));
      }
      if (sub === "/attachments/createUploadSession" && method === "POST") {
        const item = (body.AttachmentItem ?? {}) as { name?: string; size?: number; contentType?: string; attachmentType?: string };
        if (!message.isDraft) return this.error(res, 400, "ErrorInvalidOperation", "Attachments can only be added to drafts.");
        if (item.attachmentType !== "file" || !item.name || typeof item.size !== "number") return this.error(res, 400, "ErrorInvalidRequest", "AttachmentItem requires attachmentType, name and size.");
        if (item.size < DIRECT_LIMIT) return this.error(res, 400, "ErrorAttachmentSizeShouldNotBeLessThanMinimumSize", "Attachment size must be greater than the minimum size.");
        const sessionId = randomUUID();
        this.uploads.set(sessionId, { messageId: message.id, name: item.name, contentType: item.contentType ?? "application/octet-stream", size: item.size, received: [], next: 0 });
        return respond(201, { uploadUrl: `${this.origin}/upload/${sessionId}?authtoken=vorab-autorisiert`, expirationDateTime: new Date(Date.now() + 3_600_000).toISOString(), nextExpectedRanges: ["0-"] });
      }
      if ((m = /^\/attachments\/([^/]+)(\/\$value)?$/.exec(sub))) {
        const attachment = message.attachments.find((a) => a.id === m![1]);
        if (!attachment) return this.error(res, 404, "ErrorItemNotFound", "The specified attachment was not found.");
        if (method === "DELETE") {
          message.attachments.splice(message.attachments.indexOf(attachment), 1);
          return respond(204);
        }
        if (method === "GET" && m[2]) {
          if (attachment.kind === "reference") return this.error(res, 405, "ErrorInvalidOperation", "$value is not supported for reference attachments.");
          res.writeHead(200, { "content-type": attachment.kind === "item" ? "message/rfc822" : attachment.contentType, "content-length": attachment.data.length });
          res.end(attachment.data);
          return;
        }
        if (method === "GET") return respond(200, this.attachmentView(attachment, url.searchParams.get("$select")?.split(",") ?? null, true));
      }
    }
    return this.error(res, 400, "FakeUnsupportedRequest", `Nicht nachgebildet: ${method} ${path}`);
  }

  // ───────────────────────────── Nachrichten ─────────────────────────────

  private view(message: FakeMessage, select: string[] | null): Record<string, unknown> {
    const all: Record<string, unknown> = {
      id: message.id,
      internetMessageId: message.internetMessageId,
      conversationId: message.conversationId,
      subject: message.subject,
      from: message.from,
      sender: message.from,
      toRecipients: message.toRecipients,
      ccRecipients: message.ccRecipients,
      bccRecipients: message.bccRecipients,
      replyTo: message.replyTo,
      receivedDateTime: message.receivedDateTime,
      sentDateTime: message.sentDateTime,
      hasAttachments: message.attachments.some((a) => !a.isInline),
      isDraft: message.isDraft,
      isRead: message.isRead,
      body: message.body,
      bodyPreview: message.body.content.replace(/<[^>]+>/g, " ").slice(0, 255),
      parentFolderId: `folder-${message.folder}`,
    };
    // Nur auf ausdrückliche Anforderung – wie bei Graph.
    const optional: Record<string, unknown> = { internetMessageHeaders: [...message.headers, ...message.customHeaders], uniqueBody: message.uniqueBody ?? message.body };
    const result: Record<string, unknown> = { "@odata.etag": 'W/"fake"', id: message.id };
    for (const key of select ?? Object.keys(all)) {
      if (key in all) result[key] = all[key];
      else if (select && key in optional) result[key] = optional[key];
    }
    return result;
  }

  private attachmentView(a: FakeAttachment, select: string[] | null, withContent: boolean): Record<string, unknown> {
    const type = a.kind === "file" ? "#microsoft.graph.fileAttachment" : a.kind === "item" ? "#microsoft.graph.itemAttachment" : "#microsoft.graph.referenceAttachment";
    const base: Record<string, unknown> = { id: a.id, name: a.name, contentType: a.contentType, size: a.reportedSize ?? a.data.length, isInline: a.isInline, lastModifiedDateTime: new Date().toISOString() };
    const result: Record<string, unknown> = { "@odata.type": type, id: a.id };
    for (const key of select ?? Object.keys(base)) if (key in base) result[key] = base[key];
    if (!select && a.kind === "file") {
      result.contentId = a.contentId;
      result.contentLocation = null;
      if (withContent) result.contentBytes = a.data.toString("base64");
    }
    return result;
  }

  private applyDraftFields(message: FakeMessage, body: Record<string, unknown>): void {
    if (typeof body.subject === "string") message.subject = body.subject;
    if (body.body && typeof body.body === "object") {
      const b = body.body as { contentType?: string; content?: string };
      message.body = { contentType: (b.contentType ?? "html").toLowerCase() === "text" ? "text" : "html", content: b.content ?? "" };
      message.uniqueBody = null;
    }
    for (const field of ["toRecipients", "ccRecipients", "bccRecipients", "replyTo"] as const) {
      if (Array.isArray(body[field])) message[field] = body[field] as Recipient[];
    }
  }

  private createDraft(body: Record<string, unknown>): FakeMessage {
    const now = new Date().toISOString().replace(/\.\d{3}Z$/, "Z");
    const message: FakeMessage = {
      id: newId(),
      folder: "drafts",
      isDraft: true,
      isRead: true,
      subject: "",
      from: recipient(this.mailbox),
      toRecipients: [],
      ccRecipients: [],
      bccRecipients: [],
      replyTo: [],
      body: { contentType: "html", content: "" },
      uniqueBody: null,
      internetMessageId: null,
      conversationId: newId("AAQkConv"),
      inReplyTo: null,
      references: [],
      headers: [],
      customHeaders: [],
      receivedDateTime: now,
      sentDateTime: null,
      attachments: [],
      hiddenGets: 0,
      replyToId: null,
    };
    this.applyDraftFields(message, body);
    if (Array.isArray(body.internetMessageHeaders)) {
      const headers = body.internetMessageHeaders as Header[];
      if (headers.length > 5 || headers.some((h) => !/^x-/i.test(h.name))) throw new Error("Eigene Kopfzeilen müssen mit x- beginnen (höchstens 5).");
      message.customHeaders = headers;
    }
    this.messages.set(message.id, message);
    return message;
  }

  private createReply(original: FakeMessage): FakeMessage {
    const draft = this.createDraft({});
    draft.subject = /^re:/i.test(original.subject) ? original.subject : `RE: ${original.subject}`;
    // Exchange schlägt den Absender (bzw. Reply-To) als Empfänger vor und zitiert die Vorlage.
    draft.toRecipients = original.replyTo.length ? [...original.replyTo] : original.from ? [original.from] : [];
    draft.body = { contentType: "html", content: `<html><body><div></div><hr><div><b>Von:</b> ${original.from?.emailAddress.address ?? ""}</div>${original.body.content}</body></html>` };
    draft.conversationId = original.conversationId;
    draft.inReplyTo = original.internetMessageId;
    draft.references = [...original.references, ...(original.internetMessageId ? [original.internetMessageId] : [])];
    draft.attachments = original.attachments.filter((a) => a.isInline).map((a) => ({ ...a, id: newId("AAMkAtt") }));
    draft.replyToId = original.id;
    return draft;
  }

  private patchMessage(message: FakeMessage, body: Record<string, unknown>, respond: (status: number, payload?: unknown) => void, res: ServerResponse): void {
    const draftOnly = ["subject", "body", "toRecipients", "ccRecipients", "bccRecipients", "replyTo", "singleValueExtendedProperties", "internetMessageId"];
    if (!message.isDraft && Object.keys(body).some((k) => draftOnly.includes(k))) return this.error(res, 400, "ErrorInvalidPropertySet", "Property is updatable only for drafts.");
    this.applyDraftFields(message, body);
    if (typeof body.isRead === "boolean" && body.isRead !== message.isRead) {
      message.isRead = body.isRead;
      this.touch(message.id);
    }
    if (Array.isArray(body.singleValueExtendedProperties)) {
      for (const prop of body.singleValueExtendedProperties as { id: string; value: string }[]) {
        const match = /^String (\{[0-9a-f-]+\}) Name (.+)$/i.exec(prop.id);
        if (!match) return this.error(res, 400, "ErrorInvalidExtendedProperty", "Unsupported extended property id.");
        // Benannte Eigenschaften im Satz „Internet Headers“ werden beim Senden als Kopfzeile ausgegeben.
        if (match[1]!.toLowerCase() === INTERNET_HEADERS_SET) message.customHeaders = [...message.customHeaders.filter((h) => h.name.toLowerCase() !== match[2]!.toLowerCase()), { name: match[2]!, value: prop.value }];
      }
    }
    respond(200, this.view(message, null));
  }

  private send(message: FakeMessage): void {
    const now = new Date().toISOString().replace(/\.\d{3}Z$/, "Z");
    message.isDraft = false;
    message.folder = "sentitems";
    message.sentDateTime = now;
    message.receivedDateTime = now;
    message.internetMessageId ??= `<${randomUUID()}@fake.prod.outlook.example>`;
    message.headers = [
      { name: "Message-ID", value: message.internetMessageId },
      { name: "From", value: this.mailbox },
      { name: "Content-Type", value: "text/html; charset=utf-8" },
      ...(message.inReplyTo ? [{ name: "In-Reply-To", value: message.inReplyTo }] : []),
      ...(message.references.length ? [{ name: "References", value: message.references.join(" ") }] : []),
    ];
    message.hiddenGets = this.hideSentForGets;
    const addresses = (list: Recipient[]) => list.map((r) => r.emailAddress.address.toLowerCase());
    this.sent.push({
      id: message.id,
      to: addresses(message.toRecipients),
      cc: addresses(message.ccRecipients),
      bcc: addresses(message.bccRecipients),
      subject: message.subject,
      bodyHtml: message.body.content,
      attachments: message.attachments.map((a) => ({ name: a.name, size: a.data.length, contentType: a.contentType })),
      inlineContentIds: message.attachments.filter((a) => a.isInline).map((a) => a.contentId),
      headers: [...message.headers, ...message.customHeaders],
      internetMessageId: message.internetMessageId,
      conversationId: message.conversationId,
      inReplyTo: message.inReplyTo,
      replyToId: message.replyToId,
    });
    if (this.loopback && [...addresses(message.toRecipients), ...addresses(message.ccRecipients)].includes(this.mailbox)) {
      // Eigene Kopie im Posteingang: neue ID, dieselbe Message-ID.
      const copy: FakeMessage = { ...message, id: newId(), folder: "inbox", isRead: false, hiddenGets: 0, attachments: [...message.attachments], headers: [...message.headers, ...message.customHeaders] };
      this.messages.set(copy.id, copy);
      this.touch(copy.id);
    }
  }

  // ───────────────────────────── Delta ─────────────────────────────

  private deltaItem(message: FakeMessage, select: string[] | null): Record<string, unknown> {
    return { "@odata.type": "#microsoft.graph.message", ...this.view(message, select) };
  }

  private handleDelta(url: URL, req: IncomingMessage, res: ServerResponse): void {
    const pageSize = Number(/odata\.maxpagesize=(\d+)/.exec(String(req.headers.prefer ?? ""))?.[1] ?? 10);
    const base = `${this.graphBaseUrl}/users/${encodeURIComponent(this.mailbox)}/mailFolders/inbox/messages/delta`;
    const skip = url.searchParams.get("$skiptoken");
    const delta = url.searchParams.get("$deltatoken");

    let state: { items: Record<string, unknown>[]; finalSeq: number; select: string[] | null };
    if (skip) {
      const stored = this.deltaPages.get(skip);
      if (!stored) return this.deltaStateExpired(res);
      this.deltaPages.delete(skip);
      state = stored;
    } else if (delta) {
      const stored = this.deltaTokens.get(delta);
      if (!stored) return this.deltaStateExpired(res);
      // Folgerunde: alle Änderungen seit dem Stand – auch an Nachrichten, die nicht zum ursprünglichen Filter passen.
      const latest = new Map<string, boolean>();
      for (const change of this.changes) if (change.seq > stored.seq) latest.set(change.id, change.removed);
      const items: Record<string, unknown>[] = [];
      for (const [id, removed] of latest) {
        const message = this.messages.get(id);
        if (removed || !message || message.folder !== "inbox") items.push({ "@odata.type": "#microsoft.graph.message", id, "@removed": { reason: "deleted" } });
        else items.push(this.deltaItem(message, stored.select));
      }
      state = { items, finalSeq: this.changeSeq, select: stored.select };
    } else {
      const filter = url.searchParams.get("$filter");
      const since = filter ? /^receivedDateTime ge (\S+)$/.exec(filter)?.[1] : null;
      if (filter && !since) return this.error(res, 400, "ErrorInvalidUrlQueryFilter", "The only supported filter is receivedDateTime ge/gt {value}.");
      const select = url.searchParams.get("$select")?.split(",") ?? null;
      const items = [...this.messages.values()]
        .filter((m) => m.folder === "inbox" && (!since || new Date(m.receivedDateTime).getTime() >= new Date(since).getTime()))
        // Reihenfolge ist bei Graph nicht garantiert: hier bewusst neueste zuerst.
        .sort((a, b) => b.receivedDateTime.localeCompare(a.receivedDateTime))
        .map((m) => this.deltaItem(m, select));
      state = { items, finalSeq: this.changeSeq, select };
    }

    const page = state.items.slice(0, pageSize);
    const remaining = state.items.slice(pageSize);
    if (remaining.length > 0) {
      const token = randomBytes(18).toString("base64url");
      this.deltaPages.set(token, { ...state, items: remaining });
      return this.json(res, 200, { "@odata.context": "fake", value: page, "@odata.nextLink": `${base}?$skiptoken=${token}` });
    }
    const token = randomBytes(18).toString("base64url");
    this.deltaTokens.set(token, { seq: state.finalSeq, select: state.select });
    return this.json(res, 200, { "@odata.context": "fake", value: page, "@odata.deltaLink": `${base}?$deltatoken=${token}` });
  }

  private deltaStateExpired(res: ServerResponse): void {
    if (this.deltaExpiry === "gone") return this.error(res, 410, "SyncStateNotFound", "The sync state generation is not found; a full sync is required.");
    return this.error(res, 404, "syncStateNotFound", "The sync state is not found.");
  }

  // ───────────────────────────── Upload-Sitzung ─────────────────────────────

  private async handleUpload(req: IncomingMessage, res: ServerResponse, sessionId: string): Promise<void> {
    const session = this.uploads.get(sessionId);
    const data = await this.readBody(req);
    if (!session) return this.error(res, 404, "ErrorItemNotFound", "Upload session not found.");
    if (req.method === "DELETE") {
      this.uploads.delete(sessionId);
      res.writeHead(204).end();
      return;
    }
    if (req.method !== "PUT") return this.error(res, 405, "ErrorInvalidOperation", "Only PUT is supported.");
    // Die Upload-Adresse ist vorab autorisiert; ein Zugriffstoken darf hier nicht mitgeschickt werden.
    if (req.headers.authorization) return this.error(res, 401, "FakeAuthorizationHeaderNotAllowed", "PUT auf die Upload-Adresse darf keinen Authorization-Header tragen.");
    const range = /^bytes (\d+)-(\d+)\/(\d+)$/.exec(String(req.headers["content-range"] ?? ""));
    if (!range) return this.error(res, 400, "ErrorInvalidRequest", "Content-Range fehlt oder ist ungültig.");
    const [start, end, total] = [Number(range[1]), Number(range[2]), Number(range[3])];
    if (total !== session.size || start !== session.next || end - start + 1 !== data.length) return this.error(res, 416, "ErrorInvalidRange", "Bereiche müssen lückenlos und in Reihenfolge hochgeladen werden.");
    if (data.length > CHUNK_LIMIT) return this.error(res, 413, "ErrorRequestEntityTooLarge", "Höchstens 4 MB je Anfrage.");
    session.received.push(data);
    session.next = end + 1;
    if (session.next < session.size) return this.json(res, 200, { expirationDateTime: new Date(Date.now() + 3_600_000).toISOString(), nextExpectedRanges: [String(session.next)] });
    const message = this.messages.get(session.messageId);
    this.uploads.delete(sessionId);
    if (!message) return this.error(res, 404, "ErrorItemNotFound", "Message not found.");
    const attachment: FakeAttachment = { id: newId("AAMkAtt"), kind: "file", name: session.name, contentType: session.contentType, isInline: false, contentId: null, data: Buffer.concat(session.received) };
    message.attachments.push(attachment);
    res.writeHead(201, { location: `${this.origin}/api/v2.0/Users('x')/Messages('${message.id}')/Attachments('${attachment.id}')`, "content-length": 0 });
    res.end();
  }
}
