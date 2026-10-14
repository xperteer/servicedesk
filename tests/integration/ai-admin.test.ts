import { NextRequest } from "next/server";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { GET as settingsRoute, PATCH as settingsPatchRoute } from "@/app/api/v1/admin/ai/route";
import { GET as costsRoute } from "@/app/api/v1/admin/ai/costs/route";
import { POST as testRoute } from "@/app/api/v1/admin/ai/test/route";
import { PUT as policyRoute } from "@/app/api/v1/organizations/[id]/ai-policy/route";
import { GET as organizationRoute } from "@/app/api/v1/organizations/[id]/route";
import { prisma } from "@/lib/db";
import { decryptSecret } from "@/lib/secret-box";
import { getAiCostOverview, getAiSettings, testAiConnection, updateAiSettings } from "@/modules/ai/admin";
import { callLlm, embedTexts, recordAiCall } from "@/modules/ai/gateway";
import { aiStatus, checkAvailability } from "@/modules/ai/policy";
import { aiSettingsSchema } from "@/modules/ai/schemas";
import { AI_SECRET_PURPOSE } from "@/modules/ai/settings";
import { monthKey } from "@/modules/ai/cost";
import { createSession, SESSION_COOKIE } from "@/modules/auth/session";
import type { FakeAi } from "../support/fake-ai";
import { ANTHROPIC_MODEL, BEDROCK_MODEL, configureAi, EMBEDDING_DEPLOYMENT, setPrices, startFakeAi, stopFakeAi } from "./ai-helpers";
import { seedFixtures, type Fixtures } from "./helpers";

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
});

async function request<P extends Record<string, string>>(route: (req: NextRequest, ctx: { params: Promise<P> }) => Promise<Response>, user: { id: string }, options: { method?: string; body?: unknown; params?: P; url?: string } = {}) {
  const { token } = await createSession({ userId: user.id, authMethod: "DEV" });
  const req = new NextRequest(options.url ?? "http://localhost:3000/api/v1/admin/ai", {
    method: options.method ?? "GET",
    headers: { cookie: `${SESSION_COOKIE}=${token}`, ...(options.body !== undefined ? { "content-type": "application/json", origin: "http://localhost:3000" } : {}) },
    body: options.body !== undefined ? JSON.stringify(options.body) : undefined,
  });
  const res = await route(req, { params: Promise.resolve(options.params ?? ({} as P)) });
  const text = await res.text();
  return { status: res.status, text, json: text ? (JSON.parse(text) as Record<string, unknown>) : null };
}

