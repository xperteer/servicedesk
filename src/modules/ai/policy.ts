import type { AiSettings } from "@/generated/prisma/client";
import type { AiProcessingPolicy } from "@/generated/prisma/enums";
import { prisma, type Db } from "@/lib/db";
import { AppError } from "@/lib/errors";
import { secretBoxConfigured } from "@/lib/secret-box";
import { budgetState, monthRange, monthKey, type BudgetState } from "./cost";
import { embeddingsConfigured, llmConfigured, loadAiSettings } from "./settings";

/**
 * Wann darf überhaupt ein KI-Anbieter aufgerufen werden? Geprüft vor JEDEM Aufruf (Sprachmodell und Embeddings) – im
 * Gateway, nicht nur in der Oberfläche:
 *
 *   1. Hauptschalter an (Verwaltung → KI),
 *   2. KI-Regel des Kunden erlaubt die Verarbeitung (Organization.aiProcessing ≠ DISABLED) – gilt für jeden Inhalt,
 *      der einem Kunden zugeordnet ist,
 *   3. der Anbieter ist eingerichtet,
 *   4. das Monatsbudget ist nicht erreicht.
 *
 * Ausnahme: der Verbindungstest der Verwaltung (feste Testzeichenkette, keine Kundendaten) – er geht auch bei
 * ausgeschaltetem Hauptschalter und erreichtem Budget, damit sich die Einrichtung vorher prüfen lässt.
 */

export type AiKind = "llm" | "embeddings";
export type AiBlockCode = "encryption" | "disabled" | "customer_policy" | "llm_not_configured" | "embeddings_not_configured" | "budget";
export type AiAvailability = { ok: true } | { ok: false; code: AiBlockCode; message: string };

export const AI_BLOCK_MESSAGES: Record<AiBlockCode, string> = {
  encryption: "Auf dem Server fehlt SETTINGS_ENCRYPTION_KEY – ohne ihn lassen sich die Zugangsdaten der KI-Anbieter weder speichern noch lesen.",
  disabled: "Die KI-Funktionen sind ausgeschaltet (Verwaltung → KI).",
  customer_policy: "Für diesen Kunden ist die KI-Verarbeitung ausgeschaltet (Datenschutz): Seine Inhalte werden nicht an KI-Anbieter übermittelt.",
  llm_not_configured: "Es ist kein Sprachmodell eingerichtet (Verwaltung → KI).",
  embeddings_not_configured: "Die semantische Suche ist nicht eingerichtet (Azure OpenAI unter Verwaltung → KI).",
  budget: "Das KI-Monatsbudget ist erreicht. KI-Aufrufe ruhen bis zum Monatsende oder bis ein Administrator das Budget erhöht.",
};

export type AiStatus = {
  settings: AiSettings | null;
  encryptionConfigured: boolean;
  enabled: boolean;
  autoAnalysis: boolean;
  llmConfigured: boolean;
  embeddingsConfigured: boolean;
  currency: string;
  budget: BudgetState;
};

/** Bekannte Kosten des laufenden Kalendermonats (deutsche Zeit) in Millionstel der Währung. */
export async function monthSpendMicros(currency: string, at: Date = new Date(), db: Db = prisma): Promise<number> {
  const range = monthRange(monthKey(at))!;
  const sum = await db.aiCall.aggregate({ where: { createdAt: { gte: range.from, lt: range.to }, currency }, _sum: { costMicros: true } });
  return sum._sum.costMicros ?? 0;
}

export async function aiStatus(db: Db = prisma, at: Date = new Date()): Promise<AiStatus> {
  const settings = await loadAiSettings(db);
  const currency = settings?.currency ?? "EUR";
  const spent = settings ? await monthSpendMicros(currency, at, db) : 0;
  return {
    settings,
    encryptionConfigured: secretBoxConfigured(),
    enabled: settings?.enabled ?? false,
    autoAnalysis: settings?.autoAnalysis ?? true,
    llmConfigured: llmConfigured(settings),
    embeddingsConfigured: embeddingsConfigured(settings),
    currency,
    budget: budgetState(settings?.monthlyBudgetCents ?? null, spent),
  };
}

/** Reine Entscheidung (für Unit-Tests): darf für diese Art von Aufruf und diese KI-Regel des Kunden aufgerufen werden? */
export function evaluateAvailability(status: Pick<AiStatus, "encryptionConfigured" | "enabled" | "llmConfigured" | "embeddingsConfigured" | "budget">, kind: AiKind, customerPolicy: AiProcessingPolicy | null): AiAvailability {
  const block = (code: AiBlockCode): AiAvailability => ({ ok: false, code, message: AI_BLOCK_MESSAGES[code] });
  if (!status.enabled) return block("disabled");
  if (customerPolicy === "DISABLED") return block("customer_policy");
  if (!status.encryptionConfigured) return block("encryption");
  if (kind === "llm" && !status.llmConfigured) return block("llm_not_configured");
  if (kind === "embeddings" && !status.embeddingsConfigured) return block("embeddings_not_configured");
  if (status.budget.reached) return block("budget");
  return { ok: true };
}

/** KI-Regel eines Kunden; `null` für Inhalte ohne Kunden (allgemeine Wissensartikel, Suchanfragen). */
export async function customerPolicy(organizationId: string | null, db: Db = prisma): Promise<AiProcessingPolicy | null> {
  if (!organizationId) return null;
  const org = await db.organization.findUnique({ where: { id: organizationId }, select: { aiProcessing: true } });
  // Unbekannter Kunde: lieber nichts übermitteln.
  return org?.aiProcessing ?? "DISABLED";
}

export async function checkAvailability(kind: AiKind, organizationId: string | null, db: Db = prisma): Promise<AiAvailability> {
  const [status, policy] = await Promise.all([aiStatus(db), customerPolicy(organizationId, db)]);
  return evaluateAvailability(status, kind, policy);
}

/** Ein KI-Aufruf ist derzeit nicht zulässig (ausgeschaltet, Kunde ausgeschlossen, nicht eingerichtet, Budget). */
export class AiBlockedError extends AppError {
  constructor(public readonly block: { code: AiBlockCode; message: string }) {
    super("ai_blocked", block.message, 409, { reason: block.code });
  }
}

export async function assertAvailable(kind: AiKind, organizationId: string | null, db: Db = prisma): Promise<void> {
  const availability = await checkAvailability(kind, organizationId, db);
  if (!availability.ok) throw new AiBlockedError(availability);
}
