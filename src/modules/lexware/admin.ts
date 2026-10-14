import type { z } from "zod";
import type { Ctx } from "@/lib/context";
import { prisma } from "@/lib/db";
import { env } from "@/lib/env";
import { ConflictError, ValidationError } from "@/lib/errors";
import { decryptSecret, encryptSecret, secretBoxConfigured } from "@/lib/secret-box";
import { audit } from "@/modules/audit/audit";
import { assertCan } from "@/modules/auth/permissions";
import { describeLexwareError, LexwareClient } from "./client";
import type { lexwareSettingsSchema } from "./schemas";
import { LEXWARE_KEY_PURPOSE, LEXWARE_SETTINGS_ID, runLexwareSync, type LexwareIssue, type LexwareRunResult, type LexwareSyncCounts } from "./sync";

/** Verwaltung → Lexware Office: Schlüssel, Ein/Aus, Verbindungstest, „Jetzt abgleichen“ und Zustand des letzten Laufs. */

/** Abstand des automatischen Abgleichs im Worker (Job `lexware.sync`). */
export const LEXWARE_SYNC_INTERVAL_MINUTES = 60;
/** Ein Lauf, der länger als so lange ohne Ende geblieben ist, gilt als abgebrochen (Prozess beendet). */
const RUNNING_STALE_MS = 2 * 60 * 60_000;

export async function getLexwareSettings(ctx: Ctx) {
  assertCan(ctx, "lexware.manage");
  const row = await prisma.lexwareSettings.findUnique({ where: { id: LEXWARE_SETTINGS_ID } });
  const stored = row?.lastRunResult as { counts?: LexwareSyncCounts; issues?: LexwareIssue[]; moreIssues?: number; pages?: number } | null | undefined;
  const running = Boolean(row?.lastRunStartedAt && (!row.lastRunFinishedAt || row.lastRunFinishedAt < row.lastRunStartedAt) && Date.now() - row.lastRunStartedAt.getTime() < RUNNING_STALE_MS);
  return {
    /** false: SETTINGS_ENCRYPTION_KEY fehlt – ein Schlüssel lässt sich nicht speichern. */
    encryptionConfigured: secretBoxConfigured(),
    enabled: row?.enabled ?? false,
    /** Der Schlüssel selbst wird nie ausgeliefert – nur, dass er hinterlegt ist, und seine letzten vier Zeichen. */
    apiKey: { stored: Boolean(row?.apiKeyEncrypted), last4: row?.apiKeyEncrypted ? row.apiKeyLast4 : null, updatedAt: row?.apiKeyEncrypted ? row.apiKeyUpdatedAt : null },
    intervalMinutes: LEXWARE_SYNC_INTERVAL_MINUTES,
    running,
    lastRun: row?.lastRunStartedAt
      ? {
          startedAt: row.lastRunStartedAt,
          finishedAt: running ? null : row.lastRunFinishedAt,
          trigger: row.lastRunTrigger,
          error: running ? null : row.lastRunError,
          counts: running ? null : (stored?.counts ?? null),
          issues: running ? [] : (stored?.issues ?? []),
          moreIssues: running ? 0 : (stored?.moreIssues ?? 0),
          pages: stored?.pages ?? 0,
        }
      : null,
    lastSuccessAt: row?.lastSuccessAt ?? null,
  };
}
export type LexwareSettingsView = Awaited<ReturnType<typeof getLexwareSettings>>;

export async function updateLexwareSettings(ctx: Ctx, patch: z.output<typeof lexwareSettingsSchema>) {
  assertCan(ctx, "lexware.manage");
  const before = await prisma.lexwareSettings.findUnique({ where: { id: LEXWARE_SETTINGS_ID } });
  const data: { apiKeyEncrypted?: string | null; apiKeyLast4?: string | null; apiKeyUpdatedAt?: Date | null; enabled?: boolean } = {};
  let keyChange: "set" | "replaced" | "removed" | null = null;
  if (patch.apiKey === null) {
    if (before?.apiKeyEncrypted) keyChange = "removed";
    Object.assign(data, { apiKeyEncrypted: null, apiKeyLast4: null, apiKeyUpdatedAt: null, enabled: false });
  } else if (patch.apiKey !== undefined) {
    // Wirft eine verständliche Meldung, wenn SETTINGS_ENCRYPTION_KEY fehlt – der Schlüssel wird nie im Klartext gespeichert.
    Object.assign(data, { apiKeyEncrypted: encryptSecret(patch.apiKey, LEXWARE_KEY_PURPOSE), apiKeyLast4: patch.apiKey.slice(-4), apiKeyUpdatedAt: new Date() });
    keyChange = before?.apiKeyEncrypted ? "replaced" : "set";
    // Der erste Schlüssel schaltet den Abgleich ein, sofern nichts anderes verlangt ist.
    if (!before?.apiKeyEncrypted && patch.enabled === undefined) data.enabled = true;
  }
  if (patch.enabled !== undefined && patch.apiKey !== null) data.enabled = patch.enabled;
  const keyAfter = data.apiKeyEncrypted !== undefined ? data.apiKeyEncrypted : (before?.apiKeyEncrypted ?? null);
  if (data.enabled && !keyAfter) throw new ValidationError("Zum Einschalten muss zuerst ein API-Schlüssel hinterlegt sein.");

  await prisma.lexwareSettings.upsert({ where: { id: LEXWARE_SETTINGS_ID }, create: { id: LEXWARE_SETTINGS_ID, ...data }, update: data });
  const enabledBefore = before?.enabled ?? false;
  const metadata = {
    ...(keyChange ? { apiKey: keyChange } : {}),
    ...(data.enabled !== undefined && data.enabled !== enabledBefore ? { enabled: data.enabled } : {}),
  };
  // Protokolliert wird, DASS sich der Schlüssel geändert hat – nie der Schlüssel selbst.
  if (Object.keys(metadata).length > 0) await audit(prisma, ctx, { action: "lexware.settings_update", entityType: "lexware", entityId: LEXWARE_SETTINGS_ID, metadata });
  return getLexwareSettings(ctx);
}

