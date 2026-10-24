import { createHash } from "node:crypto";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";

/**
 * Nachbau der KI-Anbieter – AUSSCHLIESSLICH für Tests. Die Anwendung spricht über die echten SDKs mit diesem Server
 * (Basisadressen per AI_ANTHROPIC_BASE_URL / AI_BEDROCK_BASE_URL bzw. als Azure-Endpunkt in der Verwaltung), damit
 * das Anfrageformat der SDKs mitgeprüft wird:
 *
 *  - Anthropic API:  POST /v1/messages – Header `x-api-key`, `anthropic-version`; Body mit `model`.
 *  - Amazon Bedrock: POST /model/<modell>/invoke – Header `authorization: AWS4-HMAC-SHA256 Credential=<id>/<datum>/<region>/bedrock/aws4_request …`
 *                    (die Signatur selbst wird nicht nachgerechnet), Body mit `anthropic_version: bedrock-2023-05-31`, ohne `model`.
 *  - Azure OpenAI:   POST /openai/deployments/<deployment>/embeddings?api-version=… – Header `api-key`; Antwort als
 *                    Float-Liste oder Base64 (`encoding_format`), 1536 Dimensionen.
 *  - Azure OpenAI (Sprachmodell, v1-API): POST /openai/v1/chat/completions – Header `api-key`, KEIN `Authorization`
 *                    und KEINE `api-version`; `model` = Name des Chat-Deployments (`azureChatDeployment`). Die Antwort
 *                    erzeugt dasselbe `respond` wie für Claude; sie wird in das Format der Chat Completions übersetzt
 *                    (Werkzeug → `tool_calls` mit JSON-Argumenten, Token → `usage.prompt_tokens`/`completion_tokens`).
 *                    `respondAzure` liefert stattdessen eine rohe Antwort (z. B. `finish_reason: content_filter`).
 *
 * Embeddings sind deterministisch: ein „Wortbeutel“ – jedes Wort (ab 3 Zeichen) erhöht eine per Hash gewählte
 * Dimension, danach normiert. Texte mit gemeinsamen Wörtern liegen damit nahe beieinander, fremde Texte weit weg.
 * Die Antworten des Sprachmodells erzeugt `respond` (Standard: eine plausible, schemakonforme Analyse).
 */

export type FakeRequest = { kind: "anthropic" | "bedrock" | "azure" | "azure-chat"; method: string; path: string; headers: Record<string, string | undefined>; body: Record<string, unknown> };
type Failure = { kind: FakeRequest["kind"] | "any"; status: number; times: number; headers?: Record<string, string>; body?: unknown };
export type MessageReply = { content: unknown[]; stop_reason?: string; usage?: { input_tokens: number; output_tokens: number } };

export const FAKE_DIMENSIONS = 1536;

export function fakeEmbedding(text: string): number[] {
  const vector = new Array<number>(FAKE_DIMENSIONS).fill(0);
  const words = text.toLowerCase().split(/[^\p{L}\p{N}]+/u).filter((w) => w.length >= 3);
  for (const word of words) vector[createHash("sha256").update(word).digest().readUInt32BE(0) % FAKE_DIMENSIONS]! += 1;
  const norm = Math.sqrt(vector.reduce((sum, v) => sum + v * v, 0));
  if (norm === 0) {
    vector[0] = 1;
    return vector;
  }
  return vector.map((v) => v / norm);
}

/** Inhalt eines Datenblocks <name_nonce> … </name_nonce> aus dem Prompt (JSON). */
export function promptBlock<T>(prompt: string, name: string): T | null {
  const match = new RegExp(`<${name}_([0-9a-f]+)>\\n([\\s\\S]*?)\\n</${name}_\\1>`).exec(prompt);
  return match ? (JSON.parse(match[2]!) as T) : null;
}

function userText(body: Record<string, unknown>): string {
  const messages = (body.messages as { content: unknown }[] | undefined) ?? [];
  return messages.map((m) => (typeof m.content === "string" ? m.content : JSON.stringify(m.content))).join("\n");
}

