import OpenAI from "openai";
import type { ChatCompletion, ChatCompletionCreateParamsNonStreaming } from "openai/resources/chat/completions";

/**
 * Azure OpenAI als Sprachmodell – Abbildung der Anfragen und Antworten (ohne Netzwerk, damit einzeln prüfbar).
 *
 * Aufruf über die **v1-API** von Azure OpenAI (`POST https://<ressource>.openai.azure.com/openai/v1/chat/completions`)
 * mit dem Standard-Client des `openai`-SDK, wie es das SDK für die v1-API vorsieht: Basisadresse `…/openai/v1`,
 * Schlüssel im Header `api-key`, `model` = Name des Deployments, keine `api-version`. Die v1-API nimmt neue Modelle
 * und Parameter (z. B. `max_completion_tokens`) ohne Wechsel der API-Version an.
 *
 * Strukturierte Antwort: Das Werkzeug der übrigen Anbieter wird zur **Funktion** (`tools`), deren Aufruf
 * `tool_choice` erzwingt – dasselbe Muster wie bei Claude. Bewusst ohne `strict: true` (Structured Outputs): Der
 * strikte Modus verlangt, dass jedes Feld Pflicht ist, und kennt manche Schlüsselwörter der Zod-Schemata nicht
 * (z. B. Längengrenzen) – ein abweichendes Schema würde Azure mit 400 ablehnen. Maßgeblich bleibt die Zod-Prüfung
 * beim Aufrufer; das Schema ist für das Modell die Vorgabe, nicht die Garantie.
 */

/** Zuschlag auf die Längengrenze: Reasoning-Modelle zählen ihre internen Denk-Token zu `max_completion_tokens`. */
export const AZURE_REASONING_HEADROOM = 4096;

export type AzureChatInput = { model: string; system: string; user: string; maxTokens: number; tool?: { name: string; description: string; inputSchema: Record<string, unknown> }; images?: { mediaType: string; data: string }[] };

export function toAzureChatRequest(input: AzureChatInput): ChatCompletionCreateParamsNonStreaming {
  return {
    model: input.model,
    // „system“ statt „developer“: Azure nimmt „system“ bei allen Chat-Modellen an (bei Reasoning-Modellen als developer).
    messages: [
      { role: "system", content: input.system },
      input.images?.length
        ? { role: "user", content: [...input.images.map((img) => ({ type: "image_url" as const, image_url: { url: `data:${img.mediaType};base64,${img.data}` } })), { type: "text" as const, text: input.user }] }
        : { role: "user", content: input.user },
    ],
    max_completion_tokens: input.maxTokens + AZURE_REASONING_HEADROOM,
    ...(input.tool
      ? {
          tools: [{ type: "function" as const, function: { name: input.tool.name, description: input.tool.description, parameters: input.tool.inputSchema } }],
          // Ohne `parallel_tool_calls`: manche Reasoning-Modelle lehnen den Parameter ab, und die benannte Funktion ergibt ohnehin einen Aufruf.
          tool_choice: { type: "function" as const, function: { name: input.tool.name } },
        }
      : {}),
  };
}

export type ParsedAzureChat = {
  text: string;
  toolCalls: { name: string; input: unknown }[];
  /** Vereinheitlicht: „max_tokens“ (abgeschnitten), „content_filter“, sonst der Wert von Azure. */
  stopReason: string | null;
  inputTokens: number;
  outputTokens: number;
  /** Bei `content_filter`: die deutsche Meldung mit den Kategorien, die angeschlagen haben. */
  filterMessage?: string;
};

/**
 * Antwort der Chat-Completions-API. Funktionsargumente kommen als JSON-Text; ist er kein gültiges JSON, entfällt der
 * Aufruf (der Aufrufer meldet dann „kein strukturiertes Ergebnis“).
 */
