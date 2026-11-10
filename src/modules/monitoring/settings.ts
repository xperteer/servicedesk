import type { TicketPriority } from "@/generated/prisma/enums";
import type { Db } from "@/lib/db";

export type MonitorSettingsView = { ticketPriority: TicketPriority; failureThreshold: number; agentAutoUpdate: boolean; updatedAt: Date | null };

/** Vorgaben des Monitorings; ohne gespeicherte Zeile die Standardwerte (Priorität „Hoch“, 3 Fehlschläge in Folge). */
export async function loadMonitorSettings(db: Db): Promise<MonitorSettingsView> {
  const row = await db.monitorSettings.findUnique({ where: { id: "default" } });
  return { ticketPriority: row?.ticketPriority ?? "HIGH", failureThreshold: row?.failureThreshold ?? 3, agentAutoUpdate: row?.agentAutoUpdate ?? true, updatedAt: row?.updatedAt ?? null };
}