describe("KI-Einstellungen: Zugangsdaten", () => {
  it("speichert Schlüssel verschlüsselt und gibt sie nie heraus – weder in der API noch im Audit-Log", async () => {
    const res = await request(settingsPatchRoute, f.admin, {
      method: "PATCH",
      body: {
        llmProvider: "BEDROCK",
        bedrockRegion: "eu-central-1",
        bedrockModelId: BEDROCK_MODEL,
        bedrockAccessKeyId: fake.awsAccessKeyId,
        bedrockSecretAccessKey: fake.awsSecretAccessKey,
        anthropicApiKey: fake.anthropicApiKey,
        embeddingEndpoint: fake.origin,
        embeddingDeployment: EMBEDDING_DEPLOYMENT,
        embeddingApiVersion: "2024-10-21",
        embeddingApiKey: fake.azureApiKey,
      },
    });
    expect(res.status).toBe(200);
    for (const secret of [fake.awsAccessKeyId, fake.awsSecretAccessKey, fake.anthropicApiKey, fake.azureApiKey]) expect(res.text).not.toContain(secret);
    const view = res.json as { bedrock: { accessKeyId: { stored: boolean; last4: string } ; secretAccessKey: { stored: boolean } }; anthropic: { apiKey: { stored: boolean; last4: string } }; llmConfigured: boolean; embeddings: { configured: boolean } };
    expect(view.bedrock.accessKeyId).toMatchObject({ stored: true, last4: fake.awsAccessKeyId.slice(-4) });
    expect(view.bedrock.secretAccessKey).toEqual({ stored: true });
    expect(view.anthropic.apiKey.last4).toBe(fake.anthropicApiKey.slice(-4));
    expect(view.llmConfigured).toBe(true);
    expect(view.embeddings.configured).toBe(true);

    const row = await prisma.aiSettings.findUniqueOrThrow({ where: { id: "default" } });
    expect(row.bedrockSecretKeyEncrypted).toMatch(/^v1:/);
    expect(JSON.stringify(row)).not.toContain(fake.awsSecretAccessKey);
    expect(decryptSecret(row.bedrockSecretKeyEncrypted!, AI_SECRET_PURPOSE.bedrockSecretKey)).toBe(fake.awsSecretAccessKey);
    // Zweckbindung: der Wert lässt sich nicht als anderes Geheimnis entschlüsseln.
    expect(() => decryptSecret(row.bedrockSecretKeyEncrypted!, AI_SECRET_PURPOSE.anthropicApiKey)).toThrow();

    const audits = await prisma.auditLog.findMany({ where: { action: "ai.settings_update" } });
    expect(audits).toHaveLength(1);
    expect(JSON.stringify(audits)).not.toContain(fake.anthropicApiKey);
    expect(audits[0]!.metadata).toMatchObject({ bedrockSecretAccessKey: "set", anthropicApiKey: "set", embeddingApiKey: "set" });

    const get = await request(settingsRoute, f.admin);
    for (const secret of [fake.awsAccessKeyId, fake.awsSecretAccessKey, fake.anthropicApiKey, fake.azureApiKey]) expect(get.text).not.toContain(secret);
  });

  it("nur Administratoren; unsichere Endpunkte und ungültige Kennungen werden abgelehnt", async () => {
    expect((await request(settingsRoute, f.agent)).status).toBe(403);
    expect((await request(settingsPatchRoute, f.agent, { method: "PATCH", body: { enabled: true } })).status).toBe(403);
    const insecure = await request(settingsPatchRoute, f.admin, { method: "PATCH", body: { embeddingEndpoint: "http://example.com" } });
    expect(insecure.status).toBe(400);
    expect(insecure.text).toContain("https://");
    expect((await request(settingsPatchRoute, f.admin, { method: "PATCH", body: { bedrockRegion: "frankfurt" } })).status).toBe(400);
    expect((await request(settingsPatchRoute, f.admin, { method: "PATCH", body: { anthropicApiKey: "kurz" } })).status).toBe(400);
    // Einschalten ohne Einrichtung: abgelehnt.
    const enable = await request(settingsPatchRoute, f.admin, { method: "PATCH", body: { enabled: true } });
    expect(enable.status).toBe(400);
    expect(enable.text).toContain("vollständig eingerichtet");
  });

  it("Schlüssel entfernen nimmt die Einrichtung zurück", async () => {
    await configureAi(f.adminCtx, fake);
    await updateAiSettings(f.adminCtx, aiSettingsSchema.parse({ enabled: false }));
    const view = await updateAiSettings(f.adminCtx, aiSettingsSchema.parse({ anthropicApiKey: null }));
    expect(view.anthropic.apiKey.stored).toBe(false);
    expect(view.llmConfigured).toBe(false);
    const audit = await prisma.auditLog.findFirst({ where: { action: "ai.settings_update" }, orderBy: { at: "desc" } });
    expect(audit!.metadata).toMatchObject({ anthropicApiKey: "removed" });
  });
});

