import { z } from "zod";
import type { Prisma } from "@/generated/prisma/client";
import type { Ctx } from "@/lib/context";
import { prisma, withAdvisoryLock } from "@/lib/db";
import { env } from "@/lib/env";
import { ConflictError, NotFoundError, ValidationError } from "@/lib/errors";
import { logger } from "@/lib/logger";
import { decryptSecret } from "@/lib/secret-box";
import { audit } from "@/modules/audit/audit";
import { assertCan, can, orgScopeWhere, requireUser } from "@/modules/auth/permissions";
import { inventorySchema } from "@/modules/monitoring/schemas";
import { describeTeamViewerError, stripTeamViewerPrefix, TeamViewerClient, TeamViewerError, type TeamViewerConnectionRecord } from "./client";
import { bookingDescription, connectionMinutes, deviceKey, matchOrganization, pickTicket, type MatchedBy } from "./direct";

/**
 * Direktverbindungen (docs/TEAMVIEWER.md): Fernwartungen ohne Servicefall – z. B. über die TeamViewer-ID eines
 * Kundenservers – aus den Verbindungsberichten von TeamViewer.
 *
 *  - Job `teamviewer.direct` (alle 10 Minuten): liest die Berichte seit dem letzten Lauf (mit Überlappung), ordnet Kunde
 *    und Mitarbeiter zu und schlägt ein Ticket vor. Verbindungen zu Servicefällen des ServiceDesk entfallen (die stehen
 *    schon am Ticket).
 *  - Kunde: früher zugeordnetes Gerät → TeamViewer-ID vom Monitoring-Agenten → TeamViewer-Gruppe = Kundenname.
 *  - Gebucht wird nie automatisch: „Zeit übernehmen“ am Ticket füllt das Buchungsformular; „Ignorieren“ verwirft.
 */

const TOKEN_PURPOSE = "teamviewer.token";
type Tx = Prisma.TransactionClient;
/** Beim ersten Lauf so weit zurück lesen. */
const INITIAL_DAYS = 30;
/** Überlappung je Lauf: Berichte erscheinen verzögert, laufende Verbindungen enden erst später. */
const OVERLAP_MS = 2 * 24 * 60 * 60_000;
/** Computerliste höchstens so oft abrufen. */
const DEVICES_EVERY_MS = 6 * 60 * 60_000;
/** Höchstens so viele Mitarbeiter je Lauf über ihre E-Mail-Adresse in TeamViewer suchen. */
const USER_LOOKUPS_PER_RUN = 10;
const USER_LOOKUP_RETRY_MS = 24 * 60 * 60_000;
/** Verbindungen über 12 Stunden gelten als vergessen (Sitzung offen gelassen) – Dauer nicht als Vorschlag übernehmen. */
const MAX_MINUTES = 12 * 60;
/** Ticket-Vorschlag: offene oder kürzlich gelöste Tickets des Kunden. */
const CANDIDATE_LIMIT = 30;

const normUser = (id: string | null | undefined) => stripTeamViewerPrefix(id ?? null);

// ───────────────────────────── Abgleich ─────────────────────────────

async function agentTeamViewerIds(): Promise<Map<string, string>> {
  const agents = await prisma.monitorAgent.findMany({ where: { isActive: true, inventoryAt: { not: null } }, select: { organizationId: true, inventory: true } });
  const map = new Map<string, string>();
  for (const a of agents) {
    const inv = inventorySchema.safeParse(a.inventory);
    const id = inv.success ? inv.data.teamViewer?.id : undefined;
    if (id) map.set(id, a.organizationId);
  }
  return map;
}

async function ticketCandidates(tx: Tx | typeof prisma, organizationId: string, since: Date) {
  return tx.ticket.findMany({
    where: { organizationId, deletedAt: null, mergedIntoId: null, OR: [{ status: { notIn: ["SOLVED", "CLOSED"] } }, { solvedAt: { gte: since } }] },
    select: { id: true, number: true, subject: true, status: true, assigneeId: true, createdAt: true, updatedAt: true, solvedAt: true },
    orderBy: { updatedAt: "desc" },
    take: CANDIDATE_LIMIT,
  });
}

