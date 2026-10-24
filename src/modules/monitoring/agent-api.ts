import { systemCtx } from "@/lib/context";
import { inTransaction, prisma, type Db } from "@/lib/db";
import { AppError, UnauthorizedError } from "@/lib/errors";
import { audit } from "@/modules/audit/audit";
import type { MonitorCheckType, MonitorResultStatus } from "@/generated/prisma/enums";
import { INVENTORY_INTERVAL_SECONDS, MAX_RESULTS_PER_REQUEST, type enrollSchema, type inventorySchema, type resultsSchema } from "./schemas";
import { loadMonitorSettings } from "./settings";
import { acceptableResultTime, applyResult, HEARTBEAT_SECONDS, utcDay, type CheckStateSnapshot } from "./state";
import { agentTokenMatches, bearerToken, enrollmentCodeHash, newAgentToken, parseAgentToken, sha256Hex } from "./tokens";
import type { z } from "zod";

/**
 * Maschinen-Schnittstelle der Monitoring-Agenten (`/api/agent/v1`). Alle Eingaben gelten als nicht vertrauenswürdig:
 * Ein Agent sieht und meldet ausschließlich Prüfungen, die ihm selbst zugeordnet sind (und damit seinem Kunden).
 */

/** Der Agent holt seine Prüfliste so oft neu. */
export const CONFIG_REFRESH_SECONDS = 300;
/** Höchstens so viele Anfragen je Agent und Minute (Lebenszeichen, Prüfliste, Ergebnisse in Teilen). */
export const AGENT_RATE_LIMIT_PER_MINUTE = 60;
/** Fehlgeschlagene Einrichtungsversuche je Adresse in 15 Minuten. */
const ENROLL_FAILURES_PER_WINDOW = 10;
const ENROLL_WINDOW_MS = 15 * 60_000;

export type AgentPrincipal = { id: string; organizationId: string; name: string };

const invalidToken = () => new UnauthorizedError("Agent-Schlüssel ungültig oder Agent gesperrt.");

/** Prüft `Authorization: Bearer …`. Unbekannt, gesperrt, entfernt oder falscher Schlüssel: immer dieselbe 401. */
export async function authenticateAgent(authorization: string | null): Promise<AgentPrincipal> {
  const token = bearerToken(authorization);
  const parsed = token ? parseAgentToken(token) : null;
  if (!token || !parsed) throw invalidToken();
  const agent = await prisma.monitorAgent.findUnique({ where: { id: parsed.agentId }, select: { id: true, organizationId: true, name: true, tokenHash: true, isActive: true } });
  // Auch ohne Agent wird ein Hash verglichen, damit die Antwortzeit nicht verrät, ob es die ID gibt.
  const matches = agentTokenMatches(token, agent?.tokenHash ?? "0".repeat(64));
  if (!agent || !agent.isActive || !agent.tokenHash || !matches) throw invalidToken();
  return { id: agent.id, organizationId: agent.organizationId, name: agent.name };
}

/** Einfache Ratenbegrenzung je Agent (Minutenfenster in der Datenbank – die Web-Anwendung braucht kein Redis). */
export async function consumeAgentRate(agentId: string, now = new Date()): Promise<void> {
  const windowStart = new Date(now.getTime() - 60_000);
  const rows = await prisma.$queryRaw<{ rateCount: number }[]>`
    UPDATE "MonitorAgent"
       SET "rateCount" = CASE WHEN "rateWindowStart" IS NULL OR "rateWindowStart" <= ${windowStart} THEN 1 ELSE "rateCount" + 1 END,
           "rateWindowStart" = CASE WHEN "rateWindowStart" IS NULL OR "rateWindowStart" <= ${windowStart} THEN ${now} ELSE "rateWindowStart" END
     WHERE "id" = ${agentId}
     RETURNING "rateCount"`;
  if ((rows[0]?.rateCount ?? 0) > AGENT_RATE_LIMIT_PER_MINUTE) {
    throw new AppError("rate_limited", `Zu viele Anfragen dieses Agenten (höchstens ${AGENT_RATE_LIMIT_PER_MINUTE} je Minute).`, 429);
  }
}

// ───────────────────────────── Einrichtung ─────────────────────────────

