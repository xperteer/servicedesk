import type { z } from "zod";
import type { Prisma } from "@/generated/prisma/client";
import type { Ctx } from "@/lib/context";
import { inTransaction, prisma } from "@/lib/db";
import { env } from "@/lib/env";
import { NotFoundError, ValidationError } from "@/lib/errors";
import { audit, diffFields } from "@/modules/audit/audit";
import { assertCan } from "@/modules/auth/permissions";
import { isNewerVersion, LINUX_AGENT_FILE, loadAgentManifest, personalAgentFileName, WINDOWS_AGENT_FILE } from "./agent-files";
import { describeTarget, parseCheckParams, type createCheckSchema, type createEnrollKeySchema, type createMaintenanceSchema, type monitorSettingsSchema, type updateAgentSchema, type updateCheckSchema, type createAgentSchema } from "./schemas";
import { loadMonitorSettings } from "./settings";
import { enrollKeyHash, enrollmentCodeHash, ENROLLMENT_CODE_TTL_MS, newEnrollKey, newEnrollmentCode } from "./tokens";

/**
 * Verwaltung → Monitoring (Berechtigung `monitoring.manage`, nur Administratoren): Agenten, Prüfungen,
 * Wartungsfenster und Vorgaben. Jede Änderung steht im Audit-Log. Einrichtungscodes werden genau einmal angezeigt.
 */

/** Dateiname der Agent-Dateien (Build: .github/workflows/agent.yml, siehe docs/MONITORING.md). */
export const AGENT_BINARY = { windows: "xperteer-agent.exe", linux: "xperteer-agent-linux-amd64" } as const;

const DOWNLOAD_PATH = "/api/agent/v1/download";

/**
 * Alles für die Einrichtung mit einem Code oder Schlüssel: Befehle für Windows und Linux und – wenn der ServiceDesk
 * die Agent-Dateien ausliefert – der persönliche Download (Datei mit Server und Schlüssel im Namen, Doppelklick genügt).
 */
function enrollmentInfo(code: string, expiresAt: Date, filesAvailable: boolean) {
  const server = env().APP_URL.replace(/\/+$/, "");
  const personal = filesAvailable ? personalAgentFileName(server, code) : null;
  return {
    code,
    expiresAt,
    server,
    /** Persönlicher Download für Windows; `null`, wenn die Dateien fehlen oder die Adresse sich nicht einbetten lässt. */
    download: personal ? { fileName: personal, url: `${server}${DOWNLOAD_PATH}/${personal}` } : null,
    commands: {
      windows: `.\\${AGENT_BINARY.windows} install --server ${server} --code ${code}`,
      linux: filesAvailable
        ? `curl -fsSLo xperteer-agent ${server}${DOWNLOAD_PATH}/${LINUX_AGENT_FILE} && chmod +x xperteer-agent && sudo ./xperteer-agent install --server ${server} --code ${code}`
        : `sudo ./${AGENT_BINARY.linux} install --server ${server} --code ${code}`,
    },
  };
}
export type EnrollmentInfo = ReturnType<typeof enrollmentInfo>;

function enrollmentData(now: Date) {
  const code = newEnrollmentCode();
  const expiresAt = new Date(now.getTime() + ENROLLMENT_CODE_TTL_MS);
  return { code, data: { enrollCodeHash: enrollmentCodeHash(code)!, enrollCodeExpiresAt: expiresAt }, expiresAt };
}