/** `ok: null` bedeutet: nicht prüfbar. */
export type LexwareTestStep = { step: string; ok: boolean | null; message: string };

/**
 * Verbindungstest mit dem gespeicherten Schlüssel: Profil der Organisation (Anmeldung) und die erste Seite der
 * Kunden (Leserecht für Kontakte). Es wird nichts verändert – weder in Lexware noch im ServiceDesk.
 */
export async function testLexwareConnection(ctx: Ctx): Promise<{ ok: boolean; steps: LexwareTestStep[] }> {
  assertCan(ctx, "lexware.manage");
  const steps: LexwareTestStep[] = [];
  const finish = async () => {
    const ok = steps.every((s) => s.ok !== false);
    await audit(prisma, ctx, { action: "lexware.test", entityType: "lexware", entityId: LEXWARE_SETTINGS_ID, metadata: { ok, failedStep: steps.find((s) => s.ok === false)?.step ?? null } });
    return { ok, steps };
  };

  const row = await prisma.lexwareSettings.findUnique({ where: { id: LEXWARE_SETTINGS_ID } });
  if (!row?.apiKeyEncrypted) {
    steps.push({ step: "API-Schlüssel", ok: false, message: "Es ist kein API-Schlüssel hinterlegt." });
    return finish();
  }
  let apiKey: string;
  try {
    apiKey = decryptSecret(row.apiKeyEncrypted, LEXWARE_KEY_PURPOSE, "Der gespeicherte API-Schlüssel");
    steps.push({ step: "API-Schlüssel", ok: true, message: `Hinterlegt, endet auf „…${row.apiKeyLast4 ?? ""}“.` });
  } catch (err) {
    steps.push({ step: "API-Schlüssel", ok: false, message: err instanceof Error ? err.message : String(err) });
    return finish();
  }
  const client = new LexwareClient(apiKey, env().LEXWARE_API_BASE_URL);
  try {
    const profile = await client.getProfile();
    steps.push({ step: "Anmeldung", ok: true, message: profile.companyName ? `Verbunden mit „${profile.companyName.slice(0, 200)}“.` : "Lexware Office hat den Schlüssel angenommen." });
  } catch (err) {
    steps.push({ step: "Anmeldung", ok: false, message: describeLexwareError(err) });
    return finish();
  }
  try {
    const page = await client.getCustomerPage(0, 25);
    const total = page.totalElements ?? page.content.length;
    steps.push({ step: "Kontakte lesen", ok: true, message: `${total} ${total === 1 ? "Kontakt" : "Kontakte"} mit Kundenrolle (Firmen und Privatpersonen; übernommen werden nur Firmen).` });
  } catch (err) {
    steps.push({ step: "Kontakte lesen", ok: false, message: describeLexwareError(err) });
  }
  return finish();
}

/** „Jetzt abgleichen“: läuft im Webprozess unter derselben Sperre wie der stündliche Lauf im Worker. */
export async function syncLexwareNow(ctx: Ctx): Promise<{ result: LexwareRunResult; settings: LexwareSettingsView }> {
  assertCan(ctx, "lexware.manage");
  const outcome = await runLexwareSync(ctx, "manual");
  if (outcome.state === "busy") throw new ConflictError("Ein Abgleich mit Lexware Office läuft bereits. Bitte warten, bis er abgeschlossen ist.");
  if (outcome.state === "disabled") throw new ConflictError(outcome.reason);
  return { result: outcome.result, settings: await getLexwareSettings(ctx) };
}