async function suggestTicket(organizationId: string, conn: { userId: string | null; startedAt: Date; endedAt: Date }): Promise<string | null> {
  const candidates = await ticketCandidates(prisma, organizationId, new Date(conn.startedAt.getTime() - 24 * 60 * 60_000));
  return pickTicket(candidates, conn);
}

/** Mitarbeiter ohne bekannten TeamViewer-Benutzer über die E-Mail-Adresse suchen (begrenzt je Lauf). */
async function refreshUserMapping(tv: TeamViewerClient, wanted: Set<string>): Promise<Map<string, string>> {
  const known = await prisma.user.findMany({ where: { isActive: true, teamViewerUserId: { not: null } }, select: { id: true, teamViewerUserId: true } });
  const map = new Map<string, string>();
  for (const u of known) {
    const key = normUser(u.teamViewerUserId);
    if (key) map.set(key, u.id);
  }
  if ([...wanted].every((w) => map.has(w))) return map;
  const open = await prisma.user.findMany({
    where: { isActive: true, teamViewerUserId: null, OR: [{ teamViewerLookupAt: null }, { teamViewerLookupAt: { lt: new Date(Date.now() - USER_LOOKUP_RETRY_MS) } }] },
    select: { id: true, email: true },
    take: USER_LOOKUPS_PER_RUN,
  });
  for (const u of open) {
    let found: string | null = null;
    try {
      found = await tv.findUserIdByEmail(u.email);
    } catch (err) {
      logger.info({ err: describeTeamViewerError(err) }, "teamviewer: Benutzer für Direktverbindungen nicht ermittelt");
      break;
    }
    await prisma.user.update({ where: { id: u.id }, data: { teamViewerUserId: found, teamViewerLookupAt: new Date() } });
    const key = normUser(found);
    if (key) map.set(key, u.id);
  }
  return map;
}

/** Computerliste abgleichen (Geräte-ID → TeamViewer-ID); 403 = nicht abrufbar, die Zuordnung geht dann ohne. */
async function refreshDevices(tv: TeamViewerClient, settings: { devicesAvailable: boolean | null; devicesSyncedAt: Date | null }, now: Date) {
  // Nicht abrufbar (403): nur einmal am Tag erneut versuchen.
  const every = settings.devicesAvailable === false ? 4 * DEVICES_EVERY_MS : DEVICES_EVERY_MS;
  if (settings.devicesSyncedAt && now.getTime() - settings.devicesSyncedAt.getTime() < every) return;
  try {
    const devices = await tv.listDevices();
    for (const d of devices) {
      await prisma.teamViewerDevice.upsert({
        where: { key: d.deviceId },
        create: { key: d.deviceId, remoteControlId: d.remoteControlId, alias: d.alias },
        update: { remoteControlId: d.remoteControlId, alias: d.alias },
      });
    }
    await prisma.teamViewerSettings.update({ where: { id: "default" }, data: { devicesAvailable: true, devicesSyncedAt: now } });
  } catch (err) {
    if (err instanceof TeamViewerError && err.kind === "forbidden") {
      await prisma.teamViewerSettings.update({ where: { id: "default" }, data: { devicesAvailable: false, devicesSyncedAt: now } });
      return;
    }
    throw err;
  }
}

type ImportCounts = { read: number; created: number; updated: number; skipped: number };

/**
 * Job `teamviewer.direct`: Verbindungsberichte einlesen. Ohne Token, ausgeschaltet oder ohne Verbindungsberichte (Lizenz)
 * ohne Wirkung.
 */
