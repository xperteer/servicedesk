import type { Prisma } from "@/generated/prisma/client";
import { prisma } from "@/lib/db";
import { logger } from "@/lib/logger";
import { loadHolidayCalendar, withHolidays } from "@/modules/tickets/holiday-service";
import { businessMinutesBetween, type BusinessHours } from "@/modules/tickets/sla";

/**
 * Geschäftsminuten je Ticket für die Auswertung (Erstreaktions- und Lösungszeit). Berechnet mit derselben Logik wie die
 * SLA-Fristen (`tickets/sla.ts`: Geschäftszeiten, Zeitzone, Feiertage) und am Ticket gespeichert, damit die Auswertung
 * Median und P90 vollständig in SQL bilden kann. Den Bestand und jede Änderung (erste Antwort, Lösung, Wiederöffnen
 * setzt die Lösungszeit zurück) holt der Job `reports.metrics` nach.
 */

export type MetricInput = { createdAt: Date; firstRespondedAt: Date | null; solvedAt: Date | null; slaPausedMinutes: number };

/**
 * Erstreaktion: Geschäftsminuten von der Anlage bis zur ersten öffentlichen Antwort. Lösung: bis zur Lösung, abzüglich
 * der pausierten Geschäftszeit (Warten auf Kunde bzw. Dritte, zurückgestellt) – wie bei der Lösungsfrist. Ohne
 * Richtlinie zählen Kalenderminuten.
 */
export function ticketBusinessMinutes(t: MetricInput, hours: BusinessHours | null): { firstResponse: number | null; resolution: number | null } {
  const between = (from: Date, to: Date) => (to <= from ? 0 : hours ? businessMinutesBetween(from, to, hours) : Math.round((to.getTime() - from.getTime()) / 60_000));
  return {
    firstResponse: t.firstRespondedAt ? between(t.createdAt, t.firstRespondedAt) : null,
    resolution: t.solvedAt ? Math.max(0, between(t.createdAt, t.solvedAt) - t.slaPausedMinutes) : null,
  };
}

const PENDING: Prisma.TicketWhereInput = {
  OR: [
    { firstRespondedAt: { not: null }, firstResponseBusinessMinutes: null },
    { solvedAt: { not: null }, resolutionBusinessMinutes: null },
  ],
};

/** Job `reports.metrics`: fehlende Geschäftsminuten nachtragen (je Lauf höchstens `limit` Tickets). */
export async function processTicketMetrics(limit = 500): Promise<number> {
  const tickets = await prisma.ticket.findMany({
    where: PENDING,
    select: { id: true, createdAt: true, firstRespondedAt: true, solvedAt: true, slaPausedMinutes: true, slaPolicyId: true, firstResponseBusinessMinutes: true, resolutionBusinessMinutes: true },
    orderBy: { createdAt: "asc" },
    take: limit,
  });
  if (tickets.length === 0) return 0;
  const [policies, calendar] = await Promise.all([prisma.slaPolicy.findMany(), loadHolidayCalendar(prisma)]);
  const byId = new Map(policies.map((p) => [p.id, withHolidays(p, calendar)]));
  const fallback = policies.find((p) => p.isDefault);
  let updated = 0;
  for (const t of tickets) {
    const policy = (t.slaPolicyId ? byId.get(t.slaPolicyId) : undefined) ?? (fallback ? byId.get(fallback.id) : undefined) ?? null;
    let minutes: ReturnType<typeof ticketBusinessMinutes>;
    try {
      minutes = ticketBusinessMinutes(t, policy);
    } catch (err) {
      // Ungültige Geschäftszeiten einer Richtlinie: Kalenderminuten statt eines dauerhaft offenen Eintrags.
      logger.warn({ err, ticketId: t.id }, "Geschäftsminuten nicht berechenbar – Kalenderminuten verwendet");
      minutes = ticketBusinessMinutes(t, null);
    }
    // Nur schreiben, wenn sich die Zeitpunkte inzwischen nicht geändert haben (gleichzeitig gelöst oder wieder geöffnet).
    // Direkt in SQL: Eine Kennzahl ist keine Änderung des Tickets – `updatedAt` (Sortierung, „ohne Änderung seit“) bleibt.
    updated += await prisma.$executeRaw`
      UPDATE "Ticket"
         SET "firstResponseBusinessMinutes" = COALESCE("firstResponseBusinessMinutes", ${minutes.firstResponse}::int),
             "resolutionBusinessMinutes" = COALESCE("resolutionBusinessMinutes", ${minutes.resolution}::int)
       WHERE "id" = ${t.id}
         AND "firstRespondedAt" IS NOT DISTINCT FROM ${t.firstRespondedAt}::timestamp
         AND "solvedAt" IS NOT DISTINCT FROM ${t.solvedAt}::timestamp`;
  }
  return updated;
}