export async function getMonitoringAdmin(ctx: Ctx, now = new Date()) {
  assertCan(ctx, "monitoring.manage");
  const [settings, manifest, enrollKeys, agents, maintenance] = await Promise.all([
    loadMonitorSettings(prisma),
    loadAgentManifest(),
    prisma.monitorEnrollKey.findMany({
      // Abgelaufene und widerrufene Schlüssel bleiben noch 30 Tage in der Liste (Nachvollziehbarkeit).
      where: { expiresAt: { gt: new Date(now.getTime() - 30 * 86_400_000) } },
      include: { organization: { select: { id: true, name: true } } },
      orderBy: { createdAt: "desc" },
    }),
    prisma.monitorAgent.findMany({
      include: { organization: { select: { id: true, name: true } }, checks: { orderBy: { name: "asc" } } },
      orderBy: [{ organization: { name: "asc" } }, { name: "asc" }],
    }),
    prisma.monitorMaintenance.findMany({
      where: { endsAt: { gt: new Date(now.getTime() - 7 * 86_400_000) } },
      include: { organization: { select: { id: true, name: true } }, check: { select: { id: true, name: true } } },
      orderBy: { startsAt: "desc" },
    }),
  ]);
  return {
    settings,
    server: env().APP_URL.replace(/\/+$/, ""),
    binaries: AGENT_BINARY,
    /** Vom ServiceDesk ausgelieferte Agent-Version samt Download-Adressen; `null`, wenn keine Dateien vorliegen. */
    release: manifest
      ? {
          version: manifest.version,
          windowsUrl: Object.hasOwn(manifest.files, WINDOWS_AGENT_FILE) ? `${DOWNLOAD_PATH}/${WINDOWS_AGENT_FILE}` : null,
          linuxUrl: Object.hasOwn(manifest.files, LINUX_AGENT_FILE) ? `${DOWNLOAD_PATH}/${LINUX_AGENT_FILE}` : null,
        }
      : null,
    enrollKeys: enrollKeys.map((k) => ({
      id: k.id,
      organization: k.organization,
      hint: k.hint,
      createdAt: k.createdAt,
      createdByName: k.createdByName,
      expiresAt: k.expiresAt,
      maxAgents: k.maxAgents,
      useCount: k.useCount,
      lastUsedAt: k.lastUsedAt,
      revokedAt: k.revokedAt,
      usable: !k.revokedAt && k.expiresAt.getTime() > now.getTime() && k.useCount < k.maxAgents,
    })),
    agents: agents.map((a) => ({
      id: a.id,
      organization: a.organization,
      name: a.name,
      hostname: a.hostname,
      version: a.version,
      /** Der ServiceDesk hält eine neuere Version bereit, als der Agent zuletzt gemeldet hat. */
      updateAvailable: manifest ? isNewerVersion(a.version, manifest.version) : false,
      os: a.os,
      isActive: a.isActive,
      enrolledAt: a.enrolledAt,
      lastSeenAt: a.lastSeenAt,
      lastIp: a.lastIp,
      offlineSince: a.offlineSince,
      /** Ein Einrichtungscode ist ausgegeben und noch gültig (der Code selbst wird nie wieder angezeigt). */
      enrollmentPending: a.enrollCodeHash !== null && (a.enrollCodeExpiresAt?.getTime() ?? 0) > now.getTime(),
      enrollmentExpiresAt: a.enrollCodeHash ? a.enrollCodeExpiresAt : null,
      checks: a.checks.map((c) => ({
        id: c.id,
        name: c.name,
        type: c.type,
        params: c.params as Record<string, unknown>,
        target: describeTarget(c.type, c.params),
        intervalSeconds: c.intervalSeconds,
        failureThreshold: c.failureThreshold,
        enabled: c.enabled,
        state: c.state,
        stateSince: c.stateSince,
        lastResultAt: c.lastResultAt,
        lastMessage: c.lastMessage,
      })),
    })),
    maintenance: maintenance.map((m) => ({
      id: m.id,
      organization: m.organization,
      check: m.check,
      startsAt: m.startsAt,
      endsAt: m.endsAt,
      reason: m.reason,
      active: m.startsAt.getTime() <= now.getTime() && now.getTime() < m.endsAt.getTime(),
      ended: m.endsAt.getTime() <= now.getTime(),
    })),
  };
}
export type MonitoringAdminView = Awaited<ReturnType<typeof getMonitoringAdmin>>;

export async function updateMonitorSettings(ctx: Ctx, input: z.output<typeof monitorSettingsSchema>) {
  assertCan(ctx, "monitoring.manage");
  return inTransaction(prisma, async (tx) => {
    const before = await loadMonitorSettings(tx);
    await tx.monitorSettings.upsert({ where: { id: "default" }, create: { id: "default", ticketPriority: input.ticketPriority ?? before.ticketPriority, failureThreshold: input.failureThreshold ?? before.failureThreshold, agentAutoUpdate: input.agentAutoUpdate ?? before.agentAutoUpdate }, update: input });
    const changes = diffFields(before, input, ["ticketPriority", "failureThreshold", "agentAutoUpdate"]);
    if (Object.keys(changes).length) await audit(tx, ctx, { action: "monitoring.settings_update", entityType: "monitor_settings", entityId: "default", changes });
    return loadMonitorSettings(tx);
  });
}

// ───────────────────────────── Agenten ─────────────────────────────

