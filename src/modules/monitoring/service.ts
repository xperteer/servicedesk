import type { MonitorCheckType, MonitorState } from "@/generated/prisma/enums";
import type { Ctx } from "@/lib/context";
import { prisma } from "@/lib/db";
import { assertCan, assertOrgAccess, orgIdWhere, orgScopeWhere } from "@/modules/auth/permissions";
import { NotFoundError } from "@/lib/errors";
import { logoUrlSelect, organizationLogoUrl } from "@/modules/logos/service";
import { describeTarget } from "./schemas";
import { availabilityPercent, inMaintenance, organizationHealth, utcDay, type OrganizationHealth } from "./state";

/**
 * Lesende Sicht auf das Monitoring für alle Benutzer mit Zugriff auf den jeweiligen Kunden (`customer.read`,
 * Kundenumfang). Zugangsdaten gibt es hier nicht: Prüfungen tragen nur Ziele (Rechner, Port, Adresse, Dienst, Pfad).
 */

const DAY_MS = 86_400_000;

function dayStart(now: Date, daysBack: number): Date {
  return new Date(`${utcDay(new Date(now.getTime() - daysBack * DAY_MS))}T00:00:00.000Z`);
}

export type AgentStatus = "online" | "offline" | "never" | "disabled";

function agentStatus(agent: { isActive: boolean; offlineSince: Date | null; lastSeenAt: Date | null }): AgentStatus {
  if (!agent.isActive) return "disabled";
  if (agent.offlineSince) return "offline";
  return agent.lastSeenAt ? "online" : "never";
}

export async function monitoringOverview(ctx: Ctx, query: { organizationId?: string; problems?: boolean } = {}, now = new Date()) {
  assertCan(ctx, "customer.read");
  if (query.organizationId) assertOrgAccess(ctx, query.organizationId, "Kunde");
  const orgs = await prisma.organization.findMany({
    where: { ...orgIdWhere(ctx), ...(query.organizationId ? { id: query.organizationId } : {}), monitorAgents: { some: {} } },
    select: { id: true, name: true, isActive: true, ...logoUrlSelect },
    orderBy: { name: "asc" },
  });
  const orgIds = orgs.map((o) => o.id);
  const [agents, checks, daily, windows] = await Promise.all([
    prisma.monitorAgent.findMany({
      where: { organizationId: { in: orgIds } },
      select: { id: true, organizationId: true, name: true, hostname: true, version: true, lastSeenAt: true, offlineSince: true, isActive: true, enrolledAt: true },
      orderBy: { name: "asc" },
    }),
    prisma.monitorCheck.findMany({
      where: { organizationId: { in: orgIds } },
      include: {
        agent: { select: { id: true, name: true } },
        incidents: { where: { endedAt: null }, take: 1, select: { id: true, startedAt: true, notifiedAt: true, ticket: { select: { number: true, deletedAt: true } } } },
      },
      orderBy: [{ name: "asc" }],
    }),
    prisma.monitorDaily.findMany({ where: { organizationId: { in: orgIds }, day: { gte: dayStart(now, 29) } }, select: { checkId: true, day: true, okCount: true, failCount: true } }),
    prisma.monitorMaintenance.findMany({
      where: { organizationId: { in: orgIds }, endsAt: { gt: now } },
      select: { id: true, organizationId: true, checkId: true, startsAt: true, endsAt: true, reason: true },
      orderBy: { startsAt: "asc" },
    }),
  ]);
  const from7 = dayStart(now, 6).getTime();
  const dailyByCheck = new Map<string, typeof daily>();
  for (const row of daily) dailyByCheck.set(row.checkId, [...(dailyByCheck.get(row.checkId) ?? []), row]);

  const checkItems = checks.map((c) => {
    const rows = dailyByCheck.get(c.id) ?? [];
    const open = c.incidents[0] ?? null;
    return {
      id: c.id,
      organizationId: c.organizationId,
      name: c.name,
      type: c.type as MonitorCheckType,
      target: describeTarget(c.type, c.params),
      agent: c.agent,
      enabled: c.enabled,
      intervalSeconds: c.intervalSeconds,
      state: c.state as MonitorState,
      stateSince: c.stateSince,
      lastResultAt: c.lastResultAt,
      lastStatus: c.lastStatus,
      lastLatencyMs: c.lastLatencyMs,
      lastMessage: c.lastMessage,
      lastWarning: c.lastWarning,
      availability7: availabilityPercent(rows.filter((r) => r.day.getTime() >= from7)),
      availability30: availabilityPercent(rows),
      inMaintenance: inMaintenance(windows, { organizationId: c.organizationId, checkId: c.id }, now),
      incident: open ? { id: open.id, startedAt: open.startedAt, notified: open.notifiedAt !== null, ticketNumber: open.ticket && !open.ticket.deletedAt ? open.ticket.number : null } : null,
    };
  });

  const organizations = orgs.map((org) => {
    const orgAgents = agents.filter((a) => a.organizationId === org.id).map((a) => ({ ...a, status: agentStatus(a) }));
    const orgChecks = checkItems.filter((c) => c.organizationId === org.id);
    const offline = orgAgents.filter((a) => a.status === "offline").length;
    const health: OrganizationHealth = organizationHealth(
      orgChecks.map((c) => c.state),
      offline,
    );
    const counts = { up: 0, down: 0, unknown: 0, paused: 0 };
    for (const c of orgChecks) counts[c.state === "UP" ? "up" : c.state === "DOWN" ? "down" : c.state === "PAUSED" ? "paused" : "unknown"]++;
    return {
      id: org.id,
      name: org.name,
      isActive: org.isActive,
      logoUrl: organizationLogoUrl(org),
      health,
      counts,
      agentsOffline: offline,
      inMaintenance: inMaintenance(windows, { organizationId: org.id, checkId: null }, now),
      agents: orgAgents,
      checks: query.problems ? orgChecks.filter((c) => c.state === "DOWN" || c.state === "UNKNOWN") : orgChecks,
      maintenance: windows.filter((w) => w.organizationId === org.id).map((w) => ({ ...w, active: w.startsAt.getTime() <= now.getTime() })),
    };
  });
  // Störungen zuerst, dann Unbekanntes – innerhalb gleichen Zustands alphabetisch (wie geladen).
  const severity: Record<OrganizationHealth, number> = { down: 0, unknown: 1, ok: 2, paused: 3, empty: 4 };
  organizations.sort((a, b) => severity[a.health] - severity[b.health]);
  const visible = query.problems ? organizations.filter((o) => o.health === "down" || o.health === "unknown") : organizations;
  const totals = { organizations: organizations.length, checks: checkItems.length, up: 0, down: 0, unknown: 0, paused: 0, agentsOffline: 0 };
  for (const o of organizations) {
    totals.up += o.counts.up;
    totals.down += o.counts.down;
    totals.unknown += o.counts.unknown;
    totals.paused += o.counts.paused;
    totals.agentsOffline += o.agentsOffline;
  }
  return { generatedAt: now, totals, organizations: visible };
}
export type MonitoringOverview = Awaited<ReturnType<typeof monitoringOverview>>;

