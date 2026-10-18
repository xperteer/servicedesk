import type { MonitorState } from "@/generated/prisma/enums";
import { workerCtx } from "@/lib/context";
import { BUSINESS_ZONE } from "@/lib/dates";
import { prisma, withAdvisoryLock } from "@/lib/db";
import { logger } from "@/lib/logger";
import { audit } from "@/modules/audit/audit";
import { notify, usersWithOrganizationAccess } from "@/modules/notifications/service";
import { addSystemNote, createTicket } from "@/modules/tickets/service";
import { CHECK_TYPE_LABEL, describeTarget } from "./schemas";
import { loadMonitorSettings } from "./settings";
import { formatOutage, inMaintenance, isAgentOffline, isCheckStale, planIncident, RESULT_RETENTION_DAYS, type MaintenanceWindow } from "./state";

/**
 * Auswertung im Worker (Job `monitoring.evaluate`, jede Minute, unter einer Datenbanksperre):
 *  1. Agenten ohne Lebenszeichen gelten als offline – ihre Prüfungen werden UNKNOWN.
 *  2. Ausgeschaltete Prüfungen und Prüfungen gesperrter Agenten ruhen (PAUSED); Prüfungen ohne aktuelles Ergebnis werden UNKNOWN.
 *  3. Ausfälle (MonitorIncident) abgleichen: öffnen, Ticket und Benachrichtigung (außerhalb von Wartungsfenstern),
 *     schließen mit internem Vermerk „wieder erreichbar nach …“ im Ticket. Das Ticket bleibt offen.
 * Jeder Schritt ist idempotent; eine Prüfung hat höchstens einen offenen Ausfall (eindeutiger Index in der Datenbank).
 */

const dateTime = new Intl.DateTimeFormat("de-DE", { day: "2-digit", month: "2-digit", year: "numeric", hour: "2-digit", minute: "2-digit", timeZone: BUSINESS_ZONE });
const formatAt = (d: Date) => `${dateTime.format(d).replace(",", "")} Uhr`;
const escapeHtml = (text: string) => text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

export type EvaluationCounts = { agentsOffline: number; agentsOnline: number; paused: number; stale: number; opened: number; tickets: number; closed: number };

export async function evaluateMonitoring(now = new Date()): Promise<Partial<EvaluationCounts>> {
  const run = await withAdvisoryLock("monitoring.evaluate", () => runEvaluation(now));
  return run.acquired ? run.result : {};
}

async function setChecksState(where: { id: { in: string[] } }, state: MonitorState, now: Date, message?: string) {
  if (where.id.in.length === 0) return 0;
  const result = await prisma.monitorCheck.updateMany({
    where: { ...where, state: { not: state } },
    data: { state, stateSince: now, consecutiveFailures: 0, ...(message !== undefined ? { lastMessage: message } : {}) },
  });
  return result.count;
}

