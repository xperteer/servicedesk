import type { AiSettings } from "@/generated/prisma/client";
import { prisma, type Db } from "@/lib/db";
import { env } from "@/lib/env";
import { decryptSecret } from "@/lib/secret-box";

/**
 * Einstellungen der KI-Anbindung (Tabelle `AiSettings`, genau eine Zeile). Zugangsdaten werden erst unmittelbar vor
 * einem Aufruf entschlüsselt und nur im Arbeitsspeicher gehalten.
 */

export const AI_SETTINGS_ID = "default";

/** Zweck der verschlüsselten Werte (zusätzliche authentifizierte Angabe bei AES-GCM – nicht vertauschbar). */
export const AI_SECRET_PURPOSE = {
  bedrockAccessKeyId: "ai.bedrock.accessKeyId",
  bedrockSecretKey: "ai.bedrock.secretAccessKey",
  anthropicApiKey: "ai.anthropic.apiKey",
  embeddingApiKey: "ai.azureOpenAI.apiKey",
} as const;

/** Dimension der Embeddings – durch die Migration festgelegt (`vector(1536)`, text-embedding-3-small). */
export const EMBEDDING_DIMENSIONS = 1536;

export type LlmConfig =
  | { provider: "BEDROCK"; model: string; region: string; accessKeyId: string; secretAccessKey: string; baseURL: string | undefined }
  | { provider: "ANTHROPIC"; model: string; apiKey: string; baseURL: string };

export type EmbeddingConfig = { provider: "AZURE_OPENAI"; endpoint: string; deployment: string; apiVersion: string; apiKey: string };

export async function loadAiSettings(db: Db = prisma): Promise<AiSettings | null> {
  return db.aiSettings.findUnique({ where: { id: AI_SETTINGS_ID } });
}

/** Ist das Sprachmodell vollständig eingerichtet (ohne zu entschlüsseln)? */
export function llmConfigured(row: AiSettings | null): boolean {
  if (!row?.llmProvider) return false;
  if (row.llmProvider === "BEDROCK") return Boolean(row.bedrockModelId && row.bedrockRegion && row.bedrockAccessKeyIdEncrypted && row.bedrockSecretKeyEncrypted);
  if (row.llmProvider === "ANTHROPIC") return Boolean(row.anthropicModelId && row.anthropicApiKeyEncrypted);
  return false;
}

export function embeddingsConfigured(row: AiSettings | null): boolean {
  return Boolean(row?.embeddingEndpoint && row.embeddingDeployment && row.embeddingApiVersion && row.embeddingApiKeyEncrypted);
}

/** Modellkennung des eingestellten Sprachmodells (für Anzeige und Preise). */
export function llmModelOf(row: AiSettings | null): { provider: "BEDROCK" | "ANTHROPIC"; model: string } | null {
  if (!row?.llmProvider) return null;
  if (row.llmProvider === "BEDROCK" && row.bedrockModelId) return { provider: "BEDROCK", model: row.bedrockModelId };
  if (row.llmProvider === "ANTHROPIC" && row.anthropicModelId) return { provider: "ANTHROPIC", model: row.anthropicModelId };
  return null;
}

/** Entschlüsselte Zugangsdaten des Sprachmodells; `null`, wenn nicht vollständig eingerichtet. Wirft bei unlesbarem Schlüssel. */
export function llmConfigOf(row: AiSettings | null): LlmConfig | null {
  if (!row || !llmConfigured(row)) return null;
  if (row.llmProvider === "BEDROCK") {
    return {
      provider: "BEDROCK",
      model: row.bedrockModelId!,
      region: row.bedrockRegion,
      accessKeyId: decryptSecret(row.bedrockAccessKeyIdEncrypted!, AI_SECRET_PURPOSE.bedrockAccessKeyId, "Die gespeicherte Zugriffsschlüssel-ID für AWS"),
      secretAccessKey: decryptSecret(row.bedrockSecretKeyEncrypted!, AI_SECRET_PURPOSE.bedrockSecretKey, "Der gespeicherte geheime Zugriffsschlüssel für AWS"),
      baseURL: env().AI_BEDROCK_BASE_URL,
    };
  }
  return {
    provider: "ANTHROPIC",
    model: row.anthropicModelId!,
    apiKey: decryptSecret(row.anthropicApiKeyEncrypted!, AI_SECRET_PURPOSE.anthropicApiKey, "Der gespeicherte API-Schlüssel für Anthropic"),
    baseURL: env().AI_ANTHROPIC_BASE_URL,
  };
}

export function embeddingConfigOf(row: AiSettings | null): EmbeddingConfig | null {
  if (!row || !embeddingsConfigured(row)) return null;
  return {
    provider: "AZURE_OPENAI",
    endpoint: row.embeddingEndpoint!,
    deployment: row.embeddingDeployment!,
    apiVersion: row.embeddingApiVersion!,
    apiKey: decryptSecret(row.embeddingApiKeyEncrypted!, AI_SECRET_PURPOSE.embeddingApiKey, "Der gespeicherte API-Schlüssel für Azure OpenAI"),
  };
}

/**
 * Adressen, an die Zugangsdaten und Inhalte gehen, müssen verschlüsselt sein. Ausnahme außerhalb der Produktion:
 * localhost bzw. 127.0.0.1 (Nachbildungen in den Tests).
 */
export function isAllowedEndpoint(value: string): boolean {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return false;
  }
  if (url.username || url.password || url.search || url.hash) return false;
  if (url.protocol === "https:") return true;
  return url.protocol === "http:" && env().APP_ENV !== "production" && ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname);
}
