import { Prisma } from "@/generated/prisma/client";
import type { QuotaPeriod } from "@/generated/prisma/enums";
import { workerCtx } from "@/lib/context";
import { inTransaction, prisma, type Db } from "@/lib/db";
import { ACTIVE_STATUSES } from "@/lib/labels";
import { logger } from "@/lib/logger";
import { audit } from "@/modules/audit/audit";
import { currentContractWhere } from "@/modules/contracts/validity";
import { notify } from "@/modules/notifications/service";
import { quotaPeriodRange } from "./quota";

/**
 * Kontingent-Warnung (docs/AUSWERTUNG.md, Abschnitt „Kontingente“): Verbrauch der Supportkontingente in der laufenden
 * Periode und die Benachrichtigung bei 80 % und 100 % – je Vertrag, Periode und Schwelle genau einmal.
 *
 * Verbrauch wie im Abrechnungsexport (`time/service.ts`, Kontingent im Export): alle abrechenbaren Buchungen des Vertrags
 * mit Leistungsdatum in der Periode, gezählt in abzurechnenden Minuten – auch noch nicht freigegebene.
 */

export const QUOTA_THRESHOLDS = [80, 100] as const;
export type QuotaThreshold = (typeof QUOTA_THRESHOLDS)[number];

/** Erreichte Schwellen (aufsteigend) bei `used` von `included` Minuten. Ohne enthaltene Minuten: keine. */
export function reachedThresholds(usedMinutes: number, includedMinutes: number): QuotaThreshold[] {
  if (includedMinutes <= 0) return [];
  return QUOTA_THRESHOLDS.filter((t) => usedMinutes * 100 >= includedMinutes * t);
}

type QuotaContract = { id: string; organizationId: string; name: string; includedMinutes: number | null; quotaPeriod: QuotaPeriod; validFrom: Date; validTo: Date | null };

export type QuotaUsageRow = {
  contractId: string;
  organizationId: string;
  contractName: string;
  includedMinutes: number;
  usedMinutes: number;
  /** Erster und letzter Tag der Periode (JJJJ-MM-TT); `periodEnd` null bei „gesamte Laufzeit“ ohne Ende. */
  periodStart: string;
  periodEnd: string | null;
  quotaPeriod: QuotaPeriod;
};

const dayOf = (d: Date) => d.toISOString().slice(0, 10);

/** Verbrauch mehrerer Verträge in ihrer jeweils laufenden Periode – eine Abfrage für alle. */
export async function quotaUsages(db: Db, contracts: QuotaContract[], now: Date = new Date()): Promise<QuotaUsageRow[]> {
  const items = contracts.flatMap((c) => {
    const range = c.includedMinutes != null ? quotaPeriodRange(c.quotaPeriod, now, c) : null;
    return range ? [{ c, start: dayOf(range.start), end: dayOf(range.end) }] : [];
  });
  if (items.length === 0) return [];
  const rows = await db.$queryRaw<{ id: string; used: bigint | null }[]>(Prisma.sql`
    SELECT x.id, sum(te."billableMinutes") AS used
      FROM unnest(${items.map((i) => i.c.id)}::text[], ${items.map((i) => i.start)}::text[], ${items.map((i) => i.end)}::text[]) AS x(id, s, e)
      LEFT JOIN "TimeEntry" te ON te."contractId" = x.id AND te."billable" AND te."workDate" >= x.s::date AND te."workDate" < x.e::date
     GROUP BY x.id`);
  const used = new Map(rows.map((r) => [r.id, Number(r.used ?? 0)]));
  return items.map(({ c, start, end }) => ({
    contractId: c.id,
    organizationId: c.organizationId,
    contractName: c.name,
    includedMinutes: c.includedMinutes!,
    usedMinutes: used.get(c.id) ?? 0,
    periodStart: start,
    // Das Ende ist ausschließlich; „ohne Ende“ (gesamte Laufzeit unbefristet) liegt im Jahr 9999.
    periodEnd: end.startsWith("9999") ? null : dayOf(new Date(Date.parse(`${end}T00:00:00Z`) - 86_400_000)),
    quotaPeriod: c.quotaPeriod,
  }));
}

/** Laufende Verträge mit Kontingent (optional nur bestimmter Kunden). */
export async function contractsWithQuota(db: Db, organizationIds: string[] | null, now: Date = new Date()) {
  return db.supportContract.findMany({
    where: { ...currentContractWhere(now), includedMinutes: { gt: 0 }, quotaPeriod: { not: "NONE" }, ...(organizationIds ? { organizationId: { in: organizationIds } } : {}) },
    select: { id: true, organizationId: true, name: true, includedMinutes: true, quotaPeriod: true, validFrom: true, validTo: true, organization: { select: { name: true, isActive: true } } },
  });
}