export function parseAzureChatResponse(completion: ChatCompletion): ParsedAzureChat {
  const choice = completion.choices?.[0];
  const finish = choice?.finish_reason ?? null;
  const message = choice?.message;
  const toolCalls: ParsedAzureChat["toolCalls"] = [];
  for (const call of message?.tool_calls ?? []) {
    if (call.type !== "function") continue;
    try {
      toolCalls.push({ name: call.function.name, input: JSON.parse(call.function.arguments) as unknown });
    } catch {
      // ungültiges JSON – zählt als fehlendes Ergebnis
    }
  }
  return {
    text: typeof message?.content === "string" ? message.content : "",
    toolCalls,
    stopReason: finish === "length" ? "max_tokens" : finish,
    inputTokens: completion.usage?.prompt_tokens ?? 0,
    outputTokens: completion.usage?.completion_tokens ?? 0,
    // Azure-Erweiterung der Antwort: je Auswahl `content_filter_results` mit den Kategorien des Inhaltsfilters.
    ...(finish === "content_filter" ? { filterMessage: contentFilterResponseMessage(filteredCategories((choice as { content_filter_results?: unknown } | undefined)?.content_filter_results)) } : {}),
  };
}

const FILTER_CATEGORY: Record<string, string> = {
  hate: "Hass",
  sexual: "sexuelle Inhalte",
  violence: "Gewalt",
  self_harm: "Selbstverletzung",
  profanity: "Obszönität",
  jailbreak: "Jailbreak-Versuch (Prompt Shields)",
  indirect_attack: "indirekter Angriff (Prompt Shields)",
  protected_material_text: "geschützter Text",
  protected_material_code: "geschützter Code",
  custom_blocklists: "Sperrliste",
};

/** Kategorien, die laut `content_filter_result(s)` angeschlagen haben – deutsch, in fester Reihenfolge. */
export function filteredCategories(result: unknown): string[] {
  if (!result || typeof result !== "object") return [];
  const hits: string[] = [];
  for (const [key, value] of Object.entries(result as Record<string, unknown>)) {
    if (value && typeof value === "object" && (value as { filtered?: unknown }).filtered === true) hits.push(FILTER_CATEGORY[key] ?? key);
  }
  return [...new Set(hits)];
}

const filterText = (categories: string[]) => (categories.length ? ` (${categories.join(", ")})` : "");

/** Meldung, wenn der Inhaltsfilter von Azure die Antwort des Modells zurückhält (`finish_reason: content_filter`). */
export function contentFilterResponseMessage(categories: string[]): string {
  return `Azure OpenAI hat die Antwort des Modells durch den Inhaltsfilter zurückgehalten${filterText(categories)}. Für dieses Ticket lässt sich über Azure OpenAI kein Vorschlag erstellen; die Filterstufen lassen sich in Azure AI Foundry anpassen (siehe docs/AI.md).`;
}

/**
 * Lehnt Azure schon die Anfrage wegen des Inhaltsfilters ab (HTTP 400, `code: content_filter`, innen
 * `ResponsibleAIPolicyViolation`), eine deutsche Meldung – sonst `null`.
 */
export function describeAzureContentFilter(err: unknown): string | null {
  if (!(err instanceof OpenAI.APIError) || err.status !== 400) return null;
  const body = (err.error ?? {}) as { code?: unknown; innererror?: { code?: unknown; content_filter_result?: unknown } };
  const filtered = err.code === "content_filter" || body.code === "content_filter" || body.innererror?.code === "ResponsibleAIPolicyViolation";
  if (!filtered) return null;
  return `Azure OpenAI hat die Anfrage durch den Inhaltsfilter abgelehnt${filterText(filteredCategories(body.innererror?.content_filter_result))}: Der übermittelte Ticketinhalt wurde als bedenklich eingestuft. Für dieses Ticket lässt sich über Azure OpenAI kein Vorschlag erstellen; die Filterstufen lassen sich in Azure AI Foundry anpassen (siehe docs/AI.md).`;
}
