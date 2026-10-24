import type { z } from "zod";
import { Prisma } from "@/generated/prisma/client";
import type { AiProvider } from "@/generated/prisma/enums";
import type { Ctx } from "@/lib/context";
import { inTransaction, prisma } from "@/lib/db";
import { NotFoundError, ValidationError } from "@/lib/errors";
import { encryptSecret, secretBoxConfigured } from "@/lib/secret-box";
import { audit } from "@/modules/audit/audit";
import { assertCan } from "@/modules/auth/permissions";
import { monthKey, monthRange, recentMonths } from "./cost";
import { AiProviderError, callLlm, embedTexts } from "./gateway";
import { embeddingIndexStats, markAllForEmbedding } from "./indexing";
import { aiStatus } from "./policy";
import { CONNECTION_TEST_PROMPT } from "./prompt";
import type { aiPolicySchema, aiPricesSchema, aiSettingsSchema } from "./schemas";
import { AI_SECRET_PURPOSE, AI_SETTINGS_ID, EMBEDDING_DIMENSIONS, embeddingsConfigured, llmConfigured, llmModelOf, loadAiSettings, normalizeAzureEndpoint } from "./settings";

/** Verwaltung → KI: Anbieter und Zugangsdaten, Schalter, Budget, Preise, Verbindungstest, Kostenübersicht, Index. */

const stored = (encrypted: string | null, last4: string | null, updatedAt: Date | null) => ({ stored: Boolean(encrypted), last4: encrypted ? last4 : null, updatedAt: encrypted ? updatedAt : null });

export async function getAiSettings(ctx: Ctx) {
  assertCan(ctx, "ai.manage");
  const [status, index, prices, usedModels] = await Promise.all([
    aiStatus(),
    embeddingIndexStats(),
    prisma.aiModelPrice.findMany({ orderBy: [{ provider: "asc" }, { model: "asc" }] }),
    prisma.aiCall.groupBy({ by: ["provider", "model"], _count: { _all: true } }),
  ]);
  const row = status.settings;
  // Modelle, für die ein Preis sinnvoll ist: die eingestellten und alle bereits aufgerufenen.
  const models = new Map<string, { provider: AiProvider; model: string; configured: boolean }>();
  const llm = llmModelOf(row);
  if (llm) models.set(`${llm.provider}:${llm.model}`, { ...llm, configured: true });
  if (row?.embeddingDeployment) models.set(`AZURE_OPENAI:${row.embeddingDeployment}`, { provider: "AZURE_OPENAI", model: row.embeddingDeployment, configured: true });
  for (const used of usedModels) if (!models.has(`${used.provider}:${used.model}`)) models.set(`${used.provider}:${used.model}`, { provider: used.provider, model: used.model, configured: false });
  for (const price of prices) if (!models.has(`${price.provider}:${price.model}`)) models.set(`${price.provider}:${price.model}`, { provider: price.provider, model: price.model, configured: false });

  return {
    /** false: SETTINGS_ENCRYPTION_KEY fehlt – Zugangsdaten lassen sich nicht speichern. */
    encryptionConfigured: secretBoxConfigured(),
    enabled: status.enabled,
    autoAnalysis: status.autoAnalysis,
    /** Antwortentwürfe vorab zu jeder neuen Kundennachricht (Kosten je Nachricht). */
    prepareDrafts: row?.prepareDrafts ?? false,
    llmProvider: row?.llmProvider ?? null,
    llmConfigured: status.llmConfigured,
    bedrock: {
      region: row?.bedrockRegion ?? "eu-central-1",
      modelId: row?.bedrockModelId ?? null,
      accessKeyId: stored(row?.bedrockAccessKeyIdEncrypted ?? null, row?.bedrockAccessKeyIdLast4 ?? null, row?.bedrockKeysUpdatedAt ?? null),
      secretAccessKey: { stored: Boolean(row?.bedrockSecretKeyEncrypted) },
    },
    anthropic: {
      modelId: row?.anthropicModelId ?? null,
      apiKey: stored(row?.anthropicApiKeyEncrypted ?? null, row?.anthropicApiKeyLast4 ?? null, row?.anthropicApiKeyUpdatedAt ?? null),
    },
    embeddings: {
      configured: status.embeddingsConfigured,
      endpoint: row?.embeddingEndpoint ?? null,
      deployment: row?.embeddingDeployment ?? null,
      apiVersion: row?.embeddingApiVersion ?? null,
      apiKey: stored(row?.embeddingApiKeyEncrypted ?? null, row?.embeddingApiKeyLast4 ?? null, row?.embeddingApiKeyUpdatedAt ?? null),
      dimensions: EMBEDDING_DIMENSIONS,
      /** Chat-Deployment derselben Ressource – nur genutzt, wenn Azure OpenAI als Sprachmodell gewählt ist. */
      chatDeployment: row?.azureChatDeployment ?? null,
    },
    currency: status.currency,
    budget: { ...status.budget, month: monthKey() },
    index,
    prices: [...models.values()].map((m) => {
      const price = prices.find((p) => p.provider === m.provider && p.model === m.model);
      return { ...m, inputPer1M: price?.inputPer1M ?? null, outputPer1M: price?.outputPer1M ?? null };
    }),
  };
}
export type AiSettingsView = Awaited<ReturnType<typeof getAiSettings>>;

