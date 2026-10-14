import type { AiProvider, AiPurpose } from "@/generated/prisma/enums";
import { prisma } from "@/lib/db";
import { AppError } from "@/lib/errors";
import { logger } from "@/lib/logger";
import { callCostMicros } from "./cost";
import { AiBlockedError, AI_BLOCK_MESSAGES, assertAvailable } from "./policy";
import { describeProviderError, sendEmbeddingRequest, sendLlmRequest, type LlmResponse, type ToolSpec } from "./providers";
import { embeddingConfigOf, llmConfigOf, loadAiSettings } from "./settings";

/**
 * KI-Gateway: der einzige Weg zu einem KI-Anbieter. Jeder Aufruf
 *   1. prüft vorher die Zulässigkeit (Hauptschalter, KI-Regel des Kunden, Einrichtung, Budget – `policy.ts`),
 *   2. läuft mit begrenzter Parallelität (höchstens zwei Aufrufe je Prozess) und Zeitlimit,
 *   3. wird in `AiCall` protokolliert – Anbieter, Modell, Zweck, Kunde/Ticket, Token, Dauer, Kosten, Fehler; nie der
 *      Inhalt von Prompt oder Antwort.
 * Fehler der Anbieter werden zu `AiProviderError` mit deutscher Meldung; Aufrufer im Worker fangen sie ab, damit
 * Ticketanlage und E-Mail-Eingang nie an der KI scheitern.
 */

export class AiProviderError extends AppError {
  constructor(message: string) {
    super("ai_provider_error", message, 502);
  }
}

export type CallMeta = { purpose: AiPurpose; organizationId: string | null; ticketId?: string | null; userId?: string | null };

// ───────────── Parallelität ─────────────

const MAX_CONCURRENT = 2;
let active = 0;
const waiting: (() => void)[] = [];

async function withSlot<T>(fn: () => Promise<T>): Promise<T> {
  if (active >= MAX_CONCURRENT) await new Promise<void>((resolve) => waiting.push(resolve));
  active++;
  try {
    return await fn();
  } finally {
    active--;
    waiting.shift()?.();
  }
}

// ───────────── Protokoll ─────────────

export async function recordAiCall(input: CallMeta & { provider: AiProvider; model: string; status: "SUCCESS" | "ERROR"; inputTokens: number; outputTokens: number; durationMs: number; errorMessage?: string | null }): Promise<string> {
  const [settings, price] = await Promise.all([
    loadAiSettings(),
    prisma.aiModelPrice.findUnique({ where: { provider_model: { provider: input.provider, model: input.model } } }),
  ]);
  const cost = callCostMicros(input.inputTokens, input.outputTokens, price);
  const row = await prisma.aiCall.create({
    data: {
      provider: input.provider,
      model: input.model.slice(0, 200),
      purpose: input.purpose,
      status: input.status,
      organizationId: input.organizationId,
      ticketId: input.ticketId ?? null,
      userId: input.userId ?? null,
      inputTokens: input.inputTokens,
      outputTokens: input.outputTokens,
      durationMs: Math.max(0, Math.round(input.durationMs)),
      costMicros: cost,
      currency: cost === null ? null : (settings?.currency ?? "EUR"),
      errorMessage: input.errorMessage?.slice(0, 1000) ?? null,
    },
  });
  return row.id;
}

// ───────────── Sprachmodell ─────────────

export type LlmResult = { provider: "BEDROCK" | "ANTHROPIC"; model: string; callId: string; response: LlmResponse };

/**
 * Ruft das eingestellte Sprachmodell auf. `skipAvailability` nur für den Verbindungstest der Verwaltung (feste
 * Testzeichenkette ohne Kundendaten).
 */
export async function callLlm(meta: CallMeta, request: { system: string; user: string; maxTokens: number; tool?: ToolSpec }, options: { skipAvailability?: boolean } = {}): Promise<LlmResult> {
  if (!options.skipAvailability) await assertAvailable("llm", meta.organizationId);
  const config = llmConfigOf(await loadAiSettings());
  if (!config) throw new AiBlockedError({ code: "llm_not_configured", message: AI_BLOCK_MESSAGES.llm_not_configured });
  const started = performance.now();
  let response: LlmResponse;
  try {
    response = await withSlot(() => sendLlmRequest(config, request));
  } catch (err) {
    const message = describeProviderError(err, config.provider);
    await recordAiCall({ ...meta, provider: config.provider, model: config.model, status: "ERROR", inputTokens: 0, outputTokens: 0, durationMs: performance.now() - started, errorMessage: message });
    logger.warn({ provider: config.provider, model: config.model, purpose: meta.purpose, error: message }, "KI-Aufruf fehlgeschlagen");
    throw new AiProviderError(message);
  }
  const truncated = response.stopReason === "max_tokens";
  const callId = await recordAiCall({
    ...meta,
    provider: config.provider,
    model: config.model,
    status: truncated ? "ERROR" : "SUCCESS",
    inputTokens: response.inputTokens,
    outputTokens: response.outputTokens,
    durationMs: performance.now() - started,
    errorMessage: truncated ? "Antwort abgeschnitten (max_tokens)" : null,
  });
  if (truncated) throw new AiProviderError("Die Antwort des Modells wurde abgeschnitten (Längengrenze erreicht). Bitte erneut versuchen.");
  return { provider: config.provider, model: config.model, callId, response };
}

/** Erzwungener Werkzeugaufruf: liefert die (noch ungeprüfte) Werkzeugeingabe des Modells. */
export async function callLlmTool(meta: CallMeta, request: { system: string; user: string; maxTokens: number; tool: ToolSpec }): Promise<LlmResult & { input: unknown }> {
  const result = await callLlm(meta, request);
  const block = result.response.content.find((b) => b.type === "tool_use" && b.name === request.tool.name);
  if (!block || block.type !== "tool_use") throw new AiProviderError("Das Modell hat kein strukturiertes Ergebnis geliefert. Bitte erneut versuchen.");
  return { ...result, input: block.input };
}

// ───────────── Embeddings ─────────────

export type EmbeddingResult = { vectors: number[][]; model: string; callId: string };

/** Embeddings für Texte, die alle zu `meta.organizationId` gehören (oder zu keinem Kunden). */
export async function embedTexts(meta: CallMeta, texts: string[], options: { skipAvailability?: boolean } = {}): Promise<EmbeddingResult> {
  if (!options.skipAvailability) await assertAvailable("embeddings", meta.organizationId);
  const config = embeddingConfigOf(await loadAiSettings());
  if (!config) throw new AiBlockedError({ code: "embeddings_not_configured", message: AI_BLOCK_MESSAGES.embeddings_not_configured });
  const started = performance.now();
  try {
    const res = await withSlot(() => sendEmbeddingRequest(config, texts));
    const callId = await recordAiCall({ ...meta, provider: "AZURE_OPENAI", model: config.deployment, status: "SUCCESS", inputTokens: res.inputTokens, outputTokens: 0, durationMs: performance.now() - started });
    return { vectors: res.vectors, model: config.deployment, callId };
  } catch (err) {
    const message = describeProviderError(err, "AZURE_OPENAI");
    await recordAiCall({ ...meta, provider: "AZURE_OPENAI", model: config.deployment, status: "ERROR", inputTokens: 0, outputTokens: 0, durationMs: performance.now() - started, errorMessage: message });
    logger.warn({ purpose: meta.purpose, error: message }, "Embedding-Aufruf fehlgeschlagen");
    throw new AiProviderError(message);
  }
}
