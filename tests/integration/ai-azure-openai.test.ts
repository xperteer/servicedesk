import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { PATCH as settingsPatchRoute, GET as settingsRoute } from "@/app/api/v1/admin/ai/route";
import { POST as testRoute } from "@/app/api/v1/admin/ai/test/route";
import { POST as draftRoute } from "@/app/api/v1/tickets/[id]/copilot/draft/route";
import { POST as rewriteRoute } from "@/app/api/v1/tickets/[id]/copilot/rewrite/route";
import { prisma } from "@/lib/db";
import { updateAiSettings } from "@/modules/ai/admin";
import { processPendingAnalyses, requestAnalysis } from "@/modules/ai/analysis";
import { AZURE_REASONING_HEADROOM } from "@/modules/ai/azure-chat";
import { draftLimiter, rewriteLimiter } from "@/modules/ai/copilot";
import { aiSettingsSchema } from "@/modules/ai/schemas";
import { normalizeAzureEndpoint } from "@/modules/ai/settings";
import { createKnowledgeDraftFromTicket } from "@/modules/knowledge/draft";
import { addComment, createTicket } from "@/modules/tickets/service";
import type { FakeAi, FakeRequest } from "../support/fake-ai";
import { AZURE_CHAT_DEPLOYMENT, configureAi, EMBEDDING_DEPLOYMENT, sentText, setPrices, startFakeAi, stopFakeAi } from "./ai-helpers";
import { callRoute } from "./api-helpers";
import { html, seedFixtures, type Fixtures } from "./helpers";

/**
 * Azure OpenAI als Sprachmodell – über das echte `openai`-SDK gegen den Nachbau (`tests/support/fake-ai.ts`, v1-API
 * `/openai/v1/chat/completions`): Einstellungen, Verbindungstest, Analyse, Copilot (Entwurf, Umschreiben),
 * Wissensentwurf, Token und Kosten in `AiCall`, Fehler (Inhaltsfilter, 429 mit Retry-After, 404, 401, ungültiges JSON).
 */

let fake: FakeAi;
let f: Fixtures;

beforeAll(async () => {
  fake = await startFakeAi();
});
afterAll(async () => {
  await stopFakeAi(fake);
});
beforeEach(async () => {
  f = await seedFixtures();
  fake.reset();
  draftLimiter.reset();
  rewriteLimiter.reset();
});

const chatRequests = () => fake.requests.filter((r) => r.kind === "azure-chat");
const claudeRequests = () => fake.requests.filter((r) => r.kind === "anthropic" || r.kind === "bedrock");

async function alphaTicket(subject = "Drucker druckt leere Seiten", text = "Seit dem Update druckt der Drucker im Lager nur leere Seiten.") {
  const t = await createTicket(f.adminCtx, {
    subject,
    descriptionHtml: html(text),
    organizationId: f.orgA.id,
    contactId: f.contactA.id,
    priority: "NORMAL",
    channel: "MANUAL",
    tags: [],
  });
  await addComment(f.adminCtx, String(t.number), {
    kind: "INTERNAL_NOTE",
    bodyHtml: html("Admin-Kennwort: STRENGGEHEIM"),
    attachmentIds: [],
  });
  return t;
}

function expectAzureTransport(req: FakeRequest) {
  // v1-API: fester Pfad, keine api-version, Schlüssel nur im Header api-key, model = Chat-Deployment.
  expect(req.path).toBe("/openai/v1/chat/completions");
  expect(req.headers["api-key"]).toBe(fake.azureApiKey);
  expect(req.headers.authorization).toBeUndefined();
  expect(req.body.model).toBe(AZURE_CHAT_DEPLOYMENT);
}

