import { DateTime } from "luxon";
import type { QuotaPeriod } from "@/generated/prisma/enums";
import type { Db } from "@/lib/db";

const ZONE = "Europe/Berlin";

/** Abrechnungsperiode eines Kontingents als Kalendertage [start, end) – in UTC-Mitternacht wie `workDate`. */
export function quotaPeriodRange(period: QuotaPeriod, at: Date, contract: { validFrom: Date; validTo: Date | null }): { start: Date; end: Date } | null {
  if (period === "NONE") return null;
  const local = DateTime.fromJSDate(at, { zone: ZONE });
  const utcDay = (d: DateTime) => new Date(Date.UTC(d.year, d.month - 1, d.day));
  if (period === "TOTAL") {
    const end = contract.validTo ? new Date(contract.validTo.getTime() + 86_400_000) : new Date(Date.UTC(9999, 0, 1));
    return { start: contract.validFrom, end };
  }
  const unit = period === "MONTH" ? "month" : period === "QUARTER" ? "quarter" : "year";
  const start = local.startOf(unit);
  return { start: utcDay(start), end: utcDay(start.plus({ [unit]: 1 })) };
}

export type ContractUsage = {
  includedMinutes: number | null;
  usedMinutes: number;
  remainingMinutes: number | null;
  periodStart: Date | null;
  periodEnd: Date | null;
};

/** Verbrauch des Supportkontingents in der aktuellen Periode (abrechenbare Minuten aller Buchungen). */
export async function contractUsage(
  db: Db,
  contract: { id: string; includedMinutes: number | null; quotaPeriod: QuotaPeriod; validFrom: Date; validTo: Date | null },
  at: Date = new Date(),
): Promise<ContractUsage> {
  const range = contract.includedMinutes != null ? quotaPeriodRange(contract.quotaPeriod, at, contract) : null;
  if (!range) return { includedMinutes: null, usedMinutes: 0, remainingMinutes: null, periodStart: null, periodEnd: null };
  const sum = await db.timeEntry.aggregate({
    where: { contractId: contract.id, billable: true, workDate: { gte: range.start, lt: range.end } },
    _sum: { billableMinutes: true },
  });
  const usedMinutes = sum._sum.billableMinutes ?? 0;
  return {
    includedMinutes: contract.includedMinutes,
    usedMinutes,
    remainingMinutes: (contract.includedMinutes ?? 0) - usedMinutes,
    periodStart: range.start,
    periodEnd: range.end,
  };
}
