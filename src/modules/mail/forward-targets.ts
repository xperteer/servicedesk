import type { z } from "zod";
import type { Ctx } from "@/lib/context";
import { prisma } from "@/lib/db";
import { NotFoundError, ValidationError } from "@/lib/errors";
import { audit } from "@/modules/audit/audit";
import { assertCan } from "@/modules/auth/permissions";
import { mailConfig } from "./mailbox";
import type { forwardTargetSchema, updateForwardTargetSchema } from "./schemas";

/**
 * Weiterleitungsziele: gespeicherte Empfänger für Weiterleitungen an Dritte (z. B. „SAP Support“ → Adresse).
 * Pflege nur durch Administratoren (Verwaltung → E-Mail), Auswahl im Weiterleitungs-Editor für alle mit Lesezugriff.
 */

function assertUsableAddress(address: string): void {
  if (address === mailConfig()?.mailbox) throw new ValidationError("Das Support-Postfach selbst kann kein Weiterleitungsziel sein.");
}

/** Aktive Ziele für den Weiterleitungs-Editor. */
export async function listActiveForwardTargets(ctx: Ctx) {
  assertCan(ctx, "ticket.read");
  return prisma.forwardTarget.findMany({ where: { isActive: true }, orderBy: [{ sortOrder: "asc" }, { name: "asc" }], select: { id: true, name: true, address: true, description: true } });
}
export type ForwardTargetOption = Awaited<ReturnType<typeof listActiveForwardTargets>>[number];

export async function listForwardTargets(ctx: Ctx) {
  assertCan(ctx, "mail.manage");
  return prisma.forwardTarget.findMany({
    orderBy: [{ sortOrder: "asc" }, { name: "asc" }],
    select: { id: true, name: true, address: true, description: true, isActive: true, sortOrder: true, createdAt: true, updatedAt: true, createdBy: { select: { id: true, name: true } } },
  });
}
export type ForwardTargetItem = Awaited<ReturnType<typeof listForwardTargets>>[number];

export async function createForwardTarget(ctx: Ctx, input: z.output<typeof forwardTargetSchema>) {
  assertCan(ctx, "mail.manage");
  assertUsableAddress(input.address);
  const target = await prisma.forwardTarget.create({ data: { ...input, createdById: ctx.user?.id ?? null } });
  await audit(prisma, ctx, { action: "forward_target.create", entityType: "forward_target", entityId: target.id, metadata: { name: target.name, address: target.address } });
  return { id: target.id };
}

export async function updateForwardTarget(ctx: Ctx, id: string, patch: z.output<typeof updateForwardTargetSchema>) {
  assertCan(ctx, "mail.manage");
  const before = await prisma.forwardTarget.findUnique({ where: { id } });
  if (!before) throw new NotFoundError("Weiterleitungsziel");
  if (patch.address !== undefined) assertUsableAddress(patch.address);
  await prisma.forwardTarget.update({ where: { id }, data: patch });
  const changes = Object.fromEntries(
    Object.entries(patch)
      .filter(([key, value]) => before[key as keyof typeof before] !== value)
      .map(([key, value]) => [key, { from: before[key as keyof typeof before] as unknown, to: value as unknown }]),
  );
  if (Object.keys(changes).length) {
    await audit(prisma, ctx, { action: "forward_target.update", entityType: "forward_target", entityId: id, changes, metadata: { name: patch.name ?? before.name } });
  }
  return { id };
}

export async function deleteForwardTarget(ctx: Ctx, id: string) {
  assertCan(ctx, "mail.manage");
  const target = await prisma.forwardTarget.findUnique({ where: { id }, select: { name: true, address: true } });
  if (!target) throw new NotFoundError("Weiterleitungsziel");
  // Bereits gesendete Weiterleitungen behalten ihre Empfänger; nur der gespeicherte Eintrag entfällt.
  await prisma.forwardTarget.delete({ where: { id } });
  await audit(prisma, ctx, { action: "forward_target.delete", entityType: "forward_target", entityId: id, metadata: { name: target.name, address: target.address } });
}