describe("KI: Verbindungstest", () => {
  it("Anthropic API: echter kleiner Aufruf über das SDK, protokolliert – auch bei ausgeschaltetem Hauptschalter", async () => {
    await configureAi(f.adminCtx, fake, { enabled: false });
    const res = await request(testRoute, f.admin, { method: "POST", body: { target: "llm" } });
    expect(res.status).toBe(200);
    expect(res.json).toMatchObject({ ok: true });
    const req = fake.requests.find((r) => r.kind === "anthropic")!;
    expect(req.headers["x-api-key"]).toBe(fake.anthropicApiKey);
    expect(req.headers["anthropic-version"]).toBeTruthy();
    expect(req.body).toMatchObject({ model: ANTHROPIC_MODEL, max_tokens: 16 });
    const call = await prisma.aiCall.findFirstOrThrow();
    expect(call).toMatchObject({ provider: "ANTHROPIC", model: ANTHROPIC_MODEL, purpose: "CONNECTION_TEST", status: "SUCCESS", inputTokens: 12, outputTokens: 2, costMicros: null });
    expect(await prisma.auditLog.count({ where: { action: "ai.test" } })).toBe(1);
  });

  it("Amazon Bedrock: signierte Anfrage an /model/<Inferenzprofil>/invoke mit anthropic_version", async () => {
    await configureAi(f.adminCtx, fake, { provider: "BEDROCK" });
    const result = await testAiConnection(f.adminCtx, "llm");
    expect(result.ok).toBe(true);
    const req = fake.requests.find((r) => r.kind === "bedrock")!;
    expect(decodeURIComponent(req.path)).toBe(`/model/${BEDROCK_MODEL}/invoke`);
    expect(req.headers.authorization).toMatch(new RegExp(`^AWS4-HMAC-SHA256 Credential=${fake.awsAccessKeyId}/\\d{8}/eu-central-1/bedrock/aws4_request`));
    expect(req.body.anthropic_version).toBe("bedrock-2023-05-31");
    expect(req.body.model).toBeUndefined();
  });

  it("Embeddings: Azure OpenAI mit api-key und api-version; 1536 Dimensionen", async () => {
    await configureAi(f.adminCtx, fake);
    const result = await testAiConnection(f.adminCtx, "embeddings");
    expect(result.ok).toBe(true);
    expect(result.steps.at(-1)!.message).toContain("1536 Dimensionen");
    const req = fake.requests.find((r) => r.kind === "azure")!;
    expect(req.path).toBe(`/openai/deployments/${EMBEDDING_DEPLOYMENT}/embeddings?api-version=2024-10-21`);
    expect(req.headers["api-key"]).toBe(fake.azureApiKey);
  });

  it("verständliche Fehlermeldungen bei falschen Zugangsdaten und fehlendem Zugriff", async () => {
    await configureAi(f.adminCtx, fake);
    fake.failNext({ kind: "anthropic", status: 401 });
    const auth = await testAiConnection(f.adminCtx, "llm");
    expect(auth.ok).toBe(false);
    expect(auth.steps.at(-1)!.message).toContain("Zugangsdaten abgelehnt (401)");

    await configureAi(f.adminCtx, fake, { provider: "BEDROCK" });
    fake.failNext({ kind: "bedrock", status: 403, body: { message: "not authorized to perform bedrock:InvokeModel" } });
    const denied = await testAiConnection(f.adminCtx, "llm");
    expect(denied.steps.at(-1)!.message).toContain("bedrock:InvokeModel");
    const failed = await prisma.aiCall.findFirst({ where: { status: "ERROR" }, orderBy: { createdAt: "desc" } });
    expect(failed!.errorMessage).toContain("403");
  });
});

