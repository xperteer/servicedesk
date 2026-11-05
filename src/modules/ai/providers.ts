import Anthropic, * as AnthropicErrors from "@anthropic-ai/sdk";
import { AnthropicBedrock } from "@anthropic-ai/bedrock-sdk";
import OpenAI, { AzureOpenAI } from "openai";
import { env } from "@/lib/env";
import { describeAzureContentFilter, parseAzureChatResponse, toAzureChatRequest } from "./azure-chat";
import { EMBEDDING_DIMENSIONS, type EmbeddingConfig, type LlmConfig } from "./settings";

/**
 * Adapter für die KI-Anbieter – jeweils über das offizielle SDK:
 *
 *  - Claude über Amazon Bedrock: `@anthropic-ai/bedrock-sdk` (Messages-API, Anfrage mit AWS Signature V4 signiert;
 *    POST https://bedrock-runtime.<Region>.amazonaws.com/model/<Inferenzprofil>/invoke),
 *  - Claude über die Anthropic API: `@anthropic-ai/sdk` (POST https://api.anthropic.com/v1/messages),
 *  - Sprachmodell über Azure OpenAI: `openai` (Standard-Client gegen die v1-API; POST <Endpunkt>/openai/v1/chat/completions,
 *    `model` = Chat-Deployment; Abbildung in `azure-chat.ts`),
 *  - Embeddings über Azure OpenAI: `openai` (AzureOpenAI; POST <Endpunkt>/openai/deployments/<Deployment>/embeddings).
 *
 * Beide Claude-Wege sprechen dieselbe Messages-API; Azure OpenAI wird auf dasselbe Ergebnis abgebildet (Text,
 * erzwungener Werkzeug- bzw. Funktionsaufruf, Token) – der übrige Code unterscheidet die Anbieter nicht. Wiederholungen
 * bei Drosselung (429, mit Retry-After), Zeitüberschreitung und 5xx übernehmen die SDKs (exponentielles Backoff,
 * `maxRetries`). Umgebungsvariablen der SDKs (ANTHROPIC_API_KEY, AWS_*, OPENAI_*, AZURE_OPENAI_*) spielen keine Rolle:
 * Zugangsdaten und Adressen werden immer ausdrücklich übergeben.
 */

const MAX_RETRIES = 2;

export type ToolSpec = { name: string; description: string; inputSchema: Record<string, unknown> };
/** `images`: Bilder zur Anfrage (z. B. Screenshot für die Texterkennung), Base64 ohne Präfix. */
export type LlmImage = { mediaType: "image/png" | "image/jpeg" | "image/gif" | "image/webp"; data: string };
export type LlmRequest = { system: string; user: string; maxTokens: number; tool?: ToolSpec; images?: LlmImage[] };
/**
 * Antwort des Sprachmodells, unabhängig vom Anbieter. `stopReason` „max_tokens“ heißt abgeschnitten, „content_filter“
 * zurückgehalten (nur Azure OpenAI; Meldung in `filterMessage`).
 */
export type LlmResponse = { text: string; toolCalls: { name: string; input: unknown }[]; stopReason: string | null; inputTokens: number; outputTokens: number; filterMessage?: string };

type MessagesClient = { messages: { create(params: Anthropic.Messages.MessageCreateParamsNonStreaming, options?: { timeout?: number }): PromiseLike<Anthropic.Messages.Message> } };

function claudeClient(config: Exclude<LlmConfig, { provider: "AZURE_OPENAI" }>): MessagesClient {
  const timeout = env().AI_TIMEOUT_SECONDS * 1000;
  if (config.provider === "BEDROCK") {
    return new AnthropicBedrock({
      awsAccessKey: config.accessKeyId,
      awsSecretKey: config.secretAccessKey,
      awsRegion: config.region,
      ...(config.baseURL ? { baseURL: config.baseURL } : { baseURL: `https://bedrock-runtime.${config.region}.amazonaws.com` }),
      timeout,
      maxRetries: MAX_RETRIES,
    }) as unknown as MessagesClient;
  }
  return new Anthropic({ apiKey: config.apiKey, baseURL: config.baseURL, timeout, maxRetries: MAX_RETRIES }) as unknown as MessagesClient;
}

