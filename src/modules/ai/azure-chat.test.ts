import OpenAI from "openai";
import type { ChatCompletion } from "openai/resources/chat/completions";
import { describe, expect, it } from "vitest";
import { AZURE_REASONING_HEADROOM, contentFilterResponseMessage, describeAzureContentFilter, filteredCategories, parseAzureChatResponse, toAzureChatRequest } from "./azure-chat";
import { describeProviderError } from "./providers";

const tool = { name: "ticket_analyse", description: "Analyse", inputSchema: { type: "object", properties: { summary: { type: "string", maxLength: 500 } }, required: ["summary"] } };

function completion(choice: Record<string, unknown>, usage: Record<string, number> | null = { prompt_tokens: 120, completion_tokens: 30, total_tokens: 150 }): ChatCompletion {
  return { id: "chatcmpl-1", object: "chat.completion", created: 0, model: "gpt-chat-eu", choices: [{ index: 0, logprobs: null, ...choice }], ...(usage ? { usage } : {}) } as unknown as ChatCompletion;
}

describe("Azure OpenAI: Anfrage", () => {
  it("bildet System, Nutzer, Längengrenze und das erzwungene Werkzeug auf Chat Completions ab", () => {
    const req = toAzureChatRequest({ model: "gpt-chat-eu", system: "Regeln", user: "<ticket_daten_ab>{}</ticket_daten_ab>", maxTokens: 3000, tool });
    expect(req.model).toBe("gpt-chat-eu");
    expect(req.messages).toEqual([
      { role: "system", content: "Regeln" },
      { role: "user", content: "<ticket_daten_ab>{}</ticket_daten_ab>" },
    ]);
    // max_completion_tokens (nicht max_tokens): von allen aktuellen Modellen angenommen, mit Zuschlag für Reasoning-Token.
    expect(req.max_completion_tokens).toBe(3000 + AZURE_REASONING_HEADROOM);
    expect(req).not.toHaveProperty("max_tokens");
    expect(req).not.toHaveProperty("temperature");
    expect(req.tools).toEqual([{ type: "function", function: { name: "ticket_analyse", description: "Analyse", parameters: tool.inputSchema } }]);
    expect(req.tool_choice).toEqual({ type: "function", function: { name: "ticket_analyse" } });
    expect(req).not.toHaveProperty("parallel_tool_calls");
    // Kein strikter Modus und kein response_format: Zod beim Aufrufer bleibt maßgeblich.
    expect(JSON.stringify(req)).not.toContain("strict");
    expect(req).not.toHaveProperty("response_format");
  });

  it("ohne Werkzeug: reine Textanfrage (Verbindungstest)", () => {
    const req = toAzureChatRequest({ model: "gpt-chat-eu", system: "Verbindungstest.", user: "Antworte nur mit dem Wort OK.", maxTokens: 16 });
    expect(req).not.toHaveProperty("tools");
    expect(req).not.toHaveProperty("tool_choice");
  });
});