export async function runEvaluation(now = new Date()): Promise<EvaluationCounts> {
  const counts: EvaluationCounts = { agentsOffline: 0, agentsOnline: 0, paused: 0, stale: 0, opened: 0, tickets: 0, closed: 0 };
  const settings = await loadMonitorSettings(prisma);

  // ── 1. und 2.: Agenten und Zustände ──
  const agents = await prisma.monitorAgent.findMany({
    select: { id: true, organizationId: true, isActive: true, lastSeenAt: true, offlineSince: true, checks: { select: { id: true, enabled: true, state: true, intervalSeconds: true, lastResultAt: true } } },
  });
  for (const agent of agents) {
    const disabled = agent.checks.filter((c) => !agent.isActive || !c.enabled).map((c) => c.id);
    counts.paused += await setChecksState({ id: { in: disabled } }, "PAUSED", now);
    const running = agent.checks.filter((c) => agent.isActive && c.enabled);
    // Wieder eingeschaltet: unbekannt bis zum nächsten Ergebnis.
    await setChecksState({ id: { in: running.filter((c) => c.state === "PAUSED").map((c) => c.id) } }, "UNKNOWN", now, "Wartet auf das nächste Ergebnis");
    if (!agent.isActive) {
      if (agent.offlineSince) await prisma.monitorAgent.update({ where: { id: agent.id }, data: { offlineSince: null } });
      continue;
    }
    const offline = isAgentOffline(agent.lastSeenAt, now);
    if (offline) {
      if (!agent.offlineSince) {
        await prisma.monitorAgent.updateMany({ where: { id: agent.id, offlineSince: null }, data: { offlineSince: agent.lastSeenAt ?? now } });
        counts.agentsOffline++;
      }
      await setChecksState({ id: { in: running.map((c) => c.id) } }, "UNKNOWN", now, "Agent offline – kein Lebenszeichen");
    } else {
      if (agent.offlineSince) {
        await prisma.monitorAgent.update({ where: { id: agent.id }, data: { offlineSince: null } });
        counts.agentsOnline++;
      }
      const stale = running.filter((c) => (c.state === "UP" || c.state === "DOWN") && isCheckStale(c.lastResultAt, c.intervalSeconds, now)).map((c) => c.id);
      counts.stale += await setChecksState({ id: { in: stale } }, "UNKNOWN", now, "Keine aktuellen Ergebnisse vom Agenten");
    }
  }

  // ── 3.: Ausfälle ──
  const windows: MaintenanceWindow[] = await prisma.monitorMaintenance.findMany({
    where: { startsAt: { lte: now }, endsAt: { gt: now } },
    select: { organizationId: true, checkId: true, startsAt: true, endsAt: true },
  });

  const checks = await prisma.monitorCheck.findMany({
    where: { OR: [{ state: "DOWN" }, { incidents: { some: { endedAt: null, kind: "CHECK" } } }] },
    include: {
      organization: { select: { id: true, name: true, isActive: true } },
      agent: { select: { id: true, name: true, hostname: true } },
      incidents: { where: { endedAt: null, kind: "CHECK" }, take: 1 },
    },
  });
  for (const check of checks) {
    const open = check.incidents[0] ?? null;
    const steps = planIncident({
      failing: check.state === "DOWN",
      resolved: check.state === "UP" || check.state === "PAUSED",
      open: open ? { notified: open.notifiedAt !== null } : null,
      maintenance: inMaintenance(windows, { organizationId: check.organizationId, checkId: check.id }, now),
    });
    try {
      let incident = open;
      if (steps.includes("open")) {
        incident = await prisma.monitorIncident.create({
          data: { organizationId: check.organizationId, kind: "CHECK", checkId: check.id, agentId: check.agentId, title: check.name, message: check.lastMessage, startedAt: check.stateSince },
        });
        await audit(prisma, workerCtx(), { action: "monitoring.incident_open", entityType: "monitor_check", entityId: check.id, organizationId: check.organizationId, metadata: { name: check.name, incidentId: incident.id, message: check.lastMessage } });
        counts.opened++;
      }
      if (steps.includes("notify") && incident) {
        const target = `${CHECK_TYPE_LABEL[check.type]} ${describeTarget(check.type, check.params)}`;
        const created = await notifyIncident(incident.id, {
          organization: check.organization,
          subject: `Monitoring: „${check.name}“ bei ${check.organization.name} gestört`,
          lines: [
            `Die Prüfung „${check.name}“ (${target}) meldet seit ${formatAt(incident.startedAt)} eine Störung.`,
            `Letzte Meldung: ${check.lastMessage ?? "–"}`,
            `Agent: ${check.agent.name}${check.agent.hostname ? ` (${check.agent.hostname})` : ""}`,
          ],
          title: `Störung: ${check.name}`,
          body: `${check.organization.name} – ${check.lastMessage ?? "nicht erreichbar"}`,
          priority: settings.ticketPriority,
          now,
        });
        if (created) counts.tickets++;
      }
      if (steps.includes("close") && incident) {
        const reason = check.state === "PAUSED" ? "paused" : "recovered";
        await closeIncident(incident.id, { organization: check.organization, name: check.name, reason, now });
        counts.closed++;
      }
    } catch (err) {
      logger.error({ err, checkId: check.id }, "Monitoring: Ausfall konnte nicht verarbeitet werden");
    }
  }

  // Agent offline: ein Ausfall je Agent.
  const agentRows = await prisma.monitorAgent.findMany({
    where: { OR: [{ offlineSince: { not: null }, isActive: true }, { incidents: { some: { endedAt: null, kind: "AGENT_OFFLINE" } } }] },
    include: { organization: { select: { id: true, name: true, isActive: true } }, incidents: { where: { endedAt: null, kind: "AGENT_OFFLINE" }, take: 1 }, _count: { select: { checks: true } } },
  });
  for (const agent of agentRows) {
    const open = agent.incidents[0] ?? null;
    const offline = agent.isActive && agent.offlineSince !== null;
    const steps = planIncident({
      failing: offline,
      resolved: !offline,
      open: open ? { notified: open.notifiedAt !== null } : null,
      maintenance: inMaintenance(windows, { organizationId: agent.organizationId, checkId: null }, now),
    });
    try {
      let incident = open;
      if (steps.includes("open")) {
        incident = await prisma.monitorIncident.create({
          data: { organizationId: agent.organizationId, kind: "AGENT_OFFLINE", agentId: agent.id, title: agent.name, message: "Kein Lebenszeichen", startedAt: agent.offlineSince ?? now },
        });
        await audit(prisma, workerCtx(), { action: "monitoring.agent_offline", entityType: "monitor_agent", entityId: agent.id, organizationId: agent.organizationId, metadata: { name: agent.name, incidentId: incident.id } });
        counts.opened++;
      }
      if (steps.includes("notify") && incident) {
        const created = await notifyIncident(incident.id, {
          organization: agent.organization,
          subject: `Monitoring: Agent „${agent.name}“ bei ${agent.organization.name} offline`,
          lines: [
            `Der Monitoring-Agent „${agent.name}“${agent.hostname ? ` auf ${agent.hostname}` : ""} meldet sich seit ${formatAt(incident.startedAt)} nicht mehr.`,
            `Mögliche Ursachen: Stromausfall, Internetausfall oder Firewall beim Kunden, Rechner aus, Dienst des Agenten beendet. ${agent._count.checks} Prüfung(en) dieses Agenten sind bis zur Rückkehr „unbekannt“.`,
          ],
          title: `Agent offline: ${agent.name}`,
          body: `${agent.organization.name} – kein Lebenszeichen seit ${formatAt(incident.startedAt)}`,
          priority: settings.ticketPriority,
          now,
        });
        if (created) counts.tickets++;
      }
      if (steps.includes("close") && incident) {
        await closeIncident(incident.id, { organization: agent.organization, name: `Agent ${agent.name}`, reason: agent.isActive ? "recovered" : "paused", now });
        counts.closed++;
      }
    } catch (err) {
      logger.error({ err, agentId: agent.id }, "Monitoring: Ausfall eines Agenten konnte nicht verarbeitet werden");
    }
  }

  // Ausfälle, deren Prüfung bzw. Agent inzwischen entfernt wurde: ohne Vermerk schließen.
  await prisma.monitorIncident.updateMany({ where: { endedAt: null, OR: [{ kind: "CHECK", checkId: null }, { kind: "AGENT_OFFLINE", agentId: null }] }, data: { endedAt: now } });

  return counts;
}

