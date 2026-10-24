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
  /** Schlüssel der Azure-OpenAI-Ressource – für Embeddings und das Chat-Deployment (Sprachmodell). */
  embeddingApiKey: "ai.azureOpenAI.apiKey",
} as const;

/** Dimension der Embeddings – durch die Migration festgelegt (`vector(1536)`, text-embedding-3-small). */
export const EMBEDDING_DIMENSIONS = 1536;

export type LlmConfig =
  | { provider: "BEDROCK"; model: string; region: string; accessKeyId: string; secretAccessKey: string; baseURL: string | undefined }
  | { provider: "ANTHROPIC"; model: string; apiKey: string; baseURL: string }
  /** `model` ist der Name des Chat-Deployments; `endpoint` wie bei den Embeddings (https://<ressource>.openai.azure.com). */
  | { provider: "AZURE_OPENAI"; model: string; endpoint: string; apiKey: string };

export type LlmProvider = LlmConfig["provider"];

export type EmbeddingConfig = { provider: "AZURE_OPENAI"; endpoint: string; deployment: string; apiVersion: string; apiKey: string };

export async function loadAiSettings(db: Db = prisma): Promise<AiSettings | null> {
  return db.aiSettings.findUnique({ where: { id: AI_SETTINGS_ID } });
}

/** Ist das Sprachmodell vollständig eingerichtet (ohne zu entschlüsseln)? */
export function llmConfigured(row: AiSettings | null): boolean {
  if (!row?.llmProvider) return false;
  if (row.llmProvider === "BEDROCK") return Boolean(row.bedrockModelId && row.bedrockRegion && row.bedrockAccessKeyIdEncrypted && row.bedrockSecretKeyEncrypted);
  if (row.llmProvider === "ANTHROPIC") return Boolean(row.anthropicModelId && row.anthropicApiKeyEncrypted);
  if (row.llmProvider === "AZURE_OPENAI") return Boolean(row.azureChatDeployment && row.embeddingEndpoint && row.embeddingApiKeyEncrypted);
  return false;
}

export function embeddingsConfigured(row: AiSettings | null): boolean {
  return Boolean(row?.embeddingEndpoint && row.embeddingDeployment && row.embeddingApiVersion && row.embeddingApiKeyEncrypted);
}

/** Modellkennung des eingestellten Sprachmodells (für Anzeige und Preise). */
export function llmModelOf(row: AiSettings | null): { provider: LlmProvider; model: string } | null {
  if (!row?.llmProvider) return null;
  if (row.llmProvider === "BEDROCK" && row.bedrockModelId) return { provider: "BEDROCK", model: row.bedrockModelId };
  if (row.llmProvider === "ANTHROPIC" && row.anthropicModelId) return { provider: "ANTHROPIC", model: row.anthropicModelId };
  if (row.llmProvider === "AZURE_OPENAI" && row.azureChatDeployment) return { provider: "AZURE_OPENAI", model: row.azureChatDeployment };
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
  if (row.llmProvider === "AZURE_OPENAI") {
    return {
      provider: "AZURE_OPENAI",
      model: row.azureChatDeployment!,
      endpoint: row.embeddingEndpoint!,
      apiKey: decryptSecret(row.embeddingApiKeyEncrypted!, AI_SECRET_PURPOSE.embeddingApiKey, "Der gespeicherte API-Schlüssel für Azure OpenAI"),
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

/** Hostnamen von Azure-OpenAI-Ressourcen (klassisch bzw. als Azure-AI-Services-/Foundry-Ressource). */
const AZURE_OPENAI_HOSTS = [".openai.azure.com", ".cognitiveservices.azure.com"];

/**
 * Endpunkt einer Azure-OpenAI-Ressource, vereinheitlicht auf `https://<ressource>.openai.azure.com` (ohne Pfad).
 * Aus dem Portal kopierte Varianten mit „/“, „/openai“ oder „/openai/v1“ am Ende werden gekürzt. `null`, wenn die
 * Adresse nicht zulässig ist: nur https und nur Hostnamen von Azure OpenAI – außerhalb der Produktion zusätzlich
 * localhost (Nachbildungen in den Tests).
 */
export function normalizeAzureEndpoint(value: string): string | null {
  const trimmed = value.trim().replace(/\/+$/, "").replace(/\/openai(\/v1)?$/i, "");
  if (!isAllowedEndpoint(trimmed)) return null;
  const url = new URL(trimmed);
  if (url.pathname !== "/" && url.pathname !== "") return null;
  const local = env().APP_ENV !== "production" && ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname);
  if (!local && !(url.protocol === "https:" && AZURE_OPENAI_HOSTS.some((suffix) => url.hostname.endsWith(suffix) && url.hostname.length > suffix.length))) return null;
  return `${url.protocol}//${url.host}`;
}