const enrollFailures = new Map<string, { count: number; resetAt: number }>();

function assertEnrollAllowed(ip: string | undefined, now: number): void {
  const entry = enrollFailures.get(ip ?? "?");
  if (entry && entry.resetAt > now && entry.count >= ENROLL_FAILURES_PER_WINDOW) {
    throw new AppError("rate_limited", "Zu viele fehlgeschlagene Einrichtungsversuche. Bitte später erneut versuchen.", 429);
  }
}

function recordEnrollFailure(ip: string | undefined, now: number): void {
  const key = ip ?? "?";
  const entry = enrollFailures.get(key);
  if (!entry || entry.resetAt <= now) enrollFailures.set(key, { count: 1, resetAt: now + ENROLL_WINDOW_MS });
  else entry.count++;
  // Speicher begrenzen: abgelaufene Einträge entfernen, wenn die Tabelle wächst.
  if (enrollFailures.size > 10_000) for (const [k, v] of enrollFailures) if (v.resetAt <= now) enrollFailures.delete(k);
}

/** Nur für Tests: Zähler der Einrichtungsversuche zurücksetzen. */
export function resetEnrollFailures(): void {
  enrollFailures.clear();
}

/**
 * Tauscht einen gültigen Einrichtungscode gegen einen Agent-Schlüssel. Der Code gilt genau einmal (atomar) und
 * höchstens 24 Stunden; der Schlüssel wird nur in dieser Antwort ausgeliefert und ersetzt einen früheren.
 */
export async function enrollAgent(input: z.output<typeof enrollSchema>, meta: { ip?: string; requestId?: string }, now = new Date()) {
  assertEnrollAllowed(meta.ip, now.getTime());
  const fail = () => {
    recordEnrollFailure(meta.ip, now.getTime());
    return new UnauthorizedError("Einrichtungscode ungültig, abgelaufen oder bereits verwendet.");
  };
  const hash = enrollmentCodeHash(input.code);
  if (!hash) throw fail();
  const agent = await prisma.monitorAgent.findUnique({ where: { enrollCodeHash: hash }, include: { organization: { select: { name: true } } } });
  if (!agent || !agent.isActive || !agent.enrollCodeExpiresAt || agent.enrollCodeExpiresAt.getTime() <= now.getTime()) throw fail();

  const token = newAgentToken(agent.id);
  const ctx = { ...systemCtx(), ip: meta.ip, requestId: meta.requestId };
  await inTransaction(prisma, async (tx) => {
    const claimed = await tx.monitorAgent.updateMany({
      where: { id: agent.id, enrollCodeHash: hash, isActive: true },
      data: {
        tokenHash: sha256Hex(token),
        enrollCodeHash: null,
        enrollCodeExpiresAt: null,
        enrolledAt: now,
        lastSeenAt: now,
        lastIp: meta.ip ?? null,
        offlineSince: null,
        ...(input.hostname ? { hostname: input.hostname } : {}),
        ...(input.version ? { version: input.version } : {}),
        ...(input.os ? { os: input.os } : {}),
      },
    });
    if (claimed.count === 0) throw fail();
    await audit(tx, ctx, {
      action: "monitoring.agent_enroll",
      entityType: "monitor_agent",
      entityId: agent.id,
      organizationId: agent.organizationId,
      metadata: { name: agent.name, hostname: input.hostname ?? null, version: input.version ?? null, reenrolled: agent.enrolledAt !== null },
    });
  });
  return {
    agentId: agent.id,
    name: agent.name,
    organization: agent.organization.name,
    token,
    heartbeatSeconds: HEARTBEAT_SECONDS,
    configRefreshSeconds: CONFIG_REFRESH_SECONDS,
  };
}

// ───────────────────────────── Prüfliste ─────────────────────────────

async function touchAgent(db: Db, agentId: string, now: Date, ip: string | undefined, info?: { hostname?: string; version?: string; os?: string }) {
  await db.monitorAgent.update({
    where: { id: agentId },
    data: {
      lastSeenAt: now,
      lastIp: ip ?? null,
      offlineSince: null,
      ...(info?.hostname ? { hostname: info.hostname } : {}),
      ...(info?.version ? { version: info.version } : {}),
      ...(info?.os ? { os: info.os } : {}),
    },
  });
}