/** Standardantwort: plausible Analyse bzw. plausibler Wissensartikel – abgeleitet aus den Daten im Prompt. */
export function defaultReply(body: Record<string, unknown>): MessageReply {
  const toolName = (body.tool_choice as { name?: string } | undefined)?.name;
  const prompt = userText(body);
  const usage = { input_tokens: Math.ceil(prompt.length / 4), output_tokens: 180 };
  if (toolName === "ticket_analyse") {
    const categories = promptBlock<{ id: string; name: string }[]>(prompt, "kategorien") ?? [];
    const ticket = promptBlock<{ betreff: string; nachrichten: { text: string }[] }>(prompt, "ticket_daten");
    const sources = promptBlock<{ ref: string }[]>(prompt, "kontext") ?? [];
    const text = `${ticket?.betreff ?? ""} ${(ticket?.nachrichten ?? []).map((n) => n.text).join(" ")}`.toLowerCase();
    const category = categories.find((c) => c.name.toLowerCase().split(/\s+/).some((w) => w.length >= 3 && text.includes(w))) ?? categories[0] ?? null;
    const urgent = /dringend|stillstand|steht still|geht nichts/.test(text);
    return {
      usage,
      stop_reason: "tool_use",
      content: [
        {
          type: "tool_use",
          id: "toolu_test",
          name: "ticket_analyse",
          input: {
            summary: `Der Kunde meldet: ${ticket?.betreff ?? "ein Problem"}.`,
            category: { id: category?.id ?? null, reasoning: category ? `Das Ticket betrifft ${category.name}.` : "Keine Kategorie passt." },
            priority: { value: urgent ? "HIGH" : "NORMAL", reasoning: urgent ? "Der Kunde beschreibt einen Stillstand." : "Keine Hinweise auf besondere Dringlichkeit." },
            urgency: { level: urgent ? "HIGH" : "MEDIUM", reasoning: "Einschätzung aus der Beschreibung." },
            facts: [{ kind: "OTHER", value: ticket?.betreff ?? "–" }],
            missingInformation: [{ question: "Seit wann tritt der Fehler auf und wie viele Benutzer sind betroffen?", reasoning: "Für die Eingrenzung nötig." }],
            possibleCauses: [{ hypothesis: "Konfigurationsänderung oder Update kurz vor dem Auftreten.", reasoning: "Häufigste Ursache solcher Fehler.", sourceRefs: sources.slice(0, 1).map((s) => s.ref) }],
            confidence: 0.6,
          },
        },
      ],
    };
  }
  if (toolName === "wissensartikel_entwurf") {
    const ticket = promptBlock<{ betreff: string }>(prompt, "ticket_daten");
    return {
      usage,
      stop_reason: "tool_use",
      content: [
        {
          type: "tool_use",
          id: "toolu_test",
          name: "wissensartikel_entwurf",
          input: { title: `Lösung: ${ticket?.betreff ?? "Problem"}`, problem: "Beschreibung des Problems.", cause: null, solutionSteps: ["Schritt eins durchführen.", "Ergebnis prüfen."], tags: ["test"] },
        },
      ],
    };
  }
  if (toolName === "antwort_entwurf") {
    // Copilot: Entwurf in der verlangten Sprache, gestützt auf die erste angebotene Quelle.
    const system = typeof body.system === "string" ? body.system : JSON.stringify(body.system ?? "");
    const english = /Entwurf auf Englisch/.test(system);
    const ticket = promptBlock<{ betreff: string }>(prompt, "ticket_daten");
    const sources = promptBlock<{ ref: string; art: string; titel: string }[]>(prompt, "kontext") ?? [];
    const wish = promptBlock<{ wunsch: string }>(prompt, "anweisung_mitarbeiter");
    const first = sources[0];
    const draftHtml = english
      ? `<p>Hello,</p><p>thank you for your message regarding “${ticket?.betreff ?? "your request"}”.</p><p>Please restart the service and let us know whether the problem persists.</p>`
      : `<p>Guten Tag,</p><p>vielen Dank für Ihre Nachricht zu „${ticket?.betreff ?? "Ihrem Anliegen"}“.</p><p>${wish ? `Hinweis: ${wish.wunsch}. ` : ""}Bitte starten Sie den Dienst neu und geben Sie uns Bescheid, ob der Fehler weiterhin auftritt.</p>`;
    return {
      usage,
      stop_reason: "tool_use",
      content: [
        {
          type: "tool_use",
          id: "toolu_test",
          name: "antwort_entwurf",
          input: {
            draftHtml,
            usedSources: first ? [{ type: first.art === "Wissensartikel" ? "article" : "ticket", id: first.ref, title: first.titel }] : [],
            confidence: 0.7,
            openQuestions: ["Ist die Version des Kunden bekannt?"],
          },
        },
      ],
    };
  }
  if (toolName === "text_umschreiben") {
    const text = promptBlock<{ text: string }>(prompt, "text")?.text ?? "";
    const system = typeof body.system === "string" ? body.system : "";
    const result = /ins Englische/.test(system) ? `[EN] ${text}` : /kürzer/.test(system) ? text.split(/(?<=[.!?])\s+/)[0]! : /freundlicher/.test(system) ? `Gern: ${text}` : `Sehr geehrte Damen und Herren, ${text}`;
    return { usage, stop_reason: "tool_use", content: [{ type: "tool_use", id: "toolu_test", name: "text_umschreiben", input: { text: result } }] };
  }
  return { usage: { input_tokens: 12, output_tokens: 2 }, stop_reason: "end_turn", content: [{ type: "text", text: "OK" }] };
}