/**
 * Ticket und Benachrichtigungen zu einem Ausfall – in einer Transaktion, genau einmal (`notifiedAt`).
 * Das Ticket ist rein intern: Kanal MONITORING, erste Nachricht als interne Systemnotiz, kein Ansprechpartner,
 * keine E-Mail (weder Eingangsbestätigung noch Versand – beides entsteht nur im E-Mail-Eingang bzw. durch einen Mitarbeiter).
 */
async function notifyIncident(
  incidentId: string,
  input: { organization: { id: string; name: string; isActive: boolean }; subject: string; lines: string[]; title: string; body: string; priority: "LOW" | "NORMAL" | "HIGH" | "URGENT"; now: Date },
): Promise<boolean> {
  return prisma.$transaction(
    async (tx) => {
      const claimed = await tx.monitorIncident.updateMany({ where: { id: incidentId, notifiedAt: null, endedAt: null }, data: { notifiedAt: input.now } });
      if (claimed.count === 0) return false;
      let ticketId: string | null = null;
      if (input.organization.isActive) {
        const html = [
          ...input.lines.map((line) => `<p>${escapeHtml(line)}</p>`),
          "<p><em>Automatisch vom Monitoring angelegt. Bei Wiederherstellung folgt hier ein Vermerk; das Ticket bleibt offen, bis es jemand schließt.</em></p>",
        ].join("");
        const ticket = await createTicket(
          workerCtx(),
          { subject: input.subject.slice(0, 250), descriptionHtml: html, organizationId: input.organization.id, priority: input.priority, channel: "MONITORING", tags: ["monitoring"] },
          input.now,
          { db: tx, internalSource: true },
        );
        ticketId = ticket.id;
        await tx.monitorIncident.update({ where: { id: incidentId }, data: { ticketId } });
      }
      for (const userId of await usersWithOrganizationAccess(tx, input.organization.id)) {
        await notify(tx, { userId, type: "MONITOR_DOWN", title: input.title, body: input.body, ticketId, dedupeKey: `monitor:down:${incidentId}:${userId}` });
      }
      return ticketId !== null;
    },
    { timeout: 20_000 },
  );
}

