import type { z } from "zod";
import type { Ctx } from "@/lib/context";
import { prisma } from "@/lib/db";
import { NotFoundError, ValidationError } from "@/lib/errors";
import { audit } from "@/modules/audit/audit";
import { assertCan, assertOrgAccess, requireUser } from "@/modules/auth/permissions";
import type { updateVaultLinkSchema, vaultLinkSchema } from "./schemas";

/**
 * Kundensteckbrief: Verweise auf Zugangsdaten in Keeper. Lesen: `customer.read`, pflegen: `customer.write`, jeweils
 * im Kundenumfang. Das Öffnen eines Verweises wird protokolliert („wer hat wann die Zugangsdaten von … geöffnet“);
 * das eigentliche Passwort sieht der ServiceDesk nie.
 */

const MAX_LINKS = 30;

export async function listVaultLinks(ctx: Ctx, organizationId: string) {
  assertCan(ctx, "customer.read");
  assertOrgAccess(ctx, organizationId, "Kunde");
  const links = await prisma.organizationVaultLink.findMany({ where: { organizationId }, orderBy: [{ position: "asc" }, { createdAt: "asc" }], select: { id: true, label: true, url: true, position: true } });
  return { links };
}
export type VaultLinkList = Awaited<ReturnType<typeof listVaultLinks>>;

async function loadLink(ctx: Ctx, organizationId: string, id: string) {
  assertOrgAccess(ctx, organizationId, "Kunde");
  const link = await prisma.organizationVaultLink.findFirst({ where: { id, organizationId } });
  if (!link) throw new NotFoundError("Verweis");
  return link;
}

export async function createVaultLink(ctx: Ctx, organizationId: string, input: z.output<typeof vaultLinkSchema>) {
  assertCan(ctx, "customer.write");
  const user = requireUser(ctx);
  assertOrgAccess(ctx, organizationId, "Kunde");
  const org = await prisma.organization.findUnique({ where: { id: organizationId }, select: { id: true } });
  if (!org) throw new NotFoundError("Kunde");
  const count = await prisma.organizationVaultLink.count({ where: { organizationId } });
  if (count >= MAX_LINKS) throw new ValidationError(`Höchstens ${MAX_LINKS} Verweise je Kunde.`);
  const link = await prisma.organizationVaultLink.create({ data: { organizationId, label: input.label, url: input.url, position: count, createdById: user.id } });
  await audit(prisma, ctx, { action: "vault_link.create", entityType: "organization", entityId: organizationId, organizationId, metadata: { label: link.label } });
  return listVaultLinks(ctx, organizationId);
}

export async function updateVaultLink(ctx: Ctx, organizationId: string, id: string, patch: z.output<typeof updateVaultLinkSchema>) {
  assertCan(ctx, "customer.write");
  const before = await loadLink(ctx, organizationId, id);
  await prisma.organizationVaultLink.update({ where: { id }, data: patch });
  await audit(prisma, ctx, { action: "vault_link.update", entityType: "organization", entityId: organizationId, organizationId, metadata: { label: patch.label ?? before.label, urlChanged: patch.url !== undefined && patch.url !== before.url } });
  return listVaultLinks(ctx, organizationId);
}

export async function deleteVaultLink(ctx: Ctx, organizationId: string, id: string) {
  assertCan(ctx, "customer.write");
  const link = await loadLink(ctx, organizationId, id);
  await prisma.organizationVaultLink.delete({ where: { id } });
  await audit(prisma, ctx, { action: "vault_link.delete", entityType: "organization", entityId: organizationId, organizationId, metadata: { label: link.label } });
  return listVaultLinks(ctx, organizationId);
}

/** Protokolliert das Öffnen (aus dem Ticket oder vom Kunden aus) und liefert die Adresse. */
export async function openVaultLink(ctx: Ctx, organizationId: string, id: string, ticketId?: string | null) {
  assertCan(ctx, "customer.read");
  requireUser(ctx);
  const link = await loadLink(ctx, organizationId, id);
  // Ein Ticket wird nur vermerkt, wenn es zu diesem Kunden gehört.
  const ticket = ticketId ? await prisma.ticket.findFirst({ where: { id: ticketId, organizationId }, select: { id: true, number: true } }) : null;
  await audit(prisma, ctx, { action: "vault_link.open", entityType: "organization", entityId: organizationId, organizationId, metadata: { label: link.label, ...(ticket ? { ticketNumber: ticket.number } : {}) } });
  return { url: link.url };
}