type SettingsPatch = z.output<typeof aiSettingsSchema>;
type Data = Prisma.AiSettingsUncheckedCreateInput;

export async function updateAiSettings(ctx: Ctx, patch: SettingsPatch) {
  assertCan(ctx, "ai.manage");
  const before = await loadAiSettings();
  const data: Partial<Data> = {};
  const changes: Record<string, unknown> = {};
  const now = new Date();

  const plain = <K extends "enabled" | "autoAnalysis" | "prepareDrafts" | "llmProvider" | "bedrockRegion" | "bedrockModelId" | "anthropicModelId" | "azureChatDeployment" | "embeddingDeployment" | "embeddingApiVersion" | "currency" | "monthlyBudgetCents">(key: K) => {
    const value = patch[key];
    if (value === undefined) return;
    const current = before ? (before[key] as unknown) : undefined;
    if (value === current) return;
    (data as Record<string, unknown>)[key] = value;
    changes[key] = value;
  };
  for (const key of ["enabled", "autoAnalysis", "prepareDrafts", "llmProvider", "bedrockRegion", "bedrockModelId", "anthropicModelId", "azureChatDeployment", "embeddingDeployment", "embeddingApiVersion", "currency", "monthlyBudgetCents"] as const) plain(key);

  if (patch.embeddingEndpoint !== undefined) {
    // Ein unverändert übernommener, schon gespeicherter Wert bleibt gültig (auch wenn er älteren Regeln folgt).
    const raw = patch.embeddingEndpoint?.trim() ?? null;
    const endpoint = raw === null ? null : raw === before?.embeddingEndpoint ? raw : normalizeAzureEndpoint(raw);
    if (raw !== null && endpoint === null) {
      throw new ValidationError("Der Endpunkt muss die Adresse einer Azure-OpenAI-Ressource sein – https://<ressource>.openai.azure.com oder https://<ressource>.cognitiveservices.azure.com, ohne Zugangsdaten, Pfad und Parameter.");
    }
    if (endpoint !== (before?.embeddingEndpoint ?? null)) {
      data.embeddingEndpoint = endpoint;
      changes.embeddingEndpoint = endpoint;
    }
  }

  // Geheimnisse: nur verschlüsselt speichern, im Audit-Log nur „hinterlegt/ersetzt/entfernt“.
  const secret = (value: string | null | undefined, encryptedKey: "bedrockAccessKeyIdEncrypted" | "bedrockSecretKeyEncrypted" | "anthropicApiKeyEncrypted" | "embeddingApiKeyEncrypted", purpose: string, extra: (v: string | null) => Partial<Data>, label: string) => {
    if (value === undefined) return;
    const had = Boolean(before?.[encryptedKey]);
    if (value === null) {
      if (!had) return;
      Object.assign(data, { [encryptedKey]: null }, extra(null));
      changes[label] = "removed";
      return;
    }
    Object.assign(data, { [encryptedKey]: encryptSecret(value, purpose) }, extra(value));
    changes[label] = had ? "replaced" : "set";
  };
  secret(patch.bedrockAccessKeyId, "bedrockAccessKeyIdEncrypted", AI_SECRET_PURPOSE.bedrockAccessKeyId, (v) => ({ bedrockAccessKeyIdLast4: v?.slice(-4) ?? null, bedrockKeysUpdatedAt: v ? now : null }), "bedrockAccessKeyId");
  secret(patch.bedrockSecretAccessKey, "bedrockSecretKeyEncrypted", AI_SECRET_PURPOSE.bedrockSecretKey, (v) => ({ bedrockKeysUpdatedAt: v ? now : null }), "bedrockSecretAccessKey");
  secret(patch.anthropicApiKey, "anthropicApiKeyEncrypted", AI_SECRET_PURPOSE.anthropicApiKey, (v) => ({ anthropicApiKeyLast4: v?.slice(-4) ?? null, anthropicApiKeyUpdatedAt: v ? now : null }), "anthropicApiKey");
  secret(patch.embeddingApiKey, "embeddingApiKeyEncrypted", AI_SECRET_PURPOSE.embeddingApiKey, (v) => ({ embeddingApiKeyLast4: v?.slice(-4) ?? null, embeddingApiKeyUpdatedAt: v ? now : null }), "embeddingApiKey");

  const after = { ...(before ?? {}), ...data } as Parameters<typeof llmConfigured>[0];
  // Preise und Kostenübersicht unterscheiden Modelle nach Anbieter und Name – beide Deployments brauchen eigene Namen.
  if (after?.azureChatDeployment && after.azureChatDeployment === after.embeddingDeployment) {
    throw new ValidationError("Chat-Deployment und Embedding-Deployment müssen verschiedene Bereitstellungen sein.");
  }
  if (after?.enabled && !llmConfigured(after) && !embeddingsConfigured(after)) {
    throw new ValidationError("Zum Einschalten muss zuerst ein Sprachmodell oder Azure OpenAI vollständig eingerichtet sein.");
  }

  if (Object.keys(data).length > 0) {
    await inTransaction(prisma, async (tx) => {
      await tx.aiSettings.upsert({ where: { id: AI_SETTINGS_ID }, create: { id: AI_SETTINGS_ID, ...data }, update: data });
      // Anderes Embedding-Deployment: Vektoren verschiedener Modelle sind nicht vergleichbar – Index neu aufbauen.
      if (data.embeddingDeployment !== undefined && before?.embeddingDeployment && data.embeddingDeployment !== before.embeddingDeployment) {
        await tx.$executeRaw`UPDATE "SearchDocument" SET "embedding" = NULL, "embeddingHash" = NULL, "embeddingModel" = NULL, "embeddedAt" = NULL, "embeddingDirty" = true, "updatedAt" = now() WHERE "sourceType" <> 'COMMENT'`;
        changes.indexReset = true;
      }
      await audit(tx, ctx, { action: "ai.settings_update", entityType: "ai", entityId: AI_SETTINGS_ID, metadata: changes });
    });
  }
  return getAiSettings(ctx);
}