/** Ausfall beenden: interner Vermerk im Ticket (falls vorhanden und nicht im Papierkorb), Benachrichtigung, Audit. */
async function closeIncident(incidentId: string, input: { organization: { id: string; name: string }; name: string; reason: "recovered" | "paused"; now: Date }): Promise<void> {
  await prisma.$transaction(
    async (tx) => {
      const incident = await tx.monitorIncident.findUnique({ where: { id: incidentId }, include: { ticket: { select: { id: true, subject: true, organizationId: true, deletedAt: true } } } });
      if (!incident || incident.endedAt) return;
      await tx.monitorIncident.update({ where: { id: incidentId }, data: { endedAt: input.now } });
      const duration = formatOutage(input.now.getTime() - incident.startedAt.getTime());
      const text =
        input.reason === "recovered"
          ? `Monitoring: „${input.name}“ ist wieder erreichbar – nach ${duration} (Ausfall seit ${formatAt(incident.startedAt)}, behoben ${formatAt(input.now)}).`
          : `Monitoring: „${input.name}“ wurde ausgeschaltet; der Ausfall wird nicht weiter verfolgt (Dauer bis dahin ${duration}).`;
      const ticket = incident.ticket;
      if (ticket && !ticket.deletedAt) await addSystemNote(tx, ticket, text, input.now);
      if (incident.notifiedAt && input.reason === "recovered") {
        for (const userId of await usersWithOrganizationAccess(tx, input.organization.id)) {
          await notify(tx, {
            userId,
            type: "MONITOR_UP",
            title: `Wieder erreichbar: ${input.name}`,
            body: `${input.organization.name} – nach ${duration}`,
            ticketId: ticket && !ticket.deletedAt ? ticket.id : null,
            dedupeKey: `monitor:up:${incidentId}:${userId}`,
          });
        }
      }
      await audit(tx, workerCtx(), {
        action: "monitoring.incident_close",
        entityType: incident.kind === "CHECK" ? "monitor_check" : "monitor_agent",
        entityId: (incident.kind === "CHECK" ? incident.checkId : incident.agentId) ?? incident.id,
        organizationId: incident.organizationId,
        ticketId: ticket?.id ?? null,
        metadata: { name: input.name, incidentId, reason: input.reason, durationMs: input.now.getTime() - incident.startedAt.getTime() },
      });
    },
    { timeout: 20_000 },
  );
}

/** Aufräumen (stündlich): Einzelergebnisse nach 30 Tagen, abgelaufene Wartungsfenster nach 90 Tagen. Die Tagesverfügbarkeit bleibt. */
export async function cleanupMonitoring(now = new Date()): Promise<{ results: number; maintenance: number }> {
  const cutoff = new Date(now.getTime() - RESULT_RETENTION_DAYS * 86_400_000);
  let results = 0;
  // In Teilen löschen, damit eine große Tabelle keine lange Sperre erzeugt.
  for (;;) {
    const deleted = await prisma.$executeRaw`DELETE FROM "MonitorResult" WHERE "id" IN (SELECT "id" FROM "MonitorResult" WHERE "at" < ${cutoff} LIMIT 20000)`;
    results += deleted;
    if (deleted < 20_000) break;
  }
  const maintenance = await prisma.monitorMaintenance.deleteMany({ where: { endsAt: { lt: new Date(now.getTime() - 90 * 86_400_000) } } });
  return { results, maintenance: maintenance.count };
}