export class FakeAi {
  anthropicApiKey = "sk-ant-test-0123456789abcdef";
  awsAccessKeyId = "AKIAFAKEFORTESTS1234";
  awsSecretAccessKey = "fakeSecretForTestsOnly/0123456789abcdefABCD";
  azureApiKey = "azure-test-key-0123456789abcdef";
  /** Bekannte Chat-Deployments (andere → 404 DeploymentNotFound). */
  azureChatDeployments = new Set(["gpt-chat-eu"]);
  readonly requests: FakeRequest[] = [];
  respond: (body: Record<string, unknown>, kind: "anthropic" | "bedrock" | "azure-chat") => MessageReply = defaultReply;
  /** Rohe Antwort der Chat Completions (Azure) – hat Vorrang vor `respond`. */
  respondAzure: ((body: Record<string, unknown>) => Record<string, unknown>) | null = null;
  /** Verzögerung je Anfrage an das Sprachmodell (z. B. um „läuft“ in der Oberfläche zu sehen). */
  delayMs = 0;
  private failures: Failure[] = [];
  private server: Server | undefined;
  private port = 0;

  async start(port = 0): Promise<void> {
    this.server = createServer((req, res) => {
      this.handle(req, res).catch((err: unknown) => this.json(res, 500, { error: { type: "api_error", message: err instanceof Error ? err.message : String(err) } }));
    });
    await new Promise<void>((resolve, reject) => {
      this.server!.once("error", reject);
      this.server!.listen(port, "127.0.0.1", () => resolve());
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

  reset(): void {
    this.requests.length = 0;
    this.failures = [];
    this.respond = defaultReply;
    this.respondAzure = null;
    this.delayMs = 0;
  }

  /** Die nächsten `times` Anfragen dieser Art scheitern mit `status`. */
  failNext(failure: { kind?: Failure["kind"]; status: number; times?: number; headers?: Record<string, string>; body?: unknown }): void {
    this.failures.push({ kind: failure.kind ?? "any", status: failure.status, times: failure.times ?? 1, headers: failure.headers, body: failure.body });
  }

  count(kind?: FakeRequest["kind"]): number {
    return this.requests.filter((r) => !kind || r.kind === kind).length;
  }

  private json(res: ServerResponse, status: number, body: unknown, headers: Record<string, string> = {}): void {
    const payload = JSON.stringify(body);
    res.writeHead(status, { "content-type": "application/json", "content-length": Buffer.byteLength(payload), ...headers });
    res.end(payload);
  }

  private async handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const url = new URL(req.url ?? "/", this.origin);
    const chunks: Buffer[] = [];
    for await (const chunk of req) chunks.push(chunk as Buffer);
    const raw = Buffer.concat(chunks).toString("utf8");
    const body = (raw ? JSON.parse(raw) : {}) as Record<string, unknown>;
    const kind: FakeRequest["kind"] | null =
      url.pathname === "/v1/messages"
        ? "anthropic"
        : /^\/model\/[^/]+\/invoke$/.test(url.pathname)
          ? "bedrock"
          : /^\/openai\/deployments\/[^/]+\/embeddings$/.test(url.pathname)
            ? "azure"
            : url.pathname === "/openai/v1/chat/completions"
              ? "azure-chat"
              : null;
    if (!kind) return this.json(res, 404, { error: { message: "Not Found" } });
    const headers = { authorization: req.headers.authorization, "x-api-key": req.headers["x-api-key"] as string | undefined, "api-key": req.headers["api-key"] as string | undefined, "anthropic-version": req.headers["anthropic-version"] as string | undefined };
    this.requests.push({ kind, method: req.method ?? "", path: url.pathname + url.search, headers, body });

    const failure = this.failures.find((f) => f.times > 0 && (f.kind === "any" || f.kind === kind));
    if (failure) {
      failure.times--;
      return this.json(res, failure.status, failure.body ?? { type: "error", error: { type: "test_error", message: `Eingespeister Fehler ${failure.status}` } }, failure.headers);
    }
    if (req.method !== "POST") return this.json(res, 405, { error: { message: "Method Not Allowed" } });

    if (kind === "anthropic") {
      if (headers["x-api-key"] !== this.anthropicApiKey) return this.json(res, 401, { type: "error", error: { type: "authentication_error", message: "invalid x-api-key" } });
      if (!headers["anthropic-version"] || typeof body.model !== "string") return this.json(res, 400, { type: "error", error: { type: "invalid_request_error", message: "model und anthropic-version erforderlich" } });
      return this.message(res, body, "anthropic", body.model);
    }
    if (kind === "bedrock") {
      const credential = /^AWS4-HMAC-SHA256 Credential=([^/]+)\/\d{8}\/([a-z0-9-]+)\/bedrock\/aws4_request, SignedHeaders=[^,]+, Signature=[0-9a-f]{64}$/.exec(headers.authorization ?? "");
      if (!credential || credential[1] !== this.awsAccessKeyId) return this.json(res, 403, { message: "The security token included in the request is invalid." });
      if (body.anthropic_version !== "bedrock-2023-05-31" || "model" in body) return this.json(res, 400, { message: "Malformed input request" });
      return this.message(res, body, "bedrock", decodeURIComponent(url.pathname.split("/")[2]!));
    }
    if (kind === "azure-chat") {
      if (headers["api-key"] !== this.azureApiKey || headers.authorization) return this.json(res, 401, { error: { code: "401", message: "Access denied due to invalid subscription key or wrong API endpoint." } });
      if (url.searchParams.has("api-version")) return this.json(res, 400, { error: { code: "BadRequest", message: "api-version wird von der v1-API nicht erwartet" } });
      if (typeof body.model !== "string" || !this.azureChatDeployments.has(body.model)) return this.json(res, 404, { error: { code: "DeploymentNotFound", message: "The API deployment for this resource does not exist." } });
      return this.chatCompletion(res, body);
    }
    // Azure OpenAI (Embeddings)
    if (headers["api-key"] !== this.azureApiKey) return this.json(res, 401, { error: { code: "401", message: "Access denied due to invalid subscription key." } });
    if (!url.searchParams.get("api-version")) return this.json(res, 404, { error: { code: "404", message: "Resource not found" } });
    const inputs = Array.isArray(body.input) ? (body.input as string[]) : [String(body.input)];
    const base64 = body.encoding_format === "base64";
    const data = inputs.map((text, index) => {
      const vector = fakeEmbedding(text);
      return { object: "embedding", index, embedding: base64 ? Buffer.from(new Float32Array(vector).buffer).toString("base64") : vector };
    });
    const tokens = inputs.reduce((sum, t) => sum + Math.max(1, Math.ceil(t.length / 4)), 0);
    return this.json(res, 200, { object: "list", data, model: "text-embedding-3-small", usage: { prompt_tokens: tokens, total_tokens: tokens } });
  }

  /** Chat Completions (Azure): Anfrage in die Messages-Form übersetzen, `respond` fragen, Antwort zurückübersetzen. */
  private async chatCompletion(res: ServerResponse, body: Record<string, unknown>): Promise<void> {
    if (this.delayMs) await new Promise((resolve) => setTimeout(resolve, this.delayMs));
    const base = { id: "chatcmpl-test", object: "chat.completion", created: Math.floor(Date.now() / 1000), model: body.model };
    if (this.respondAzure) return this.json(res, 200, { ...base, ...this.respondAzure(body) });
    const messages = (body.messages as { role: string; content: string }[] | undefined) ?? [];
    const toolName = (body.tool_choice as { function?: { name?: string } } | undefined)?.function?.name;
    const asMessages = {
      system: messages.filter((m) => m.role === "system").map((m) => m.content).join("\n"),
      messages: messages.filter((m) => m.role === "user"),
      ...(toolName ? { tool_choice: { type: "tool", name: toolName } } : {}),
    };
    const reply = this.respond(asMessages, "azure-chat");
    const text = reply.content.flatMap((b) => ((b as { type: string }).type === "text" ? [(b as { text: string }).text] : [])).join("");
    const toolCalls = reply.content.flatMap((b, i) => {
      const block = b as { type: string; name?: string; input?: unknown };
      return block.type === "tool_use" ? [{ id: `call_${i}`, type: "function", function: { name: block.name, arguments: JSON.stringify(block.input) } }] : [];
    });
    // Bei erzwungener Funktion (tool_choice mit Namen) meldet Azure „stop“, nicht „tool_calls“.
    const finish = reply.stop_reason === "max_tokens" ? "length" : "stop";
    const usage = reply.usage ?? { input_tokens: 10, output_tokens: 10 };
    this.json(res, 200, {
      ...base,
      choices: [{ index: 0, finish_reason: finish, message: { role: "assistant", content: toolCalls.length ? null : text, refusal: null, ...(toolCalls.length ? { tool_calls: toolCalls } : {}) } }],
      usage: { prompt_tokens: usage.input_tokens, completion_tokens: usage.output_tokens, total_tokens: usage.input_tokens + usage.output_tokens },
    });
  }

  private async message(res: ServerResponse, body: Record<string, unknown>, kind: "anthropic" | "bedrock", model: string): Promise<void> {
    if (this.delayMs) await new Promise((resolve) => setTimeout(resolve, this.delayMs));
    const reply = this.respond(body, kind);
    this.json(res, 200, { id: "msg_test", type: "message", role: "assistant", model, content: reply.content, stop_reason: reply.stop_reason ?? "end_turn", stop_sequence: null, usage: reply.usage ?? { input_tokens: 10, output_tokens: 10 } });
  }
}