export type AiTestStep = { step: string; ok: boolean | null; message: string };

/**
 * Verbindungstest: ein kleinstmöglicher echter Aufruf mit fester Testzeichenkette (keine Kundendaten), protokolliert
 * als `CONNECTION_TEST`. Geht auch bei ausgeschaltetem Hauptschalter, damit sich die Einrichtung vorher prüfen lässt.
 */
export async function testAiConnection(ctx: Ctx, target: "llm" | "embeddings"): Promise<{ ok: boolean; steps: AiTestStep[] }> {
  assertCan(ctx, "ai.manage");
  const steps: AiTestStep[] = [];
  const row = await loadAiSettings();
  const meta = { purpose: "CONNECTION_TEST" as const, organizationId: null, userId: ctx.user?.id ?? null };
  if (target === "llm") {
    const model = llmModelOf(row);
    if (!llmConfigured(row) || !model) {
      steps.push({
        step: "Einrichtung",
        ok: false,
        message: row?.llmProvider === "AZURE_OPENAI" ? "Endpunkt, API-Schlüssel und Chat-Deployment sind im Abschnitt „Azure OpenAI“ nicht vollständig hinterlegt." : "Anbieter, Modellkennung und Zugangsdaten sind nicht vollständig hinterlegt.",
      });
    } else {
      const setup = {
        BEDROCK: `Amazon Bedrock, Region ${row!.bedrockRegion}, Modell „${model.model}“.`,
        ANTHROPIC: `Anthropic API, Modell „${model.model}“.`,
        AZURE_OPENAI: `Azure OpenAI, Endpunkt ${row!.embeddingEndpoint}, Chat-Deployment „${model.model}“.`,
      }[model.provider];
      steps.push({ step: "Einrichtung", ok: true, message: setup });
      try {
        const result = await callLlm(meta, { system: "Verbindungstest.", user: CONNECTION_TEST_PROMPT, maxTokens: 16 }, { skipAvailability: true });
        const text = result.response.text.trim();
        steps.push({ step: "Aufruf", ok: true, message: `Das Modell hat geantwortet${text ? `: „${text.slice(0, 40)}“` : ""} (${result.response.inputTokens} + ${result.response.outputTokens} Token).` });
      } catch (err) {
        steps.push({ step: "Aufruf", ok: false, message: err instanceof Error ? err.message : String(err) });
      }
    }
  } else {
    if (!embeddingsConfigured(row)) {
      steps.push({ step: "Einrichtung", ok: false, message: "Endpunkt, Deployment, API-Version und API-Schlüssel sind nicht vollständig hinterlegt." });
    } else {
      steps.push({ step: "Einrichtung", ok: true, message: `Azure OpenAI, Deployment „${row!.embeddingDeployment}“, API-Version ${row!.embeddingApiVersion}.` });
      try {
        const result = await embedTexts(meta, ["Verbindungstest"], { skipAvailability: true });
        steps.push({ step: "Aufruf", ok: true, message: `Embedding mit ${result.vectors[0]!.length} Dimensionen erhalten.` });
      } catch (err) {
        steps.push({ step: "Aufruf", ok: false, message: err instanceof AiProviderError || err instanceof Error ? err.message : String(err) });
      }
    }
  }
  const ok = steps.every((s) => s.ok !== false);
  await audit(prisma, ctx, { action: "ai.test", entityType: "ai", entityId: AI_SETTINGS_ID, metadata: { target, ok, failedStep: steps.find((s) => s.ok === false)?.step ?? null } });
  return { ok, steps };
}