/**
 * Client für die v1-API von Azure OpenAI: Basisadresse `<Endpunkt>/openai/v1`, Schlüssel im Header `api-key` (statt
 * `Authorization: Bearer`, das der Standard-Client sonst sendet). Organisation und Projekt ausdrücklich leer, damit
 * keine OPENAI_*-Umgebungsvariable mitgeschickt wird. Weiterleitungen werden nicht verfolgt – der Schlüssel im
 * eigenen Header ginge sonst an die neue Adresse mit (der AzureOpenAI-Client des SDK verfährt ebenso).
 */
export function azureChatClient(config: Extract<LlmConfig, { provider: "AZURE_OPENAI" }>): OpenAI {
  return new OpenAI({
    apiKey: config.apiKey,
    baseURL: `${config.endpoint.replace(/\/+$/, "")}/openai/v1`,
    organization: null,
    project: null,
    defaultHeaders: { "api-key": config.apiKey, Authorization: null },
    fetchOptions: { redirect: "error" },
    timeout: env().AI_TIMEOUT_SECONDS * 1000,
    maxRetries: MAX_RETRIES,
  });
}

/** Eine Anfrage an das Sprachmodell. Mit `tool` wird genau dieses Werkzeug erzwungen (strukturierte Antwort). */
export async function sendLlmRequest(config: LlmConfig, request: LlmRequest): Promise<LlmResponse> {
  if (config.provider === "AZURE_OPENAI") {
    const completion = await azureChatClient(config).chat.completions.create(toAzureChatRequest({ model: config.model, ...request }));
    return parseAzureChatResponse(completion);
  }
  const message = await claudeClient(config).messages.create({
    model: config.model,
    max_tokens: request.maxTokens,
    system: request.system,
    messages: [
      {
        role: "user",
        content: request.images?.length
          ? [...request.images.map((img) => ({ type: "image" as const, source: { type: "base64" as const, media_type: img.mediaType, data: img.data } })), { type: "text" as const, text: request.user }]
          : request.user,
      },
    ],
    ...(request.tool
      ? {
          tools: [{ name: request.tool.name, description: request.tool.description, input_schema: request.tool.inputSchema as Anthropic.Messages.Tool.InputSchema }],
          tool_choice: { type: "tool" as const, name: request.tool.name },
        }
      : {}),
  });
  return {
    text: message.content.map((b) => (b.type === "text" ? b.text : "")).join(""),
    toolCalls: message.content.flatMap((b) => (b.type === "tool_use" ? [{ name: b.name, input: b.input }] : [])),
    stopReason: message.stop_reason,
    inputTokens: message.usage?.input_tokens ?? 0,
    outputTokens: message.usage?.output_tokens ?? 0,
  };
}

export type EmbeddingResponse = { vectors: number[][]; inputTokens: number };

export async function sendEmbeddingRequest(config: EmbeddingConfig, texts: string[]): Promise<EmbeddingResponse> {
  const client = new AzureOpenAI({ endpoint: config.endpoint, apiKey: config.apiKey, apiVersion: config.apiVersion, deployment: config.deployment, timeout: 30_000, maxRetries: MAX_RETRIES });
  const res = await client.embeddings.create({ model: config.deployment, input: texts });
  const data = [...res.data].sort((a, b) => a.index - b.index);
  if (data.length !== texts.length) throw new ProviderFormatError(`Azure OpenAI hat ${data.length} statt ${texts.length} Embeddings geliefert.`);
  const vectors = data.map((d) => d.embedding);
  for (const vector of vectors) {
    if (!Array.isArray(vector) || vector.length !== EMBEDDING_DIMENSIONS || !vector.every((n) => typeof n === "number" && Number.isFinite(n))) {
      throw new ProviderFormatError(
        `Das Deployment liefert Embeddings mit ${Array.isArray(vector) ? vector.length : "?"} statt ${EMBEDDING_DIMENSIONS} Dimensionen. Erwartet wird text-embedding-3-small (1536 Dimensionen) – siehe docs/AI.md.`,
      );
    }
  }
  return { vectors, inputTokens: res.usage?.prompt_tokens ?? 0 };
}

