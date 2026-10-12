import type { Prisma } from "@/generated/prisma/client";
import { businessDay, dayToDate } from "@/lib/dates";

/** Ein Vertrag ist nutzbar, wenn er aktiv ist und der Stichtag innerhalb seiner Laufzeit liegt. */
export function isContractCurrent(contract: { status: string; validFrom: Date; validTo: Date | null }, at: Date = new Date()): boolean {
  const today = dayToDate(businessDay(at));
  return contract.status === "ACTIVE" && contract.validFrom <= today && (contract.validTo === null || contract.validTo >= today);
}

/** Prisma-Bedingung für nutzbare Verträge (aktiv und innerhalb der Laufzeit). */
export function currentContractWhere(at: Date = new Date()): Prisma.SupportContractWhereInput {
  const today = dayToDate(businessDay(at));
  return { status: "ACTIVE", validFrom: { lte: today }, OR: [{ validTo: null }, { validTo: { gte: today } }] };
}