export async function syncDirectConnections(now = new Date()): Promise<Record<string, number>> {
  const outcome = await withAdvisoryLock("teamviewer.direct", async (): Promise<Record<string, number>> => {
    const settings = await prisma.teamViewerSettings.findUnique({ where: { id: "default" } });
    if (!settings?.tokenEncrypted || !settings.enabled || !settings.directConnections || settings.reportsAvailable === false) return {};
    let tv: TeamViewerClient;
    try {
      tv = new TeamViewerClient(decryptSecret(settings.tokenEncrypted, TOKEN_PURPOSE, "Das gespeicherte TeamViewer-Token"), env().TEAMVIEWER_API_BASE_URL);
    } catch (err) {
      await prisma.teamViewerSettings.update({ where: { id: "default" }, data: { connectionsError: err instanceof Error ? err.message : String(err) } });
      return { failed: 1 };
    }
    const from = settings.connectionsSyncedAt ? new Date(settings.connectionsSyncedAt.getTime() - OVERLAP_MS) : new Date(now.getTime() - INITIAL_DAYS * 24 * 60 * 60_000);
    const counts: ImportCounts = { read: 0, created: 0, updated: 0, skipped: 0 };
    try {
      await refreshDevices(tv, settings, now);
      const report = await tv.listConnections(from, now);
      counts.read = report.records.length;
      await importRecords(tv, report.records, settings.directMinMinutes, counts);
      // Unvollständig (zu viele Einträge): beim nächsten Lauf ab dem letzten gelesenen Beginn fortsetzen.
      const lastStart = report.records.reduce<Date | null>((max, r) => (!max || r.start > max ? r.start : max), null);
      const until = report.complete ? now : (lastStart ?? now);
      await prisma.teamViewerSettings.update({ where: { id: "default" }, data: { connectionsSyncedAt: until, connectionsError: null, reportsAvailable: true } });
    } catch (err) {
      const forbidden = err instanceof TeamViewerError && err.kind === "forbidden";
      await prisma.teamViewerSettings.update({
        where: { id: "default" },
        data: { connectionsError: describeTeamViewerError(err).slice(0, 500), ...(forbidden ? { reportsAvailable: false } : {}) },
      });
      return { errors: 1 };
    }
    return counts.created || counts.updated ? { ...counts } : {};
  });
  return outcome.acquired ? outcome.result : {};
}