/** Antwort entspricht nicht dem erwarteten Format. */
export class ProviderFormatError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ProviderFormatError";
  }
}

export const PROVIDER_LABEL = { BEDROCK: "Amazon Bedrock", ANTHROPIC: "Anthropic", AZURE_OPENAI: "Azure OpenAI" } as const;

/**
 * Deutsche, für Administratoren verständliche Fehlermeldung. Meldungen der Anbieter werden gekürzt übernommen –
 * sie enthalten keine Prompt-Inhalte, können aber Kennungen (Modell, Region) nennen, die bei der Fehlersuche helfen.
 */
export function describeProviderError(err: unknown, provider: keyof typeof PROVIDER_LABEL): string {
  const label = PROVIDER_LABEL[provider];
  const detail = (e: { message?: string }) => (e.message ? ` (${e.message.replace(/\s+/g, " ").slice(0, 240)})` : "");
  if (err instanceof ProviderFormatError) return err.message;
  if (provider === "AZURE_OPENAI") {
    const filtered = describeAzureContentFilter(err);
    if (filtered) return filtered;
  }
  const timeout = err instanceof AnthropicErrors.APIConnectionTimeoutError || err instanceof OpenAI.APIConnectionTimeoutError;
  if (timeout) return `${label} antwortet nicht (Zeitüberschreitung).`;
  if (err instanceof AnthropicErrors.APIConnectionError || err instanceof OpenAI.APIConnectionError) return `${label} ist nicht erreichbar (Netzwerkfehler). Adresse und Region prüfen.`;
  if (err instanceof AnthropicErrors.APIError || err instanceof OpenAI.APIError) {
    const status = err.status;
    if (status === 401) return `${label} hat die Zugangsdaten abgelehnt (401). Bitte Schlüssel prüfen bzw. neu hinterlegen.`;
    if (status === 403)
      return provider === "BEDROCK"
        ? `Amazon Bedrock verweigert den Zugriff (403): Fehlt dem IAM-Benutzer die Berechtigung bedrock:InvokeModel für das Inferenzprofil, oder ist der Modellzugriff in der Region nicht freigeschaltet?${detail(err)}`
        : `${label} verweigert den Zugriff (403).${detail(err)}`;
    if (status === 404) return provider === "AZURE_OPENAI" ? `Azure OpenAI kennt das Deployment nicht (404). Endpunkt, Deployment-Name und (für Embeddings) API-Version prüfen.` : `${label} kennt das Modell nicht (404). Modellkennung prüfen.${detail(err)}`;
    if (status === 429) return `${label} meldet zu viele Anfragen bzw. ein erschöpftes Kontingent (429) – auch nach mehreren Wiederholungen.`;
    if (status !== undefined && status >= 500) return `${label} ist vorübergehend nicht verfügbar (HTTP ${status}).`;
    if (status === 400) return `${label} hat die Anfrage abgelehnt (400).${detail(err)}`;
    return `${label} hat die Anfrage abgelehnt${status ? ` (HTTP ${status})` : ""}.${detail(err)}`;
  }
  if (err instanceof Error) return `Unerwarteter Fehler beim Aufruf von ${label}: ${err.message.slice(0, 240)}`;
  return `Unerwarteter Fehler beim Aufruf von ${label}.`;
}