export async function createAgent(ctx: Ctx, input: z.output<typeof createAgentSchema>, now = new Date()) {
  assertCan(ctx, "monitoring.manage");
  const org = await prisma.organization.findUnique({ where: { id: input.organizationId }, select: { id: true, isActive: true, name: true } });
  if (!org) throw new NotFoundError("Kunde");
  if (!org.isActive) throw new ValidationError("Für deaktivierte Kunden können keine Agenten angelegt werden.");
  const enrollment = enrollmentData(now);
  const filesAvailable = (await loadAgentManifest()) !== null;
  return inTransaction(prisma, async (tx) => {
    const agent = await tx.monitorAgent.create({ data: { organizationId: org.id, name: input.name, ...enrollment.data } });
    await audit(tx, ctx, { action: "monitoring.agent_create", entityType: "monitor_agent", entityId: agent.id, organizationId: org.id, metadata: { name: agent.name } });
    return { agent: { id: agent.id, name: agent.name, organization: { id: org.id, name: org.name } }, enrollment: enrollmentInfo(enrollment.code, enrollment.expiresAt, filesAvailable) };
  });
}

// ───────────────────────────── Einrichtungsschlüssel je Kunde ─────────────────────────────

/**
 * Einrichtungsschlüssel für einen Kunden: Damit richten sich beliebige Rechner des Kunden selbst ein (je Rechner ein
 * Agent mit dem Rechnernamen) – bis zum Ablauf und für höchstens `maxAgents` neue Rechner. Der Schlüssel steht nur
 * in dieser Antwort; gespeichert wird sein Hash.
 */
export async function createEnrollKey(ctx: Ctx, input: z.output<typeof createEnrollKeySchema>, now = new Date()) {
  assertCan(ctx, "monitoring.manage");
  const org = await prisma.organization.findUnique({ where: { id: input.organizationId }, select: { id: true, isActive: true, name: true } });
  if (!org) throw new NotFoundError("Kunde");
  if (!org.isActive) throw new ValidationError("Für deaktivierte Kunden können keine Schlüssel erzeugt werden.");
  const key = newEnrollKey();
  const expiresAt = new Date(now.getTime() + input.validDays * 86_400_000);
  const filesAvailable = (await loadAgentManifest()) !== null;
  return inTransaction(prisma, async (tx) => {
    const row = await tx.monitorEnrollKey.create({
      data: { organizationId: org.id, keyHash: enrollKeyHash(key)!, hint: key.slice(-4), expiresAt, maxAgents: input.maxAgents, createdByName: ctx.user?.name ?? null },
      select: { id: true },
    });
    await audit(tx, ctx, { action: "monitoring.enroll_key_create", entityType: "monitor_enroll_key", entityId: row.id, organizationId: org.id, metadata: { hint: key.slice(-4), expiresAt: expiresAt.toISOString(), maxAgents: input.maxAgents } });
    return { id: row.id, organization: { id: org.id, name: org.name }, maxAgents: input.maxAgents, enrollment: enrollmentInfo(key, expiresAt, filesAvailable) };
  });
}

/** Schlüssel widerrufen: Ab sofort richtet sich damit kein Rechner mehr ein. Eingerichtete Agenten laufen weiter. */
export async function revokeEnrollKey(ctx: Ctx, id: string, now = new Date()): Promise<void> {
  assertCan(ctx, "monitoring.manage");
  const key = await prisma.monitorEnrollKey.findUnique({ where: { id }, select: { id: true, organizationId: true, hint: true, revokedAt: true } });
  if (!key) throw new NotFoundError("Schlüssel");
  if (key.revokedAt) return;
  await inTransaction(prisma, async (tx) => {
    await tx.monitorEnrollKey.update({ where: { id }, data: { revokedAt: now } });
    await audit(tx, ctx, { action: "monitoring.enroll_key_revoke", entityType: "monitor_enroll_key", entityId: id, organizationId: key.organizationId, metadata: { hint: key.hint } });
  });
}

async function loadAgent(id: string) {
  const agent = await prisma.monitorAgent.findUnique({ where: { id }, include: { organization: { select: { id: true, name: true } } } });
  if (!agent) throw new NotFoundError("Agent");
  return agent;
}

/** Neuer Einrichtungscode (z. B. bei Neuinstallation). Der bisherige Schlüssel gilt, bis der Code eingelöst wird. */
export async function renewEnrollmentCode(ctx: Ctx, id: string, now = new Date()) {
  assertCan(ctx, "monitoring.manage");
  const agent = await loadAgent(id);
  if (!agent.isActive) throw new ValidationError("Der Agent ist gesperrt. Entsperren Sie ihn vor der Einrichtung.");
  const enrollment = enrollmentData(now);
  const filesAvailable = (await loadAgentManifest()) !== null;
  await inTransaction(prisma, async (tx) => {
    await tx.monitorAgent.update({ where: { id }, data: enrollment.data });
    await audit(tx, ctx, { action: "monitoring.agent_enroll_code", entityType: "monitor_agent", entityId: id, organizationId: agent.organizationId, metadata: { name: agent.name, expiresAt: enrollment.expiresAt.toISOString() } });
  });
  return { agent: { id: agent.id, name: agent.name, organization: agent.organization }, enrollment: enrollmentInfo(enrollment.code, enrollment.expiresAt, filesAvailable) };
}