async function importRecords(tv: TeamViewerClient, records: TeamViewerConnectionRecord[], minMinutes: number, counts: ImportCounts) {
  const finished = records.filter((r) => r.end && r.end > r.start);
  if (finished.length === 0) return;
  // Verbindungen zu Servicefällen des ServiceDesk stehen schon am Ticket.
  const codes = [...new Set(finished.map((r) => r.sessionCode?.toLowerCase()).filter((c): c is string => Boolean(c)))];
  const ownCodes = new Set(codes.length ? (await prisma.remoteSession.findMany({ where: { code: { in: codes, mode: "insensitive" } }, select: { code: true } })).map((s) => s.code.toLowerCase()) : []);
  const users = await refreshUserMapping(tv, new Set(finished.map((r) => normUser(r.userId)).filter((v): v is string => Boolean(v))));
  const agentIds = await agentTeamViewerIds();
  const organizations = await prisma.organization.findMany({ where: { isActive: true }, select: { id: true, name: true } });
  const existing = new Map((await prisma.remoteConnection.findMany({ where: { externalId: { in: finished.map((r) => r.id) } }, select: { id: true, externalId: true, status: true, organizationId: true, minutes: true } })).map((c) => [c.externalId, c]));

  for (const r of finished) {
    const end = r.end!;
    if (r.sessionCode && ownCodes.has(r.sessionCode.toLowerCase())) {
      counts.skipped++;
      continue;
    }
    const minutes = connectionMinutes(r.start, end);
    if (minutes < minMinutes || minutes > MAX_MINUTES) {
      counts.skipped++;
      continue;
    }
    const before = existing.get(r.id);
    if (before) {
      // Nur offene Einträge nachziehen (Ende, Notiz); Gebuchtes und Verworfenes bleibt, wie es ist.
      if (before.status === "OPEN" && before.minutes !== minutes) {
        await prisma.remoteConnection.update({ where: { id: before.id }, data: { endedAt: end, minutes, notes: r.notes?.slice(0, 4000) ?? undefined } });
        counts.updated++;
      }
      continue;
    }
    const key = deviceKey(r.deviceId, r.deviceName);
    const device = key ? await prisma.teamViewerDevice.findUnique({ where: { key } }) : null;
    if (key && !device) await prisma.teamViewerDevice.create({ data: { key, alias: r.deviceName } }).catch(() => undefined);
    const match = matchOrganization({
      deviceOrganizationId: device?.organizationId ?? null,
      remoteControlId: device?.remoteControlId ?? null,
      deviceName: r.deviceName ?? device?.alias ?? null,
      groupName: r.groupName,
      agentIds,
      organizations,
    });
    const userId = users.get(normUser(r.userId) ?? "") ?? null;
    const suggestedTicketId = match ? await suggestTicket(match.organizationId, { userId, startedAt: r.start, endedAt: end }) : null;
    await prisma.remoteConnection.create({
      data: {
        externalId: r.id,
        teamViewerUserId: r.userId,
        teamViewerUserName: r.userName,
        userId,
        deviceId: r.deviceId,
        deviceName: r.deviceName ?? device?.alias ?? null,
        groupName: r.groupName,
        startedAt: r.start,
        endedAt: end,
        minutes,
        notes: r.notes?.slice(0, 4000) ?? null,
        organizationId: match?.organizationId ?? null,
        matchedBy: match?.matchedBy ?? null,
        suggestedTicketId,
      },
    });
    counts.created++;
  }
}

// ───────────────────────────── Ansicht ─────────────────────────────

const connectionSelect = {
  id: true,
  startedAt: true,
  endedAt: true,
  minutes: true,
  deviceName: true,
  groupName: true,
  notes: true,
  status: true,
  matchedBy: true,
  teamViewerUserName: true,
  handledAt: true,
  user: { select: { id: true, name: true } },
  organization: { select: { id: true, name: true } },
  suggestedTicket: { select: { id: true, number: true, subject: true, status: true } },
  timeEntry: { select: { id: true, ticket: { select: { number: true } } } },
  handledBy: { select: { name: true } },
} satisfies Prisma.RemoteConnectionSelect;

type ConnectionRow = Prisma.RemoteConnectionGetPayload<{ select: typeof connectionSelect }>;

function toView(c: ConnectionRow) {
  return {
    id: c.id,
    startedAt: c.startedAt,
    endedAt: c.endedAt,
    minutes: c.minutes,
    deviceName: c.deviceName,
    groupName: c.groupName,
    notes: c.notes,
    status: c.status,
    matchedBy: c.matchedBy as MatchedBy | null,
    user: c.user ?? (c.teamViewerUserName ? { id: null, name: c.teamViewerUserName } : null),
    organization: c.organization,
    suggestedTicket: c.suggestedTicket,
    bookedTicketNumber: c.timeEntry?.ticket.number ?? null,
    handledBy: c.handledBy?.name ?? null,
    handledAt: c.handledAt,
  };
}
export type RemoteConnectionView = ReturnType<typeof toView>;

export const listConnectionsSchema = z.object({
  status: z.enum(["OPEN", "BOOKED", "IGNORED"]).default("OPEN"),
  /** Nur eigene Verbindungen (Vorgabe) oder alle sichtbaren. */
  mine: z.enum(["0", "1"]).default("1"),
});

/**
 * Zeiterfassung → „Fernwartungen ohne Buchung“. Sichtbar sind Verbindungen der eigenen Kunden; noch keinem Kunden
 * zugeordnete nur für Mitarbeiter ohne Kundenbeschränkung (wie nicht zugeordnete E-Mails).
 */