describe("KI-Gateway: Wiederholung, Budget, Hauptschalter", () => {
  it("wiederholt bei 429 mit Retry-After und protokolliert genau einen Aufruf", async () => {
    await configureAi(f.adminCtx, fake);
    fake.failNext({ kind: "anthropic", status: 429, times: 2, headers: { "retry-after-ms": "5" } });
    const result = await callLlm({ purpose: "CONNECTION_TEST", organizationId: null }, { system: "s", user: "u", maxTokens: 10 });
    expect(result.response.outputTokens).toBe(2);
    expect(fake.count("anthropic")).toBe(3);
    expect(await prisma.aiCall.count()).toBe(1);
  });

  it("gibt nach mehreren Fehlversuchen mit einer Meldung auf (502) und protokolliert den Fehler", async () => {
    await configureAi(f.adminCtx, fake);
    fake.failNext({ kind: "anthropic", status: 503, times: 5, headers: { "retry-after-ms": "5" } });
    await expect(callLlm({ purpose: "TICKET_ANALYSIS", organizationId: f.orgA.id }, { system: "s", user: "u", maxTokens: 10 })).rejects.toMatchObject({ status: 502, message: expect.stringContaining("vorübergehend nicht verfügbar") });
    expect(fake.count("anthropic")).toBe(3); // 1 + 2 Wiederholungen
    expect(await prisma.aiCall.findFirst()).toMatchObject({ status: "ERROR", organizationId: f.orgA.id });
  });

  it("Hauptschalter aus, Kunde ausgeschlossen, Budget erreicht: kein Aufruf", async () => {
    await configureAi(f.adminCtx, fake, { enabled: false });
    await expect(callLlm({ purpose: "TICKET_ANALYSIS", organizationId: f.orgA.id }, { system: "s", user: "u", maxTokens: 10 })).rejects.toMatchObject({ code: "ai_blocked", details: { reason: "disabled" } });
    await expect(embedTexts({ purpose: "EMBEDDING_INDEX", organizationId: f.orgA.id }, ["x"])).rejects.toMatchObject({ code: "ai_blocked" });

    await updateAiSettings(f.adminCtx, aiSettingsSchema.parse({ enabled: true }));
    await prisma.organization.update({ where: { id: f.orgB.id }, data: { aiProcessing: "DISABLED" } });
    await expect(callLlm({ purpose: "TICKET_ANALYSIS", organizationId: f.orgB.id }, { system: "s", user: "u", maxTokens: 10 })).rejects.toMatchObject({ details: { reason: "customer_policy" } });
    await expect(embedTexts({ purpose: "EMBEDDING_INDEX", organizationId: f.orgB.id }, ["x"])).rejects.toMatchObject({ details: { reason: "customer_policy" } });

    // Budget 1,00 €: ein Aufruf mit bekannten Kosten von 1,20 € erreicht es.
    await updateAiSettings(f.adminCtx, aiSettingsSchema.parse({ monthlyBudgetCents: 100 }));
    await recordAiCall({ purpose: "TICKET_ANALYSIS", organizationId: f.orgA.id, provider: "ANTHROPIC", model: ANTHROPIC_MODEL, status: "SUCCESS", inputTokens: 0, outputTokens: 0, durationMs: 1 });
    await prisma.aiCall.updateMany({ data: { costMicros: 1_200_000, currency: "EUR" } });
    expect((await aiStatus()).budget.reached).toBe(true);
    expect(await checkAvailability("llm", f.orgA.id)).toMatchObject({ ok: false, code: "budget" });
    await expect(callLlm({ purpose: "TICKET_ANALYSIS", organizationId: f.orgA.id }, { system: "s", user: "u", maxTokens: 10 })).rejects.toMatchObject({ details: { reason: "budget" } });
    // Kosten in einer anderen Währung zählen nicht gegen das Budget.
    await prisma.aiCall.updateMany({ data: { currency: "USD" } });
    expect((await aiStatus()).budget.reached).toBe(false);

    expect(fake.count()).toBe(0);
  });
});