/** Preise ersetzen (die übergebene Liste ist vollständig; nicht aufgeführte Modelle verlieren ihren Preis). */
export async function updateAiPrices(ctx: Ctx, input: z.output<typeof aiPricesSchema>) {
  assertCan(ctx, "ai.manage");
  const keys = new Set<string>();
  for (const p of input.prices) {
    const key = `${p.provider}:${p.model}`;
    if (keys.has(key)) throw new ValidationError(`Für ${p.model} ist der Preis doppelt angegeben.`);
    keys.add(key);
  }
  await inTransaction(prisma, async (tx) => {
    await tx.aiModelPrice.deleteMany({ where: { NOT: input.prices.map((p) => ({ provider: p.provider, model: p.model })) } });
    for (const p of input.prices) {
      await tx.aiModelPrice.upsert({ where: { provider_model: { provider: p.provider, model: p.model } }, create: p, update: { inputPer1M: p.inputPer1M, outputPer1M: p.outputPer1M } });
    }
    await audit(tx, ctx, { action: "ai.prices_update", entityType: "ai", entityId: AI_SETTINGS_ID, metadata: { models: input.prices.length } });
  });
  return getAiSettings(ctx);
}

/** Kostenübersicht eines Kalendermonats: Aufrufe, Token, Kosten je Zweck und Modell, teuerste Kunden, Verlauf. */
export async function getAiCostOverview(ctx: Ctx, month = monthKey()) {
  assertCan(ctx, "ai.manage");
  const range = monthRange(month);
  if (!range) throw new ValidationError("Ungültiger Monat.");
  const settings = await loadAiSettings();
  const currency = settings?.currency ?? "EUR";
  const where = Prisma.sql`"createdAt" >= ${range.from} AND "createdAt" < ${range.to}`;
  const whereC = Prisma.sql`c."createdAt" >= ${range.from} AND c."createdAt" < ${range.to}`;
  type Row = { calls: bigint; errors: bigint; inputTokens: bigint | null; outputTokens: bigint | null; costMicros: bigint | null; unpriced: bigint };
  const aggregate = (p: Prisma.Sql) => Prisma.sql`count(*) AS calls, count(*) FILTER (WHERE ${p}"status" = 'ERROR') AS errors, sum(${p}"inputTokens") AS "inputTokens", sum(${p}"outputTokens") AS "outputTokens",
    sum(${p}"costMicros") FILTER (WHERE ${p}"currency" = ${currency}) AS "costMicros", count(*) FILTER (WHERE ${p}"costMicros" IS NULL) AS unpriced`;
  const agg = aggregate(Prisma.empty);
  const num = (r: Row) => ({ calls: Number(r.calls), errors: Number(r.errors), inputTokens: Number(r.inputTokens ?? 0), outputTokens: Number(r.outputTokens ?? 0), costMicros: Number(r.costMicros ?? 0), unpricedCalls: Number(r.unpriced) });

  const months = recentMonths(12);
  const oldest = monthRange(months.at(-1)!)!;
  const [totals, byPurpose, byModel, byCustomer, history] = await Promise.all([
    prisma.$queryRaw<Row[]>(Prisma.sql`SELECT ${agg} FROM "AiCall" WHERE ${where}`),
    prisma.$queryRaw<(Row & { purpose: string })[]>(Prisma.sql`SELECT "purpose"::text AS purpose, ${agg} FROM "AiCall" WHERE ${where} GROUP BY 1 ORDER BY 1`),
    prisma.$queryRaw<(Row & { provider: string; model: string })[]>(Prisma.sql`SELECT "provider"::text AS provider, "model", ${agg} FROM "AiCall" WHERE ${where} GROUP BY 1, 2 ORDER BY 1, 2`),
    prisma.$queryRaw<(Row & { organizationId: string; name: string | null })[]>(Prisma.sql`
      SELECT c."organizationId", o."name", ${aggregate(Prisma.raw("c."))} FROM "AiCall" c LEFT JOIN "Organization" o ON o."id" = c."organizationId"
       WHERE c."organizationId" IS NOT NULL AND ${whereC}
       GROUP BY 1, 2 ORDER BY sum(c."costMicros") DESC NULLS LAST, count(*) DESC LIMIT 10`),
    prisma.$queryRaw<{ month: string; calls: bigint; costMicros: bigint | null }[]>(Prisma.sql`
      SELECT to_char(("createdAt" AT TIME ZONE 'UTC') AT TIME ZONE 'Europe/Berlin', 'YYYY-MM') AS month, count(*) AS calls, sum("costMicros") FILTER (WHERE "currency" = ${currency}) AS "costMicros"
        FROM "AiCall" WHERE "createdAt" >= ${oldest.from} GROUP BY 1`),
  ]);
  return {
    month,
    currency,
    totals: num(totals[0]!),
    byPurpose: byPurpose.map((r) => ({ purpose: r.purpose, ...num(r) })),
    byModel: byModel.map((r) => ({ provider: r.provider, model: r.model, ...num(r) })),
    topCustomers: byCustomer.map((r) => ({ organizationId: r.organizationId, name: r.name ?? "(gelöschter Kunde)", ...num(r) })),
    months: months.map((m) => {
      const h = history.find((x) => x.month === m);
      return { month: m, calls: Number(h?.calls ?? 0), costMicros: Number(h?.costMicros ?? 0) };
    }),
    budget: settings?.monthlyBudgetCents ?? null,
  };
}
export type AiCostOverview = Awaited<ReturnType<typeof getAiCostOverview>>;

