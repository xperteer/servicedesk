import { prisma } from "@/lib/db";
import { resetEnvCache } from "@/lib/env";
import { updateAiPrices, updateAiSettings } from "@/modules/ai/admin";
import { aiPricesSchema, aiSettingsSchema } from "@/modules/ai/schemas";
import type { Ctx } from "@/lib/context";
import { FakeAi } from "../support/fake-ai";

/** Gemeinsame Einrichtung der KI-Tests: Nachbau der Anbieter, Basisadressen, Einstellungen. */

export const BEDROCK_MODEL = "eu.anthropic.claude-test-v1:0";
export const ANTHROPIC_MODEL = "claude-sonnet-5-5";
export const EMBEDDING_DEPLOYMENT = "text-embedding-3-small";
/** Chat-Deployment im Nachbau von Azure OpenAI (`FakeAi.azureChatDeployments`). */
export const AZURE_CHAT_DEPLOYMENT = "gpt-chat-eu";

export async function startFakeAi(): Promise<FakeAi> {
  const fake = new FakeAi();
  await fake.start();
  process.env.AI_ANTHROPIC_BASE_URL = fake.origin;
  process.env.AI_BEDROCK_BASE_URL = fake.origin;
  resetEnvCache();
  return fake;
}

export async function stopFakeAi(fake: FakeAi): Promise<void> {
  delete process.env.AI_ANTHROPIC_BASE_URL;
  delete process.env.AI_BEDROCK_BASE_URL;
  resetEnvCache();
  await fake.stop();
}

export type TestLlmProvider = "ANTHROPIC" | "BEDROCK" | "AZURE_OPENAI";

/**
 * Richtet Sprachmodell (Anthropic, Bedrock oder Azure OpenAI) und Embeddings gegen den Nachbau ein und schaltet die
 * KI ein. Azure OpenAI als Sprachmodell nutzt Endpunkt und Schlüssel der Embeddings (dieselbe Ressource).
 */
export async function configureAi(ctx: Ctx, fake: FakeAi, options: { provider?: TestLlmProvider; embeddings?: boolean; enabled?: boolean; autoAnalysis?: boolean; budgetCents?: number | null } = {}) {
  const provider = options.provider ?? "ANTHROPIC";
  const llm = {
    ANTHROPIC: { anthropicModelId: ANTHROPIC_MODEL, anthropicApiKey: fake.anthropicApiKey },
    BEDROCK: { bedrockRegion: "eu-central-1", bedrockModelId: BEDROCK_MODEL, bedrockAccessKeyId: fake.awsAccessKeyId, bedrockSecretAccessKey: fake.awsSecretAccessKey },
    AZURE_OPENAI: { azureChatDeployment: AZURE_CHAT_DEPLOYMENT, embeddingEndpoint: fake.origin, embeddingApiKey: fake.azureApiKey },
  }[provider];
  await updateAiSettings(
    ctx,
    aiSettingsSchema.parse({
      llmProvider: provider,
      ...llm,
      ...(options.embeddings !== false ? { embeddingEndpoint: fake.origin, embeddingDeployment: EMBEDDING_DEPLOYMENT, embeddingApiVersion: "2024-10-21", embeddingApiKey: fake.azureApiKey } : {}),
      enabled: options.enabled ?? true,
      autoAnalysis: options.autoAnalysis ?? true,
      monthlyBudgetCents: options.budgetCents ?? null,
    }),
  );
}

/** Preise: Sprachmodell 3,00 / 15,00 je 1 Mio. Token, Embeddings 0,02. */
export async function setPrices(ctx: Ctx, provider: TestLlmProvider = "ANTHROPIC") {
  await updateAiPrices(
    ctx,
    aiPricesSchema.parse({
      prices: [
        { provider, model: { ANTHROPIC: ANTHROPIC_MODEL, BEDROCK: BEDROCK_MODEL, AZURE_OPENAI: AZURE_CHAT_DEPLOYMENT }[provider], inputPer1M: 30000, outputPer1M: 150000 },
        { provider: "AZURE_OPENAI", model: EMBEDDING_DEPLOYMENT, inputPer1M: 200, outputPer1M: 0 },
      ],
    }),
  );
}

/** Text aller Anfragen an den Nachbau (Prompts und Embedding-Eingaben) – um zu prüfen, was hinausging. */
export function sentText(fake: FakeAi): string {
  return fake.requests.map((r) => JSON.stringify(r.body)).join("\n");
}

export async function embeddingOf(sourceType: "TICKET" | "KNOWLEDGE_ARTICLE", sourceId: string): Promise<boolean> {
  const rows = await prisma.$queryRaw<{ has: boolean }[]>`SELECT "embedding" IS NOT NULL AS has FROM "SearchDocument" WHERE "sourceType"::text = ${sourceType} AND "sourceId" = ${sourceId}`;
  return rows[0]?.has ?? false;
}