/** Umbenennen, sperren (`isActive: false` – der Schlüssel wird abgelehnt, die Prüfungen ruhen) oder entsperren. */
export async function updateAgent(ctx: Ctx, id: string, patch: z.output<typeof updateAgentSchema>, now = new Date()) {
  assertCan(ctx, "monitoring.manage");
  const agent = await loadAgent(id);
  return inTransaction(prisma, async (tx) => {
    const data: Prisma.MonitorAgentUncheckedUpdateInput = {};
    if (patch.name !== undefined) data.name = patch.name;
    if (patch.isActive !== undefined && patch.isActive !== agent.isActive) {
      data.isActive = patch.isActive;
      data.offlineSince = null;
      // Sofort sichtbar machen (der Worker gleicht ohnehin ab): gesperrt = ruhend, entsperrt = unbekannt bis zum nächsten Ergebnis.
      await tx.monitorCheck.updateMany({
        where: { agentId: id, enabled: true },
        data: patch.isActive ? { state: "UNKNOWN", stateSince: now, consecutiveFailures: 0 } : { state: "PAUSED", stateSince: now, consecutiveFailures: 0 },
      });
      if (!patch.isActive) {
        // Ein ausgegebener Einrichtungscode verfällt mit der Sperre.
        data.enrollCodeHash = null;
        data.enrollCodeExpiresAt = null;
      }
    }
    const updated = await tx.monitorAgent.update({ where: { id }, data });
    const changes = diffFields(agent, patch, ["name", "isActive"]);
    if (Object.keys(changes).length) {
      await audit(tx, ctx, { action: patch.isActive === false && agent.isActive ? "monitoring.agent_disable" : "monitoring.agent_update", entityType: "monitor_agent", entityId: id, organizationId: agent.organizationId, changes });
    }
    return { id: updated.id, name: updated.name, isActive: updated.isActive };
  });
}

/** Agent entfernen – mit allen Prüfungen und ihrem Verlauf. Ausfälle bleiben (für den Hinweis im Ticket) ohne Verweis erhalten. */
export async function deleteAgent(ctx: Ctx, id: string) {
  assertCan(ctx, "monitoring.manage");
  const agent = await loadAgent(id);
  await inTransaction(prisma, async (tx) => {
    const checks = await tx.monitorCheck.count({ where: { agentId: id } });
    await tx.monitorIncident.updateMany({ where: { agentId: id, endedAt: null }, data: { endedAt: new Date() } });
    await tx.monitorIncident.updateMany({ where: { checkId: { not: null }, check: { agentId: id }, endedAt: null }, data: { endedAt: new Date() } });
    await tx.monitorAgent.delete({ where: { id } });
    await audit(tx, ctx, { action: "monitoring.agent_delete", entityType: "monitor_agent", entityId: id, organizationId: agent.organizationId, metadata: { name: agent.name, hostname: agent.hostname, checks } });
  });
}

// ───────────────────────────── Prüfungen ─────────────────────────────

const checkAuditFields = ["name", "type", "params", "intervalSeconds", "failureThreshold", "enabled"] as const;

export async function createCheck(ctx: Ctx, input: z.output<typeof createCheckSchema>, now = new Date()) {
  assertCan(ctx, "monitoring.manage");
  const agent = await loadAgent(input.agentId);
  return inTransaction(prisma, async (tx) => {
    const check = await tx.monitorCheck.create({
      data: {
        organizationId: agent.organizationId,
        agentId: agent.id,
        name: input.name,
        type: input.type,
        params: input.params as Prisma.InputJsonValue,
        intervalSeconds: input.intervalSeconds,
        failureThreshold: input.failureThreshold ?? null,
        enabled: input.enabled,
        state: input.enabled && agent.isActive ? "UNKNOWN" : "PAUSED",
        stateSince: now,
      },
    });
    await audit(tx, ctx, {
      action: "monitoring.check_create",
      entityType: "monitor_check",
      entityId: check.id,
      organizationId: check.organizationId,
      metadata: { name: check.name, type: check.type, target: describeTarget(check.type, check.params), agent: agent.name },
    });
    return { id: check.id };
  });
}