describe("Azure OpenAI als Sprachmodell: Einstellungen", () => {
  it("Anbieter wählen, Chat-Deployment speichern; Endpunkt und Schlüssel der Embeddings werden mitgenutzt, nie herausgegeben", async () => {
    const res = await callRoute(settingsPatchRoute, f.admin, {
      method: "PATCH",
      body: {
        llmProvider: "AZURE_OPENAI",
        embeddingEndpoint: fake.origin,
        embeddingApiKey: fake.azureApiKey,
        azureChatDeployment: AZURE_CHAT_DEPLOYMENT,
        embeddingDeployment: EMBEDDING_DEPLOYMENT,
        embeddingApiVersion: "2024-10-21",
      },
    });
    expect(res.status, res.text).toBe(200);
    expect(res.text).not.toContain(fake.azureApiKey);
    expect(res.json).toMatchObject({
      llmProvider: "AZURE_OPENAI",
      llmConfigured: true,
      embeddings: {
        configured: true,
        chatDeployment: AZURE_CHAT_DEPLOYMENT,
        apiKey: { stored: true, last4: fake.azureApiKey.slice(-4) },
      },
    });
    // Preise: Chat- und Embedding-Deployment als eigene Modelle von Azure OpenAI.
    const prices = (
      res.json.prices as {
        provider: string;
        model: string;
        configured: boolean;
      }[]
    ).filter((p) => p.provider === "AZURE_OPENAI");
    expect(prices.map((p) => p.model).sort()).toEqual([AZURE_CHAT_DEPLOYMENT, EMBEDDING_DEPLOYMENT].sort());

    const audit = await prisma.auditLog.findFirstOrThrow({
      where: { action: "ai.settings_update" },
    });
    expect(audit.metadata).toMatchObject({
      llmProvider: "AZURE_OPENAI",
      azureChatDeployment: AZURE_CHAT_DEPLOYMENT,
      embeddingApiKey: "set",
    });
    expect(JSON.stringify(audit)).not.toContain(fake.azureApiKey);
    expect((await callRoute(settingsRoute, f.admin)).text).not.toContain(fake.azureApiKey);

    // Ohne Chat-Deployment ist das Sprachmodell nicht eingerichtet (Embeddings bleiben es).
    const without = await updateAiSettings(f.adminCtx, aiSettingsSchema.parse({ azureChatDeployment: null }));
    expect(without).toMatchObject({
      llmConfigured: false,
      embeddings: { configured: true },
    });
  });

  it("Endpunkt nur als Azure-OpenAI-Adresse; Chat- und Embedding-Deployment verschieden", async () => {
    for (const endpoint of ["https://example.com", "http://example.com", "https://sd.openai.azure.com.evil.example", "https://sd.openai.azure.com/anderer/pfad"]) {
      const res = await callRoute(settingsPatchRoute, f.admin, {
        method: "PATCH",
        body: { embeddingEndpoint: endpoint },
      });
      expect(res.status, endpoint).toBe(400);
      expect(res.text).toContain("Azure-OpenAI-Ressource");
    }
    // Aus dem Portal kopierte Varianten werden vereinheitlicht.
    const ok = await callRoute(settingsPatchRoute, f.admin, {
      method: "PATCH",
      body: { embeddingEndpoint: "https://sd-eu.openai.azure.com/openai/v1/" },
    });
    expect(ok.status, ok.text).toBe(200);
    expect(ok.json).toMatchObject({
      embeddings: { endpoint: "https://sd-eu.openai.azure.com" },
    });
    expect(normalizeAzureEndpoint("https://sd-eu.cognitiveservices.azure.com/")).toBe("https://sd-eu.cognitiveservices.azure.com");
    expect(normalizeAzureEndpoint("https://user:pw@sd-eu.openai.azure.com")).toBeNull();
    expect(normalizeAzureEndpoint("https://openai.azure.com")).toBeNull();

    const same = await callRoute(settingsPatchRoute, f.admin, {
      method: "PATCH",
      body: { azureChatDeployment: "gleich", embeddingDeployment: "gleich" },
    });
    expect(same.status).toBe(400);
    expect(same.text).toContain("verschiedene Bereitstellungen");
  });

  it("Verbindungstest: kleiner Aufruf über die v1-API, protokolliert als Azure OpenAI mit dem Chat-Deployment", async () => {
    await configureAi(f.adminCtx, fake, {
      provider: "AZURE_OPENAI",
      enabled: false,
    });
    const res = await callRoute(testRoute, f.admin, {
      method: "POST",
      body: { target: "llm" },
    });
    expect(res.status).toBe(200);
    expect(res.json).toMatchObject({ ok: true });
    expect(JSON.stringify(res.json.steps)).toContain(`Chat-Deployment „${AZURE_CHAT_DEPLOYMENT}“`);
    expect(JSON.stringify(res.json.steps)).toContain("„OK“");
    expect(claudeRequests()).toHaveLength(0);
    const [req] = chatRequests();
    expectAzureTransport(req!);
    expect(req!.body).not.toHaveProperty("tools");
    const call = await prisma.aiCall.findFirstOrThrow({
      where: { purpose: "CONNECTION_TEST" },
    });
    expect(call).toMatchObject({
      provider: "AZURE_OPENAI",
      model: AZURE_CHAT_DEPLOYMENT,
      status: "SUCCESS",
      inputTokens: 12,
      outputTokens: 2,
    });
  });
});