/** „Index neu aufbauen“: alle Tickets und Wissensartikel zur Neuberechnung vormerken; der Worker arbeitet sie ab. */
export async function reindexEmbeddings(ctx: Ctx) {
  assertCan(ctx, "ai.manage");
  const marked = await markAllForEmbedding();
  await audit(prisma, ctx, { action: "ai.reindex", entityType: "ai", entityId: AI_SETTINGS_ID, metadata: { documents: marked } });
  return { marked, index: await embeddingIndexStats() };
}

/**
 * KI-Regel eines Kunden. DISABLED entfernt sofort alle Embeddings des Kunden (Datenbank-Trigger) und verhindert jeden
 * weiteren KI-Aufruf mit seinen Inhalten; ALLOWED merkt seine Tickets zur Einbettung vor.
 */
export async function setOrganizationAiPolicy(ctx: Ctx, organizationId: string, input: z.output<typeof aiPolicySchema>) {
  assertCan(ctx, "ai.manage");
  return inTransaction(prisma, async (tx) => {
    const before = await tx.organization.findUnique({ where: { id: organizationId }, select: { id: true, aiProcessing: true } });
    if (!before) throw new NotFoundError("Kunde");
    if (before.aiProcessing !== input.aiProcessing) {
      await tx.organization.update({ where: { id: organizationId }, data: { aiProcessing: input.aiProcessing, aiProcessingChangedAt: new Date() } });
      await audit(tx, ctx, { action: "organization.ai_policy", entityType: "organization", entityId: organizationId, organizationId, changes: { aiProcessing: { from: before.aiProcessing, to: input.aiProcessing } } });
    }
    return { id: organizationId, aiProcessing: input.aiProcessing };
  });
}