export async function listRemoteConnections(ctx: Ctx, input: z.output<typeof listConnectionsSchema>) {
  assertCan(ctx, "time.write");
  const user = requireUser(ctx);
  const scope: Prisma.RemoteConnectionWhereInput = ctx.scope.kind === "all" ? {} : { organizationId: { in: ctx.scope.organizationIds } };
  const where: Prisma.RemoteConnectionWhereInput = { ...scope, status: input.status, ...(input.mine === "1" ? { userId: user.id } : {}) };
  const [rows, settings, unknownUser] = await Promise.all([
    prisma.remoteConnection.findMany({ where, select: connectionSelect, orderBy: { startedAt: "desc" }, take: 200 }),
    prisma.teamViewerSettings.findUnique({ where: { id: "default" }, select: { enabled: true, directConnections: true, connectionsSyncedAt: true, connectionsError: true, reportsAvailable: true } }),
    // Verbindungen ohne erkannten Mitarbeiter: Hinweis in der Ansicht „eigene“.
    input.mine === "1" ? prisma.remoteConnection.count({ where: { ...scope, status: "OPEN", userId: null } }) : Promise.resolve(0),
  ]);
  return {
    active: Boolean(settings?.enabled && settings.directConnections && settings.reportsAvailable !== false),
    syncedAt: settings?.connectionsSyncedAt ?? null,
    error: settings?.connectionsError ?? null,
    unknownUser,
    connections: rows.map(toView),
  };
}

/** Am Ticket: offene Direktverbindungen zum Kunden des Tickets (die zum Ticket vorgeschlagenen zuerst). */
export async function ticketRemoteConnections(ctx: Ctx, ref: string) {
  assertCan(ctx, "ticket.read");
  const ticket = await prisma.ticket.findFirst({ where: { AND: [/^\d{1,9}$/.test(ref) ? { number: Number(ref) } : { id: ref }, orgScopeWhere(ctx)] }, select: { id: true, number: true, organizationId: true } });
  if (!ticket) throw new NotFoundError("Ticket");
  const rows = await prisma.remoteConnection.findMany({
    where: { organizationId: ticket.organizationId, OR: [{ status: "OPEN", startedAt: { gte: new Date(Date.now() - 60 * 24 * 60 * 60_000) } }, { timeEntry: { ticketId: ticket.id } }] },
    select: connectionSelect,
    orderBy: { startedAt: "desc" },
    take: 20,
  });
  const views = rows.map((c) => ({ ...toView(c), suggestedHere: c.suggestedTicket?.id === ticket.id, description: bookingDescription(c, ticket.number) }));
  views.sort((a, b) => Number(b.suggestedHere) - Number(a.suggestedHere) || new Date(b.startedAt).getTime() - new Date(a.startedAt).getTime());
  return { connections: can(ctx, "time.write") ? views : [] };
}

// ───────────────────────────── Bearbeiten ─────────────────────────────

export const updateConnectionSchema = z
  .object({
    /** Kunde zuordnen (merkt sich das Gerät für künftige Verbindungen). */
    organizationId: z.string().min(1).max(64).optional(),
    status: z.enum(["OPEN", "IGNORED"]).optional(),
  })
  .refine((v) => v.organizationId !== undefined || v.status !== undefined, "Nichts zu ändern.");
export type UpdateRemoteConnectionInput = z.input<typeof updateConnectionSchema>;

