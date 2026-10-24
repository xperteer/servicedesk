import { z } from "zod";
import { AI_CURRENCIES } from "./cost";

/**
 * Eingabeschemata der KI-Anbindung – gemeinsam für API, Services und Oberfläche. Geheimnisse (Schlüssel) werden nur
 * entgegengenommen, nie zurückgegeben: fehlt ein Feld, bleibt der gespeicherte Wert; `null` entfernt ihn.
 */

const secret = (label: string, min = 8, max = 500) =>
  z
    .string()
    .trim()
    .min(min, `${label} ist zu kurz.`)
    .max(max, `${label} ist zu lang.`)
    .regex(/^[\x21-\x7e]+$/, `${label} enthält Leer- oder Sonderzeichen. Bitte genau so einfügen, wie der Anbieter ihn anzeigt.`);

const modelId = z
  .string()
  .trim()
  .min(3, "Die Modellkennung ist zu kurz.")
  .max(200)
  .regex(/^[A-Za-z0-9._:/@-]+$/, "Die Modellkennung darf nur Buchstaben, Ziffern und . _ : / @ - enthalten.");

const deployment = z
  .string()
  .trim()
  .min(1)
  .max(64)
  .regex(/^[A-Za-z0-9._-]+$/, "Der Deployment-Name darf nur Buchstaben, Ziffern und . _ - enthalten.");

export const aiSettingsSchema = z.object({
  enabled: z.boolean().optional(),
  autoAnalysis: z.boolean().optional(),
  prepareDrafts: z.boolean().optional(),
  llmProvider: z.enum(["BEDROCK", "ANTHROPIC", "AZURE_OPENAI"]).nullable().optional(),
  bedrockRegion: z
    .string()
    .trim()
    .regex(/^[a-z]{2}(-[a-z]+)+-\d$/, "Die Region hat nicht das Format einer AWS-Region (z. B. eu-central-1).")
    .optional(),
  bedrockModelId: modelId.nullable().optional(),
  bedrockAccessKeyId: z
    .string()
    .trim()
    .regex(/^[A-Z0-9]{16,128}$/, "Die Zugriffsschlüssel-ID besteht aus Großbuchstaben und Ziffern (z. B. AKIA…).")
    .nullable()
    .optional(),
  bedrockSecretAccessKey: secret("Der geheime Zugriffsschlüssel", 16).nullable().optional(),
  anthropicModelId: modelId.nullable().optional(),
  anthropicApiKey: secret("Der API-Schlüssel", 10).nullable().optional(),
  embeddingEndpoint: z.url("Der Endpunkt muss eine vollständige Adresse sein (https://<ressource>.openai.azure.com).").max(300).nullable().optional(),
  embeddingDeployment: deployment.nullable().optional(),
  /** Azure OpenAI als Sprachmodell: Name des Chat-Deployments derselben Ressource. */
  azureChatDeployment: deployment.nullable().optional(),
  embeddingApiVersion: z
    .string()
    .trim()
    .regex(/^\d{4}-\d{2}-\d{2}(-preview)?$/, "Die API-Version hat das Format JJJJ-MM-TT (z. B. 2024-10-21).")
    .nullable()
    .optional(),
  embeddingApiKey: secret("Der API-Schlüssel für Azure OpenAI", 10).nullable().optional(),
  currency: z.enum(AI_CURRENCIES).optional(),
  /** Monatsbudget in Cent; `null` = ohne Grenze. */
  monthlyBudgetCents: z.number().int().min(1).max(100_000_000).nullable().optional(),
});
export type AiSettingsInput = z.input<typeof aiSettingsSchema>;

export const aiTestSchema = z.object({ target: z.enum(["llm", "embeddings"]) });

export const aiPriceSchema = z.object({
  provider: z.enum(["BEDROCK", "ANTHROPIC", "AZURE_OPENAI"]),
  model: modelId,
  /** Zehntausendstel der Währung je 1 Mio. Token (3,00 → 30000). */
  inputPer1M: z.number().int().min(0).max(100_000_000),
  outputPer1M: z.number().int().min(0).max(100_000_000),
});
export const aiPricesSchema = z.object({ prices: z.array(aiPriceSchema).max(50) });
export type AiPricesInput = z.input<typeof aiPricesSchema>;

export const aiCostQuerySchema = z.object({ month: z.string().regex(/^\d{4}-\d{2}$/).optional() });

export const aiPolicySchema = z.object({ aiProcessing: z.enum(["ALLOWED", "DISABLED"]) });
export type AiPolicyInput = z.input<typeof aiPolicySchema>;

export const applySuggestionSchema = z.object({ field: z.enum(["category", "priority", "questions"]) });
export const feedbackSchema = z.object({ rating: z.enum(["UP", "DOWN"]), comment: z.string().trim().max(1000).nullish() });
export type FeedbackInput = z.input<typeof feedbackSchema>;