/** Eine Prüfung mit Verlauf: Ergebnisse der letzten 24 Stunden, Ausfälle, Tagesverfügbarkeit der letzten 30 Tage. */
export async function getMonitorCheck(ctx: Ctx, id: string, now = new Date()) {
  assertCan(ctx, "customer.read");
  const check = await prisma.monitorCheck.findFirst({
    where: { AND: [{ id }, orgScopeWhere(ctx)] },
    include: { organization: { select: { id: true, name: true, ...logoUrlSelect } }, agent: { select: { id: true, name: true, hostname: true, lastSeenAt: true, offlineSince: true, isActive: true } } },
  });
  if (!check) throw new NotFoundError("Prüfung");
  const [results, incidents, daily] = await Promise.all([
    prisma.monitorResult.findMany({
      where: { checkId: id, at: { gte: new Date(now.getTime() - DAY_MS) } },
      orderBy: { at: "desc" },
      take: 300,
      select: { at: true, status: true, latencyMs: true, message: true },
    }),
    prisma.monitorIncident.findMany({
      where: { checkId: id },
      orderBy: { startedAt: "desc" },
      take: 20,
      select: { id: true, startedAt: true, endedAt: true, notifiedAt: true, message: true, ticket: { select: { number: true, deletedAt: true } } },
    }),
    prisma.monitorDaily.findMany({ where: { checkId: id, day: { gte: dayStart(now, 29) } }, orderBy: { day: "asc" }, select: { day: true, okCount: true, failCount: true, unknownCount: true } }),
  ]);
  return {
    id: check.id,
    name: check.name,
    type: check.type,
    target: describeTarget(check.type, check.params),
    organization: { id: check.organization.id, name: check.organization.name, logoUrl: organizationLogoUrl(check.organization) },
    agent: { id: check.agent.id, name: check.agent.name, hostname: check.agent.hostname, lastSeenAt: check.agent.lastSeenAt, status: agentStatus(check.agent) },
    state: check.state,
    stateSince: check.stateSince,
    lastMessage: check.lastMessage,
    lastWarning: check.lastWarning,
    lastLatencyMs: check.lastLatencyMs,
    lastResultAt: check.lastResultAt,
    intervalSeconds: check.intervalSeconds,
    results,
    incidents: incidents.map((i) => ({ id: i.id, startedAt: i.startedAt, endedAt: i.endedAt, notified: i.notifiedAt !== null, message: i.message, ticketNumber: i.ticket && !i.ticket.deletedAt ? i.ticket.number : null })),
    daily: daily.map((d) => ({ day: utcDay(d.day), okCount: d.okCount, failCount: d.failCount, unknownCount: d.unknownCount, availability: availabilityPercent([d]) })),
  };
}
export type MonitorCheckDetail = Awaited<ReturnType<typeof getMonitorCheck>>;