describe("Azure OpenAI als Sprachmodell: Funktionen", () => {
  it("Ticket-Analyse: erzwungener Funktionsaufruf, Zod-geprüftes Ergebnis, Token und Kosten – ohne interne Notizen", async () => {
    await configureAi(f.adminCtx, fake, {
      provider: "AZURE_OPENAI",
      autoAnalysis: false,
    });
    await setPrices(f.adminCtx, "AZURE_OPENAI");
    const t = await alphaTicket();
    fake.reset();
    await requestAnalysis(f.adminCtx, String(t.number));
    expect(await processPendingAnalyses()).toMatchObject({ succeeded: 1 });

    const analysis = await prisma.ticketAnalysis.findFirstOrThrow({
      where: { ticketId: t.id },
    });
    expect(analysis).toMatchObject({
      status: "SUCCEEDED",
      provider: "AZURE_OPENAI",
      model: AZURE_CHAT_DEPLOYMENT,
    });
    expect((analysis.result as { summary: string }).summary).toContain("Drucker druckt leere Seiten");

    const [req] = chatRequests();
    expectAzureTransport(req!);
    expect(claudeRequests()).toHaveLength(0);
    const body = req!.body as {
      messages: { role: string; content: string }[];
      tools: {
        type: string;
        function: { name: string; parameters: { type: string } };
      }[];
      tool_choice: unknown;
      max_completion_tokens: number;
    };
    expect(body.messages.map((m) => m.role)).toEqual(["system", "user"]);
    // Datenblöcke nur in der Nutzer-Nachricht, die Regeln im Systemprompt – wie bei Claude.
    expect(body.messages[0]!.content).toContain("Sicherheitsregeln");
    expect(body.messages[0]!.content).not.toContain("Drucker druckt leere Seiten");
    expect(body.messages[1]!.content).toMatch(/<ticket_daten_[0-9a-f]+>/);
    expect(body.tools[0]).toMatchObject({
      type: "function",
      function: { name: "ticket_analyse", parameters: { type: "object" } },
    });
    expect(body.tool_choice).toEqual({
      type: "function",
      function: { name: "ticket_analyse" },
    });
    expect(body.max_completion_tokens).toBe(3000 + AZURE_REASONING_HEADROOM);
    expect(sentText(fake)).not.toContain("STRENGGEHEIM");

    const call = await prisma.aiCall.findUniqueOrThrow({
      where: { id: analysis.aiCallId! },
    });
    expect(call).toMatchObject({
      provider: "AZURE_OPENAI",
      model: AZURE_CHAT_DEPLOYMENT,
      purpose: "TICKET_ANALYSIS",
      status: "SUCCESS",
      organizationId: f.orgA.id,
      ticketId: t.id,
      outputTokens: 180,
    });
    expect(call.inputTokens).toBeGreaterThan(50);
    // 3,00 / 15,00 je 1 Mio. Token
    expect(call.costMicros).toBe(call.inputTokens * 3 + 180 * 15);
  });

  it("Copilot: Entwurf und Umschreiben über Azure OpenAI; Wissensentwurf ebenso", async () => {
    await configureAi(f.adminCtx, fake, {
      provider: "AZURE_OPENAI",
      autoAnalysis: false,
    });
    const t = await alphaTicket("Kassensystem gesperrt", "Unser Benutzer ist im Kassensystem gesperrt.");
    fake.reset();

    const res = await callRoute(draftRoute, f.agent, {
      method: "POST",
      params: { id: String(t.number) },
      body: {
        tone: "FACTUAL",
        language: "EN",
        instruction: "Neustart empfehlen",
      },
    });
    expect(res.status, res.text).toBe(200);
    expect(res.json.draftHtml).toContain("<p>Hello,</p>");
    expect(res.json).toMatchObject({
      language: "EN",
      openQuestions: ["Ist die Version des Kunden bekannt?"],
    });
    const draft = await prisma.aiDraft.findFirstOrThrow({
      where: { ticketId: t.id },
    });
    expect(draft).toMatchObject({
      provider: "AZURE_OPENAI",
      model: AZURE_CHAT_DEPLOYMENT,
    });
    expect(await prisma.aiCall.findUniqueOrThrow({ where: { id: draft.aiCallId! } })).toMatchObject({
      provider: "AZURE_OPENAI",
      purpose: "COPILOT_DRAFT",
      status: "SUCCESS",
      userId: f.agent.id,
    });
    const draftReq = chatRequests().at(-1)!;
    expectAzureTransport(draftReq);
    expect(draftReq.body.tool_choice).toEqual({
      type: "function",
      function: { name: "antwort_entwurf" },
    });
    expect(sentText(fake)).not.toContain("STRENGGEHEIM");

    const rewrite = await callRoute(rewriteRoute, f.agent, {
      method: "POST",
      params: { id: String(t.number) },
      body: { text: "Bitte starten Sie neu.", mode: "FRIENDLIER" },
    });
    expect(rewrite.status, rewrite.text).toBe(200);
    expect(rewrite.json.text).toBe("Gern: Bitte starten Sie neu.");
    expect(chatRequests().at(-1)!.body.tool_choice).toEqual({
      type: "function",
      function: { name: "text_umschreiben" },
    });

    const article = await createKnowledgeDraftFromTicket(f.agentCtx, String(t.number));
    expect(
      await prisma.knowledgeArticle.findUniqueOrThrow({
        where: { id: article.id },
      }),
    ).toMatchObject({
      title: "Lösung: Kassensystem gesperrt",
      aiGenerated: true,
      status: "DRAFT",
    });
    expect(
      await prisma.aiCall.count({
        where: {
          provider: "AZURE_OPENAI",
          model: AZURE_CHAT_DEPLOYMENT,
          purpose: {
            in: ["COPILOT_DRAFT", "COPILOT_REWRITE", "KNOWLEDGE_DRAFT"],
          },
          status: "SUCCESS",
        },
      }),
    ).toBe(3);
    expect(claudeRequests()).toHaveLength(0);
  });
});

