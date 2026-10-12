import type { BillingStatus, TimeEntryStatus } from "@/generated/prisma/enums";
import type { Db } from "@/lib/db";

/** Leitet den Abrechnungsstatus eines Tickets aus seinen Zeitbuchungen ab. */
export function deriveBillingStatus(entries: { billable: boolean; status: TimeEntryStatus }[]): BillingStatus {
  if (entries.length === 0) return "NO_TIME";
  const billable = entries.filter((e) => e.billable);
  if (billable.length === 0) return "NOT_BILLABLE";
  if (billable.some((e) => e.status === "DRAFT")) return "OPEN";
  if (billable.some((e) => e.status === "APPROVED")) return "APPROVED";
  return "EXPORTED";
}

export async function recomputeBillingStatus(db: Db, ticketId: string): Promise<BillingStatus> {
  const entries = await db.timeEntry.findMany({ where: { ticketId }, select: { billable: true, status: true } });
  const billingStatus = deriveBillingStatus(entries);
  // Bewusst per SQL: `updatedAt` bleibt unverändert, damit z. B. ein Abrechnungsexport
  // alte Tickets nicht in der Liste nach oben sortiert.
  await db.$executeRaw`
    UPDATE "Ticket" SET "billingStatus" = ${billingStatus}::"BillingStatus"
    WHERE "id" = ${ticketId} AND "billingStatus" <> ${billingStatus}::"BillingStatus"`;
  return billingStatus;
}