export async function updateRemoteConnection(ctx: Ctx, id: string, input: z.output<typeof updateConnectionSchema>) {
  assertCan(ctx, "time.write");
  const user = requireUser(ctx);
  const conn = await prisma.remoteConnection.findUnique({ where: { id } });
  if (!conn) throw new NotFoundError("Fernwartung");
  const visible = ctx.scope.kind === "all" || (conn.organizationId !== null && ctx.scope.organizationIds.includes(conn.organizationId));
  if (!visible) throw new NotFoundError("Fernwartung");
  if (conn.status === "BOOKED") throw new ConflictError("Diese Fernwartung ist bereits gebucht. Löschen Sie dazu die Zeitbuchung.");
  const data: Prisma.RemoteConnectionUncheckedUpdateInput = {};
  let assignedOrg: string | null = null;
  if (input.organizationId !== undefined && input.organizationId !== conn.organizationId) {
    const org = await prisma.organization.findFirst({ where: { id: input.organizationId, isActive: true, ...(ctx.scope.kind === "all" ? {} : { id: { in: ctx.scope.organizationIds } }) }, select: { id: true } });
    if (!org) throw new ValidationError("Der Kunde existiert nicht oder ist inaktiv.");
    assignedOrg = org.id;
    data.organizationId = org.id;
    data.matchedBy = "MANUAL";
    data.suggestedTicketId = await suggestTicket(org.id, { userId: conn.userId, startedAt: conn.startedAt, endedAt: conn.endedAt });
    // Gerät merken: künftige Verbindungen dorthin gehen direkt an diesen Kunden.
    const key = deviceKey(conn.deviceId, conn.deviceName);
    if (key) await prisma.teamViewerDevice.upsert({ where: { key }, create: { key, alias: conn.deviceName, organizationId: org.id }, update: { organizationId: org.id } });
  }
  if (input.status !== undefined && input.status !== conn.status) {
    data.status = input.status;
    data.handledById = input.status === "IGNORED" ? user.id : null;
    data.handledAt = input.status === "IGNORED" ? new Date() : null;
  }
  await prisma.remoteConnection.update({ where: { id }, data });
  await audit(prisma, ctx, {
    action: input.status === "IGNORED" ? "remote.direct_ignore" : input.status === "OPEN" ? "remote.direct_reopen" : "remote.direct_assign",
    entityType: "remote_connection",
    entityId: id,
    organizationId: assignedOrg ?? conn.organizationId,
    metadata: { minutes: conn.minutes, device: conn.deviceName, ...(assignedOrg ? { organizationId: assignedOrg } : {}) },
  });
  return { id };
}

/**
 * Beim Buchen (createTimeEntry mit `remoteConnectionId`): Verbindung als gebucht markieren – gleicher Kunde, noch offen.
 * Läuft in der Transaktion der Buchung.
 */
export async function markConnectionBooked(tx: Tx, ctx: Ctx, input: { remoteConnectionId: string; timeEntryId: string; organizationId: string }) {
  const user = requireUser(ctx);
  const conn = await tx.remoteConnection.findUnique({ where: { id: input.remoteConnectionId }, select: { id: true, status: true, organizationId: true } });
  if (!conn) throw new NotFoundError("Fernwartung");
  if (conn.status !== "OPEN") throw new ConflictError("Diese Fernwartung ist bereits gebucht oder verworfen.");
  if (conn.organizationId && conn.organizationId !== input.organizationId) throw new ValidationError("Die Fernwartung gehört zu einem anderen Kunden als das Ticket.");
  await tx.remoteConnection.update({ where: { id: conn.id }, data: { status: "BOOKED", timeEntryId: input.timeEntryId, organizationId: input.organizationId, handledById: user.id, handledAt: new Date() } });
}

/** Zeitbuchung gelöscht: die Verbindung ist wieder offen. */
export async function releaseConnectionOf(tx: Tx, timeEntryId: string) {
  await tx.remoteConnection.updateMany({ where: { timeEntryId }, data: { status: "OPEN", timeEntryId: null, handledById: null, handledAt: null } });
}

export async function directSettingsSummary() {
  const [open, unassigned, devices] = await Promise.all([
    prisma.remoteConnection.count({ where: { status: "OPEN" } }),
    prisma.remoteConnection.count({ where: { status: "OPEN", organizationId: null } }),
    prisma.teamViewerDevice.count({ where: { remoteControlId: { not: null } } }),
  ]);
  return { open, unassigned, devices };
}