export type AgentConfig = {
  agentId: string;
  name: string;
  serverTime: string;
  heartbeatSeconds: number;
  configRefreshSeconds: number;
  maxResultsPerRequest: number;
  /** Im ServiceDesk wurde „Systemdiagnose aktualisieren“ gewählt – der Agent sendet sofort eine neue Diagnose. */
  inventoryRequested: boolean;
  inventoryIntervalSeconds: number;
  checks: { id: string; name: string; type: MonitorCheckType; intervalSeconds: number; params: unknown }[];
};

/** Prüfliste des Agenten: nur seine eigenen, eingeschalteten Prüfungen. Zählt als Lebenszeichen. */
export async function agentConfig(agent: AgentPrincipal, ip?: string, now = new Date()): Promise<AgentConfig> {
  const checks = await prisma.monitorCheck.findMany({
    where: { agentId: agent.id, organizationId: agent.organizationId, enabled: true },
    select: { id: true, name: true, type: true, intervalSeconds: true, params: true },
    orderBy: { createdAt: "asc" },
  });
  await touchAgent(prisma, agent.id, now, ip);
  const inventoryRequested = await isInventoryRequested(prisma, agent.id);
  return {
    agentId: agent.id,
    name: agent.name,
    serverTime: now.toISOString(),
    heartbeatSeconds: HEARTBEAT_SECONDS,
    configRefreshSeconds: CONFIG_REFRESH_SECONDS,
    maxResultsPerRequest: MAX_RESULTS_PER_REQUEST,
    inventoryRequested,
    inventoryIntervalSeconds: INVENTORY_INTERVAL_SECONDS,
    checks,
  };
}

// ───────────────────────────── Ergebnisse ─────────────────────────────

export type IngestOutcome = { accepted: number; rejected: { index: number; checkId: string; reason: "unknown_check" | "time_out_of_range" }[]; serverTime: string; inventoryRequested: boolean };

/**
 * Nimmt Ergebnisse und Lebenszeichen entgegen (auch ohne Ergebnisse). Ergebnisse zu Prüfungen, die nicht zu diesem
 * Agenten gehören, werden verworfen und in `rejected` genannt – unabhängig davon, ob es die Prüfung gibt.
 * Zustandswechsel geschehen sofort; Tickets und Benachrichtigungen folgen mit dem nächsten Lauf von monitoring.evaluate.
 */
