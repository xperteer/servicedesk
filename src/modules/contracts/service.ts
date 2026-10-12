import type { z } from "zod";
import type { Ctx } from "@/lib/context";
import { inTransaction, prisma } from "@/lib/db";
import { NotFoundError, ValidationError } from "@/lib/errors";
import { audit, diffFields } from "@/modules/audit/audit";
import { assertCan, assertOrgAccess } from "@/modules/auth/permissions";
import type { contractSchema } from "@/modules/organizations/schemas";

type ContractData = z.output<typeof contractSchema>;

const FIELDS = ["name", "contractNumber", "status", "validFrom", "validTo", "slaPolicyId", "hourlyRateCents", "includedMinutes", "quotaPeriod", "roundingMode", "roundingIncrementMinutes", "minimumMinutes", "isDefault", "notes"] as const;

const day = (iso: string) => new Date(`${iso}T00:00:00.000Z`);

function toRow(input: ContractData) {
  const { rates: _rates, validFrom, validTo, ...rest } = input;
  return { ...rest, validFrom: day(validFrom), validTo: validTo ? day(validTo) : null };
}

async function assertReferences(db: Parameters<Parameters<typeof inTransaction>[1]>[0], input: ContractData) {
  if (input.slaPolicyId && !(await db.slaPolicy.findUnique({ where: { id: input.slaPolicyId } }))) {
    throw new ValidationError("Die gewählte SLA-Richtlinie existiert nicht.");
  }
  if (input.rates.length) {
    const ids = [...new Set(input.rates.map((r) => r.serviceTypeId))];
    if (ids.length !== input.rates.length) throw new ValidationError("Jede Leistungsart darf nur einen Satz haben.");
    if ((await db.serviceType.count({ where: { id: { in: ids } } })) !== ids.length) throw new ValidationError("Unbekannte Leistungsart in den Sätzen.");
  }
  if (input.isDefault && input.status !== "ACTIVE") throw new ValidationError("Nur ein aktiver Vertrag kann Standardvertrag sein.");
}

export async function createContract(ctx: Ctx, organizationId: string, input: ContractData) {
  assertCan(ctx, "contract.write");
  assertOrgAccess(ctx, organizationId, "Kunde");
  return inTransaction(prisma, async (tx) => {
    if (!(await tx.organization.findUnique({ where: { id: organizationId }, select: { id: true } }))) throw new NotFoundError("Kunde");
    await assertReferences(tx, input);
    if (input.isDefault) await tx.supportContract.updateMany({ where: { organizationId, isDefault: true }, data: { isDefault: false } });
    const contract = await tx.supportContract.create({ data: { ...toRow(input), organizationId, rates: { create: input.rates } } });
    await audit(tx, ctx, { action: "contract.create", entityType: "contract", entityId: contract.id, organizationId, metadata: { name: contract.name } });
    return { id: contract.id };
  });
}

export async function updateContract(ctx: Ctx, contractId: string, input: ContractData) {
  assertCan(ctx, "contract.write");
  return inTransaction(prisma, async (tx) => {
    const before = await tx.supportContract.findUnique({ where: { id: contractId } });
    if (!before) throw new NotFoundError("Supportvertrag");
    assertOrgAccess(ctx, before.organizationId, "Supportvertrag");
    await assertReferences(tx, input);
    if (input.isDefault) {
      await tx.supportContract.updateMany({ where: { organizationId: before.organizationId, isDefault: true, id: { not: contractId } }, data: { isDefault: false } });
    }
    const row = toRow(input);
    await tx.contractRate.deleteMany({ where: { contractId } });
    await tx.supportContract.update({ where: { id: contractId }, data: { ...row, rates: { create: input.rates } } });
    await audit(tx, ctx, { action: "contract.update", entityType: "contract", entityId: contractId, organizationId: before.organizationId, changes: diffFields(before, row, FIELDS) });
    return { id: contractId };
  });
}