describe("KI: Kostenübersicht", () => {
  it("zählt Aufrufe, Token und Kosten je Zweck, Modell und Kunde; Aufrufe ohne Preis als „unbekannt“", async () => {
    await configureAi(f.adminCtx, fake);
    // Ohne Preis …
    await callLlm({ purpose: "TICKET_ANALYSIS", organizationId: f.orgA.id }, { system: "s", user: "u", maxTokens: 10 });
    // … dann mit Preisen.
    await setPrices(f.adminCtx);
    await callLlm({ purpose: "TICKET_ANALYSIS", organizationId: f.orgA.id }, { system: "s", user: "u", maxTokens: 10 });
    await callLlm({ purpose: "TICKET_ANALYSIS", organizationId: f.orgB.id }, { system: "s", user: "u", maxTokens: 10 });
    await embedTexts({ purpose: "EMBEDDING_INDEX", organizationId: f.orgA.id }, ["eins zwei drei vier"]);
    // Ein Aufruf aus dem Vormonat zählt nur im Verlauf.
    await prisma.aiCall.create({ data: { provider: "ANTHROPIC", model: ANTHROPIC_MODEL, purpose: "TICKET_ANALYSIS", status: "SUCCESS", organizationId: f.orgA.id, inputTokens: 100, outputTokens: 10, costMicros: 999, currency: "EUR", createdAt: new Date(Date.now() - 40 * 86_400_000) } });

    const overview = await getAiCostOverview(f.adminCtx);
    expect(overview.month).toBe(monthKey());
    // Fake: 12 Eingabe- und 2 Ausgabe-Token je Aufruf → 12 × 3 + 2 × 15 = 66 Millionstel; Embedding: 5 Token × 0,02 = 0,1 → 0.
    expect(overview.totals).toMatchObject({ calls: 4, errors: 0, inputTokens: 12 * 3 + 5, outputTokens: 6, costMicros: 66 * 2, unpricedCalls: 1 });
    expect(overview.byPurpose.find((p) => p.purpose === "TICKET_ANALYSIS")).toMatchObject({ calls: 3, costMicros: 132, unpricedCalls: 1 });
    expect(overview.byModel.find((m) => m.model === EMBEDDING_DEPLOYMENT)).toMatchObject({ provider: "AZURE_OPENAI", calls: 1, inputTokens: 5 });
    expect(overview.topCustomers.map((c) => c.name)).toEqual(["Alpha Maschinenbau GmbH", "Beta Logistik AG"]);
    expect(overview.topCustomers[0]).toMatchObject({ calls: 3, costMicros: 66 });
    expect(overview.months).toHaveLength(12);
    expect(overview.months[0]).toMatchObject({ month: monthKey(), calls: 4, costMicros: 132 });
    expect(overview.months.slice(1).reduce((sum, m) => sum + m.calls, 0)).toBe(1);

    const res = await request(costsRoute, f.admin, { url: `http://localhost:3000/api/v1/admin/ai/costs?month=${monthKey()}` });
    expect(res.status).toBe(200);
    expect((await request(costsRoute, f.agent)).status).toBe(403);
    // Die Preise erscheinen in der Verwaltung, auch für bereits aufgerufene Modelle.
    const settings = await getAiSettings(f.adminCtx);
    expect(settings.prices.find((p) => p.model === ANTHROPIC_MODEL)).toMatchObject({ inputPer1M: 30000, outputPer1M: 150000, configured: true });
  });
});

describe("KI-Regel je Kunde", () => {
  it("nur Administratoren ändern sie; protokolliert; auf der Kundenseite sichtbar", async () => {
    const params = { id: f.orgA.id };
    expect((await request(policyRoute, f.agent, { method: "PUT", body: { aiProcessing: "DISABLED" }, params })).status).toBe(403);
    const res = await request(policyRoute, f.admin, { method: "PUT", body: { aiProcessing: "DISABLED" }, params });
    expect(res.status).toBe(200);
    const audit = await prisma.auditLog.findFirstOrThrow({ where: { action: "organization.ai_policy" } });
    expect(audit.changes).toEqual({ aiProcessing: { from: "ALLOWED", to: "DISABLED" } });
    const org = await request(organizationRoute, f.agent, { params });
    expect(org.json).toMatchObject({ aiProcessing: "DISABLED", canManageAi: false });
    const asAdmin = await request(organizationRoute, f.admin, { params });
    expect(asAdmin.json).toMatchObject({ canManageAi: true });
    // Eingeschränkte Administratoren gibt es nicht; ein unbekannter Kunde ergibt 404.
    expect((await request(policyRoute, f.admin, { method: "PUT", body: { aiProcessing: "ALLOWED" }, params: { id: "unbekannt" } })).status).toBe(404);
  });
});