export async function updateCheck(ctx: Ctx, id: string, patch: z.output<typeof updateCheckSchema>, now = new Date()) {
  assertCan(ctx, "monitoring.manage");
  const check = await prisma.monitorCheck.findUnique({ where: { id }, include: { agent: { select: { isActive: true } } } });
  if (!check) throw new NotFoundError("Prüfung");
  const params = patch.type !== undefined ? parseCheckParams(patch.type, patch.params) : undefined;
  const after = { ...patch, ...(params ? { params } : {}) };
  return inTransaction(prisma, async (tx) => {
    const data: Prisma.MonitorCheckUncheckedUpdateInput = {
      ...(patch.name !== undefined ? { name: patch.name } : {}),
      ...(patch.intervalSeconds !== undefined ? { intervalSeconds: patch.intervalSeconds } : {}),
      ...(patch.failureThreshold !== undefined ? { failureThreshold: patch.failureThreshold } : {}),
      ...(patch.type !== undefined ? { type: patch.type, params: params as Prisma.InputJsonValue } : {}),
      ...(patch.enabled !== undefined ? { enabled: patch.enabled } : {}),
    };
    const enabled = patch.enabled ?? check.enabled;
    const targetChanged = patch.type !== undefined && (patch.type !== check.type || JSON.stringify(params) !== JSON.stringify(check.params));
    if (!enabled || !check.agent.isActive) {
      if (check.state !== "PAUSED") Object.assign(data, { state: "PAUSED", stateSince: now, consecutiveFailures: 0 });
    } else if (check.state === "PAUSED" || targetChanged) {
      // Neues Ziel oder wieder eingeschaltet: Zustand neu ermitteln.
      Object.assign(data, { state: "UNKNOWN", stateSince: now, consecutiveFailures: 0, lastMessage: "Wartet auf das nächste Ergebnis", lastWarning: null });
    }
    await tx.monitorCheck.update({ where: { id }, data });
    const changes = diffFields(check as unknown as Record<string, unknown>, after as Record<string, unknown>, checkAuditFields);
    if (Object.keys(changes).length) await audit(tx, ctx, { action: "monitoring.check_update", entityType: "monitor_check", entityId: id, organizationId: check.organizationId, changes });
    return { id };
  });
}

export async function deleteCheck(ctx: Ctx, id: string) {
  assertCan(ctx, "monitoring.manage");
  const check = await prisma.monitorCheck.findUnique({ where: { id } });
  if (!check) throw new NotFoundError("Prüfung");
  await inTransaction(prisma, async (tx) => {
    await tx.monitorIncident.updateMany({ where: { checkId: id, endedAt: null }, data: { endedAt: new Date() } });
    await tx.monitorCheck.delete({ where: { id } });
    await audit(tx, ctx, { action: "monitoring.check_delete", entityType: "monitor_check", entityId: id, organizationId: check.organizationId, metadata: { name: check.name, type: check.type, target: describeTarget(check.type, check.params) } });
  });
}

// ───────────────────────────── Wartungsfenster ─────────────────────────────

export async function createMaintenance(ctx: Ctx, input: z.output<typeof createMaintenanceSchema>) {
  assertCan(ctx, "monitoring.manage");
  const org = await prisma.organization.findUnique({ where: { id: input.organizationId }, select: { id: true } });
  if (!org) throw new NotFoundError("Kunde");
  if (input.checkId) {
    const check = await prisma.monitorCheck.findFirst({ where: { id: input.checkId, organizationId: org.id } });
    if (!check) throw new ValidationError("Die Prüfung gehört nicht zu diesem Kunden.");
  }
  return inTransaction(prisma, async (tx) => {
    const window = await tx.monitorMaintenance.create({
      data: { organizationId: org.id, checkId: input.checkId ?? null, startsAt: new Date(input.startsAt), endsAt: new Date(input.endsAt), reason: input.reason },
    });
    await audit(tx, ctx, {
      action: "monitoring.maintenance_create",
      entityType: "monitor_maintenance",
      entityId: window.id,
      organizationId: org.id,
      metadata: { checkId: window.checkId, startsAt: window.startsAt.toISOString(), endsAt: window.endsAt.toISOString(), reason: window.reason },
    });
    return { id: window.id };
  });
}

export async function deleteMaintenance(ctx: Ctx, id: string) {
  assertCan(ctx, "monitoring.manage");
  const window = await prisma.monitorMaintenance.findUnique({ where: { id } });
  if (!window) throw new NotFoundError("Wartungsfenster");
  await inTransaction(prisma, async (tx) => {
    await tx.monitorMaintenance.delete({ where: { id } });
    await audit(tx, ctx, { action: "monitoring.maintenance_delete", entityType: "monitor_maintenance", entityId: id, organizationId: window.organizationId, metadata: { startsAt: window.startsAt.toISOString(), endsAt: window.endsAt.toISOString() } });
  });
}
