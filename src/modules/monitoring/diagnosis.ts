import type { Ctx } from "@/lib/context";
import { prisma } from "@/lib/db";
import { NotFoundError } from "@/lib/errors";
import { audit } from "@/modules/audit/audit";
import { assertCan, assertOrgAccess, orgScopeWhere, requireUser } from "@/modules/auth/permissions";
import { supportFacts } from "./installed-base";
import { INVENTORY_INTERVAL_SECONDS, inventorySchema, type Inventory } from "./schemas";

/**
 * Systemdiagnose je Kunde: was die Agenten über ihren Rechner melden (Betriebssystem, Laufwerke, relevante Dienste,
 * SAP-/SQL-/HANA-Komponenten). Lesen: `customer.read` im Kundenumfang. „Aktualisieren“ fordert beim Agenten eine neue
 * Diagnose an (`ticket.write`) – er liefert sie mit seinem nächsten Kontakt, in der Regel innerhalb einer Minute.
 */

/** Freier Platz unter dieser Grenze wird hervorgehoben. */
const LOW_DISK_PERCENT = 10;

export type DiagnosisFinding = { level: "warning" | "info"; text: string };

/** Auffälligkeiten aus der Diagnose: wenig Platz, automatisch startende Dienste, die nicht laufen. */
export function diagnosisFindings(inv: Inventory): DiagnosisFinding[] {
  const out: DiagnosisFinding[] = [];
  for (const d of inv.disks) {
    if (d.totalMb > 0 && (d.freeMb / d.totalMb) * 100 < LOW_DISK_PERCENT) out.push({ level: "warning", text: `Laufwerk ${d.mount}: nur noch ${Math.round((d.freeMb / d.totalMb) * 100)} % frei` });
  }
  for (const s of inv.services) {
    if (s.startType === "auto" && s.state !== "running") out.push({ level: "warning", text: `Dienst „${s.displayName ?? s.name}“ startet automatisch, läuft aber nicht (${s.state === "stopped" ? "beendet" : s.state})` });
  }
  if (inv.memory && inv.memory.totalMb > 0 && inv.memory.freeMb / inv.memory.totalMb < 0.05) out.push({ level: "warning", text: "Arbeitsspeicher fast vollständig belegt" });
  return out;
}

export async function getOrganizationDiagnosis(ctx: Ctx, organizationId: string, now = new Date()) {
  assertCan(ctx, "customer.read");
  assertOrgAccess(ctx, organizationId, "Kunde");
  const org = await prisma.organization.findUnique({ where: { id: organizationId }, select: { id: true } });
  if (!org) throw new NotFoundError("Kunde");
  const agents = await prisma.monitorAgent.findMany({
    where: { organizationId, enrolledAt: { not: null } },
    select: { id: true, name: true, hostname: true, version: true, os: true, isActive: true, lastSeenAt: true, offlineSince: true, inventory: true, inventoryAt: true, inventoryRequestedAt: true },
    orderBy: { name: "asc" },
  });
  return {
    agents: agents.map((a) => {
      // Gespeicherte Diagnose erneut prüfen – sie stammt vom Agenten.
      const parsed = a.inventory ? inventorySchema.safeParse(a.inventory) : null;
      const inventory = parsed?.success ? parsed.data : null;
      const pending = Boolean(a.inventoryRequestedAt && (!a.inventoryAt || a.inventoryAt < a.inventoryRequestedAt));
      return {
        id: a.id,
        name: a.name,
        hostname: a.hostname,
        agentVersion: a.version,
        status: !a.isActive ? ("disabled" as const) : a.offlineSince ? ("offline" as const) : ("online" as const),
        lastSeenAt: a.lastSeenAt,
        inventoryAt: a.inventoryAt,
        /** Älter als zwei reguläre Abstände: Hinweis „veraltet“. */
        stale: Boolean(a.inventoryAt && now.getTime() - a.inventoryAt.getTime() > 2 * INVENTORY_INTERVAL_SECONDS * 1000),
        pending,
        inventory,
        findings: inventory ? diagnosisFindings(inventory) : [],
        /** Für den Support wichtig: SAP-B1-, SQL-, HANA-Version, Betriebssystem, TeamViewer. */
        facts: inventory ? supportFacts(inventory) : null,
      };
    }),
  };
}
export type OrganizationDiagnosis = Awaited<ReturnType<typeof getOrganizationDiagnosis>>;

export async function requestDiagnosis(ctx: Ctx, agentId: string, now = new Date()) {
  assertCan(ctx, "ticket.write");
  requireUser(ctx);
  const agent = await prisma.monitorAgent.findFirst({ where: { id: agentId, ...orgScopeWhere(ctx) }, select: { id: true, organizationId: true, name: true } });
  if (!agent) throw new NotFoundError("Agent");
  await prisma.monitorAgent.update({ where: { id: agent.id }, data: { inventoryRequestedAt: now } });
  await audit(prisma, ctx, { action: "monitoring.diagnosis_request", entityType: "monitor_agent", entityId: agent.id, organizationId: agent.organizationId, metadata: { name: agent.name } });
  return getOrganizationDiagnosis(ctx, agent.organizationId, now);
}