/** Empfänger: aktive Administratoren und die Bearbeiter offener Tickets dieses Vertrags (mit Zugriff auf den Kunden). */
async function quotaRecipients(db: Db, contractId: string, organizationId: string): Promise<string[]> {
  // Nacheinander: `db` ist meist eine Transaktion (eine Verbindung).
  const admins = await db.user.findMany({ where: { role: "ADMIN", isActive: true }, select: { id: true } });
  const assignees = await db.user.findMany({
    where: {
      isActive: true,
      assignedTickets: { some: { contractId, deletedAt: null, status: { in: ACTIVE_STATUSES } } },
      OR: [{ role: "ADMIN" }, { restrictedToOrganizations: false }, { organizationAccess: { some: { organizationId } } }],
    },
    select: { id: true },
  });
  return [...new Set([...admins, ...assignees].map((u) => u.id))];
}

const PERIOD_TEXT: Record<QuotaPeriod, string> = { NONE: "", MONTH: "in diesem Monat", QUARTER: "in diesem Quartal", YEAR: "in diesem Jahr", TOTAL: "über die Vertragslaufzeit" };

function hours(minutes: number): string {
  const h = minutes / 60;
  return `${Number.isInteger(h) ? h : h.toFixed(1).replace(".", ",")} h`;
}

/**
 * Job `quota.alerts`: Für jeden laufenden Vertrag mit Kontingent die erreichten Schwellen festhalten (`QuotaAlert`,
 * eindeutig je Vertrag, Periode und Schwelle) und für neu erreichte benachrichtigen. Werden 80 % und 100 % im selben
 * Lauf erreicht, geht nur die Meldung „100 %“.
 */
export async function processQuotaAlerts(now: Date = new Date()): Promise<{ alerts: number; notified: number }> {
  const contracts = await contractsWithQuota(prisma, null, now);
  const usages = await quotaUsages(prisma, contracts, now);
  const names = new Map(contracts.map((c) => [c.id, c.organization]));
  const result = { alerts: 0, notified: 0 };
  for (const u of usages) {
    const reached = reachedThresholds(u.usedMinutes, u.includedMinutes);
    if (reached.length === 0 || !names.get(u.contractId)?.isActive) continue;
    try {
      await inTransaction(prisma, async (tx) => {
        const periodStart = new Date(`${u.periodStart}T00:00:00Z`);
        const created = await tx.quotaAlert.createManyAndReturn({
          data: reached.map((threshold) => ({ contractId: u.contractId, organizationId: u.organizationId, periodStart, threshold, usedMinutes: u.usedMinutes, includedMinutes: u.includedMinutes })),
          skipDuplicates: true,
          select: { threshold: true },
        });
        if (created.length === 0) return;
        result.alerts += created.length;
        const threshold = Math.max(...created.map((c) => c.threshold));
        const organization = names.get(u.contractId)!.name;
        const title = threshold >= 100 ? `Kontingent aufgebraucht: ${organization}` : `Kontingent zu ${threshold} % verbraucht: ${organization}`;
        const body = `${u.contractName}: ${hours(u.usedMinutes)} von ${hours(u.includedMinutes)} ${PERIOD_TEXT[u.quotaPeriod]} (${Math.round((u.usedMinutes / u.includedMinutes) * 100)} %).`;
        for (const userId of await quotaRecipients(tx, u.contractId, u.organizationId)) {
          const sent = await notify(tx, { userId, type: "QUOTA_WARNING", title, body, organizationId: u.organizationId, dedupeKey: `quota:${u.contractId}:${u.periodStart}:${threshold}:${userId}` }, now);
          if (sent) result.notified++;
        }
        await audit(tx, workerCtx(), {
          action: "contract.quota_alert",
          entityType: "contract",
          entityId: u.contractId,
          organizationId: u.organizationId,
          metadata: { thresholds: created.map((c) => c.threshold), usedMinutes: u.usedMinutes, includedMinutes: u.includedMinutes, periodStart: u.periodStart },
        });
      });
    } catch (err) {
      logger.error({ err, contractId: u.contractId }, "Kontingent-Warnung konnte nicht verarbeitet werden");
    }
  }
  return result;
}