export async function ingestResults(agent: AgentPrincipal, input: z.output<typeof resultsSchema>, ip?: string, now = new Date()): Promise<IngestOutcome> {
  return inTransaction(prisma, async (tx) => {
    // Anfragen desselben Agenten nacheinander verarbeiten (Zähler und Zustand bleiben konsistent).
    await tx.$queryRaw`SELECT "id" FROM "MonitorAgent" WHERE "id" = ${agent.id} FOR UPDATE`;
    const ids = [...new Set(input.results.map((r) => r.checkId))];
    const checks = ids.length
      ? await tx.monitorCheck.findMany({
          where: { id: { in: ids }, agentId: agent.id, organizationId: agent.organizationId },
          select: { id: true, organizationId: true, state: true, stateSince: true, consecutiveFailures: true, lastResultAt: true, failureThreshold: true },
        })
      : [];
    const byId = new Map(checks.map((c) => [c.id, c]));
    const rejected: IngestOutcome["rejected"] = [];
    type Accepted = { checkId: string; organizationId: string; at: Date; status: MonitorResultStatus; latencyMs: number | null; message: string | null; warning: string | null };
    const accepted: Accepted[] = [];
    input.results.forEach((r, index) => {
      const check = byId.get(r.checkId);
      if (!check) return rejected.push({ index, checkId: r.checkId, reason: "unknown_check" });
      const at = new Date(r.at);
      if (!acceptableResultTime(at, now)) return rejected.push({ index, checkId: r.checkId, reason: "time_out_of_range" });
      accepted.push({ checkId: r.checkId, organizationId: check.organizationId, at, status: r.status, latencyMs: r.latencyMs ?? null, message: r.message || null, warning: r.warning || null });
    });

    if (accepted.length) {
      await tx.monitorResult.createMany({
        data: accepted.map((r) => ({ checkId: r.checkId, organizationId: r.organizationId, at: r.at, status: r.status, latencyMs: r.latencyMs, message: r.message, receivedAt: now })),
      });

      // Tagesverfügbarkeit gleich mitzählen – sie bleibt erhalten, wenn die Einzelergebnisse aufgeräumt werden.
      const daily = new Map<string, { checkId: string; organizationId: string; day: string; ok: number; fail: number; unknown: number }>();
      for (const r of accepted) {
        const key = `${r.checkId}|${utcDay(r.at)}`;
        const row = daily.get(key) ?? { checkId: r.checkId, organizationId: r.organizationId, day: utcDay(r.at), ok: 0, fail: 0, unknown: 0 };
        row[r.status === "OK" ? "ok" : r.status === "FAIL" ? "fail" : "unknown"]++;
        daily.set(key, row);
      }
      for (const row of daily.values()) {
        await tx.$executeRaw`
          INSERT INTO "MonitorDaily" ("checkId", "day", "organizationId", "okCount", "failCount", "unknownCount")
          VALUES (${row.checkId}, ${row.day}::date, ${row.organizationId}, ${row.ok}, ${row.fail}, ${row.unknown})
          ON CONFLICT ("checkId", "day") DO UPDATE SET
            "okCount" = "MonitorDaily"."okCount" + EXCLUDED."okCount",
            "failCount" = "MonitorDaily"."failCount" + EXCLUDED."failCount",
            "unknownCount" = "MonitorDaily"."unknownCount" + EXCLUDED."unknownCount"`;
      }

      // Zustand je Prüfung: Ergebnisse in zeitlicher Reihenfolge anwenden; Anzeige aus dem jüngsten Ergebnis.
      const { failureThreshold: defaultThreshold } = await loadMonitorSettings(tx);
      for (const check of checks) {
        const own = accepted.filter((r) => r.checkId === check.id).sort((a, b) => a.at.getTime() - b.at.getTime());
        if (!own.length) continue;
        let snapshot: CheckStateSnapshot = { state: check.state, stateSince: check.stateSince, consecutiveFailures: check.consecutiveFailures, lastResultAt: check.lastResultAt };
        for (const r of own) snapshot = applyResult(snapshot, r, check.failureThreshold ?? defaultThreshold);
        const newest = own.at(-1)!;
        const isNewest = !check.lastResultAt || newest.at.getTime() >= check.lastResultAt.getTime();
        await tx.monitorCheck.update({
          where: { id: check.id },
          data: {
            state: snapshot.state,
            stateSince: snapshot.stateSince,
            consecutiveFailures: snapshot.consecutiveFailures,
            ...(isNewest
              ? { lastResultAt: newest.at, lastStatus: newest.status, lastMessage: newest.message, lastLatencyMs: newest.latencyMs, lastWarning: newest.warning }
              : {}),
          },
        });
      }
    }

    await touchAgent(tx, agent.id, now, ip, input.agent);
    return { accepted: accepted.length, rejected, serverTime: now.toISOString(), inventoryRequested: await isInventoryRequested(tx, agent.id) };
  });
}

// ───────────────────────────── Systemdiagnose ─────────────────────────────

/** Liegt eine Anforderung vor, die noch nicht mit einer neueren Diagnose beantwortet ist? */
async function isInventoryRequested(db: Db, agentId: string): Promise<boolean> {
  const row = await db.monitorAgent.findUnique({ where: { id: agentId }, select: { inventoryRequestedAt: true, inventoryAt: true } });
  return Boolean(row?.inventoryRequestedAt && (!row.inventoryAt || row.inventoryAt < row.inventoryRequestedAt));
}

/** Systemdiagnose des Agenten speichern (ersetzt die vorige). Zählt als Lebenszeichen. */
export async function ingestInventory(agent: AgentPrincipal, input: z.output<typeof inventorySchema>, ip?: string, now = new Date()): Promise<{ ok: true; serverTime: string }> {
  await prisma.monitorAgent.update({
    where: { id: agent.id },
    data: { inventory: input as object, inventoryAt: now, lastSeenAt: now, lastIp: ip ?? null, offlineSince: null, ...(input.hostname ? { hostname: input.hostname } : {}) },
  });
  return { ok: true, serverTime: now.toISOString() };
}