describe("Azure OpenAI: Antwort", () => {
  it("liest den erzwungenen Funktionsaufruf (JSON-Argumente) und die Token", () => {
    const parsed = parseAzureChatResponse(
      completion({ finish_reason: "stop", message: { role: "assistant", content: null, refusal: null, tool_calls: [{ id: "call_1", type: "function", function: { name: "ticket_analyse", arguments: '{"summary":"Drucker defekt"}' } }] } }),
    );
    expect(parsed).toEqual({ text: "", toolCalls: [{ name: "ticket_analyse", input: { summary: "Drucker defekt" } }], stopReason: "stop", inputTokens: 120, outputTokens: 30 });
  });

  it("ungültiges JSON in den Argumenten zählt als fehlendes Ergebnis", () => {
    const parsed = parseAzureChatResponse(completion({ finish_reason: "stop", message: { role: "assistant", content: null, tool_calls: [{ id: "c", type: "function", function: { name: "ticket_analyse", arguments: '{"summary":' } }] } }));
    expect(parsed.toolCalls).toEqual([]);
  });

  it("Text, fehlende Token und abgeschnittene Antworten", () => {
    expect(parseAzureChatResponse(completion({ finish_reason: "stop", message: { role: "assistant", content: "OK" } }, null))).toMatchObject({ text: "OK", toolCalls: [], inputTokens: 0, outputTokens: 0 });
    // „length“ wird wie bei Claude zu „max_tokens“ – das Gateway behandelt beides gleich.
    expect(parseAzureChatResponse(completion({ finish_reason: "length", message: { role: "assistant", content: "…" } })).stopReason).toBe("max_tokens");
  });

  it("Inhaltsfilter auf der Antwort: finish_reason content_filter mit deutscher Meldung und Kategorien", () => {
    const parsed = parseAzureChatResponse(
      completion({ finish_reason: "content_filter", message: { role: "assistant", content: null }, content_filter_results: { hate: { filtered: false, severity: "safe" }, violence: { filtered: true, severity: "high" } } }),
    );
    expect(parsed.stopReason).toBe("content_filter");
    expect(parsed.filterMessage).toBe(contentFilterResponseMessage(["Gewalt"]));
    expect(parsed.filterMessage).toContain("durch den Inhaltsfilter zurückgehalten (Gewalt)");
    expect(parsed.inputTokens).toBe(120);
  });

  it("Kategorien des Inhaltsfilters: nur angeschlagene, deutsch benannt", () => {
    expect(filteredCategories({ hate: { filtered: true }, self_harm: { filtered: true }, sexual: { filtered: false }, jailbreak: { filtered: true, detected: true }, neu: { filtered: true } })).toEqual([
      "Hass",
      "Selbstverletzung",
      "Jailbreak-Versuch (Prompt Shields)",
      "neu",
    ]);
    expect(filteredCategories(null)).toEqual([]);
    expect(filteredCategories("x")).toEqual([]);
  });
});

describe("Azure OpenAI: Fehler", () => {
  const filterBody = {
    error: {
      message: "The response was filtered due to the prompt triggering Azure OpenAI's content management policy.",
      type: null,
      param: "prompt",
      code: "content_filter",
      status: 400,
      innererror: { code: "ResponsibleAIPolicyViolation", content_filter_result: { hate: { filtered: false }, jailbreak: { filtered: true, detected: true } } },
    },
  };

  it("400 content_filter wird zur verständlichen deutschen Meldung", () => {
    const err = OpenAI.APIError.generate(400, filterBody, undefined, new Headers());
    const message = describeAzureContentFilter(err);
    expect(message).toContain("Azure OpenAI hat die Anfrage durch den Inhaltsfilter abgelehnt (Jailbreak-Versuch (Prompt Shields))");
    expect(describeProviderError(err, "AZURE_OPENAI")).toBe(message);
  });

  it("andere 400-Fehler bleiben bei der allgemeinen Meldung", () => {
    const err = OpenAI.APIError.generate(400, { error: { code: "invalid_request_error", message: "tools not supported" } }, undefined, new Headers());
    expect(describeAzureContentFilter(err)).toBeNull();
    expect(describeProviderError(err, "AZURE_OPENAI")).toContain("Azure OpenAI hat die Anfrage abgelehnt (400)");
    expect(describeAzureContentFilter(new Error("x"))).toBeNull();
  });

  it("401, 404, 429 und 5xx", () => {
    const of = (status: number) => describeProviderError(OpenAI.APIError.generate(status, { error: { message: "m" } }, undefined, new Headers()), "AZURE_OPENAI");
    expect(of(401)).toContain("Zugangsdaten abgelehnt (401)");
    expect(of(404)).toContain("kennt das Deployment nicht (404)");
    expect(of(429)).toContain("zu viele Anfragen");
    expect(of(503)).toContain("vorübergehend nicht verfügbar (HTTP 503)");
    expect(describeProviderError(new OpenAI.APIConnectionTimeoutError(), "AZURE_OPENAI")).toBe("Azure OpenAI antwortet nicht (Zeitüberschreitung).");
  });
});