describe("Azure OpenAI als Sprachmodell: Fehler", () => {
  /** Neues Ticket analysieren; `prepare` richtet den Nachbau nach dem Zurücksetzen ein (Fehler, Antworten). */
  async function analyse(prepare: () => void = () => undefined) {
    const t = await alphaTicket();
    fake.reset();
    prepare();
    await requestAnalysis(f.adminCtx, String(t.number));
    await processPendingAnalyses();
    return prisma.ticketAnalysis.findFirstOrThrow({
      where: { ticketId: t.id },
      orderBy: { version: "desc" },
    });
  }

  beforeEach(async () => {
    await configureAi(f.adminCtx, fake, {
      provider: "AZURE_OPENAI",
      autoAnalysis: false,
    });
  });

  it("Inhaltsfilter lehnt die Anfrage ab (400 content_filter): fehlgeschlagene Analyse mit deutscher Meldung, keine Wiederholung", async () => {
    const analysis = await analyse(() =>
      fake.failNext({
        kind: "azure-chat",
        status: 400,
        body: {
          error: {
            message: "The response was filtered due to the prompt triggering Azure OpenAI's content management policy.",
            type: null,
            param: "prompt",
            code: "content_filter",
            status: 400,
            innererror: {
              code: "ResponsibleAIPolicyViolation",
              content_filter_result: {
                violence: { filtered: true, severity: "medium" },
                hate: { filtered: false, severity: "safe" },
              },
            },
          },
        },
      }),
    );
    expect(analysis.status).toBe("FAILED");
    expect(analysis.error).toContain("Azure OpenAI hat die Anfrage durch den Inhaltsfilter abgelehnt (Gewalt)");
    expect(chatRequests()).toHaveLength(1);
    expect(
      await prisma.aiCall.findFirstOrThrow({
        where: { purpose: "TICKET_ANALYSIS" },
      }),
    ).toMatchObject({
      provider: "AZURE_OPENAI",
      status: "ERROR",
      errorMessage: expect.stringContaining("Inhaltsfilter"),
    });
  });

  it("Inhaltsfilter hält die Antwort zurück (finish_reason content_filter): Fehler, Token trotzdem erfasst", async () => {
    const analysis = await analyse(() => {
      fake.respondAzure = () => ({
        choices: [
          {
            index: 0,
            finish_reason: "content_filter",
            message: { role: "assistant", content: null },
            content_filter_results: {
              self_harm: { filtered: true, severity: "high" },
            },
          },
        ],
        usage: { prompt_tokens: 900, completion_tokens: 12, total_tokens: 912 },
      });
    });
    expect(analysis.status).toBe("FAILED");
    expect(analysis.error).toContain("Antwort des Modells durch den Inhaltsfilter zurückgehalten (Selbstverletzung)");
    expect(
      await prisma.aiCall.findFirstOrThrow({
        where: { purpose: "TICKET_ANALYSIS" },
      }),
    ).toMatchObject({ status: "ERROR", inputTokens: 900, outputTokens: 12 });
  });

  it("429 mit Retry-After: das SDK wartet und wiederholt; dauerhaft 429 ergibt eine deutsche Meldung", async () => {
    const started = Date.now();
    const retried = await analyse(() =>
      fake.failNext({
        kind: "azure-chat",
        status: 429,
        headers: { "retry-after": "1" },
        body: {
          error: {
            code: "429",
            message: "Requests to the ChatCompletions_Create Operation have exceeded token rate limit.",
          },
        },
      }),
    );
    expect(retried.status).toBe("SUCCEEDED");
    expect(Date.now() - started).toBeGreaterThanOrEqual(900);
    expect(chatRequests()).toHaveLength(2);

    const failed = await analyse(() =>
      fake.failNext({
        kind: "azure-chat",
        status: 429,
        times: 3,
        headers: { "retry-after": "0" },
      }),
    );
    expect(failed.status).toBe("FAILED");
    expect(failed.error).toContain("Azure OpenAI meldet zu viele Anfragen");
    expect(chatRequests()).toHaveLength(3);
  });

  it("unbekanntes Deployment (404), falscher Schlüssel (401), ungültiges JSON, abgeschnittene Antwort", async () => {
    await updateAiSettings(f.adminCtx, aiSettingsSchema.parse({ azureChatDeployment: "gibt-es-nicht" }));
    expect((await analyse()).error).toContain("Azure OpenAI kennt das Deployment nicht (404)");

    await updateAiSettings(
      f.adminCtx,
      aiSettingsSchema.parse({
        azureChatDeployment: AZURE_CHAT_DEPLOYMENT,
        embeddingApiKey: "falscher-schluessel-123",
      }),
    );
    expect((await analyse()).error).toContain("Azure OpenAI hat die Zugangsdaten abgelehnt (401)");

    await updateAiSettings(f.adminCtx, aiSettingsSchema.parse({ embeddingApiKey: fake.azureApiKey }));
    const reply = (args: string) => () => {
      fake.respondAzure = () => ({
        choices: [
          {
            index: 0,
            finish_reason: "stop",
            message: {
              role: "assistant",
              content: null,
              tool_calls: [
                {
                  id: "c1",
                  type: "function",
                  function: { name: "ticket_analyse", arguments: args },
                },
              ],
            },
          },
        ],
        usage: { prompt_tokens: 100, completion_tokens: 5, total_tokens: 105 },
      });
    };
    expect((await analyse(reply('{"summary": "abgebroch'))).error).toContain("kein strukturiertes Ergebnis");

    // Schema verletzt (Konfidenz außerhalb 0–1): Zod bleibt maßgeblich.
    expect((await analyse(reply(JSON.stringify({ summary: "x", confidence: 7 })))).status).toBe("FAILED");

    const truncated = await analyse(() => {
      fake.respondAzure = () => ({
        choices: [
          {
            index: 0,
            finish_reason: "length",
            message: { role: "assistant", content: null },
          },
        ],
        usage: {
          prompt_tokens: 100,
          completion_tokens: 7096,
          total_tokens: 7196,
        },
      });
    });
    expect(truncated.error).toContain("abgeschnitten");
    expect(
      await prisma.aiCall.findFirstOrThrow({
        where: { purpose: "TICKET_ANALYSIS" },
        orderBy: { createdAt: "desc" },
      }),
    ).toMatchObject({ status: "ERROR", outputTokens: 7096 });
  });
});
