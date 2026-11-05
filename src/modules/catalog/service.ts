import type { z } from "zod";
import { avatarUrlOf } from "@/modules/users/avatar";
import type { Ctx } from "@/lib/context";
import { inTransaction, prisma } from "@/lib/db";
import { env } from "@/lib/env";
import { aiStatus, evaluateAvailability } from "@/modules/ai/policy";
import { ConflictError, NotFoundError, ValidationError } from "@/lib/errors";
import { audit } from "@/modules/audit/audit";
import { assertCan, can, orgIdWhere, orgScopeWhere, requireUser } from "@/modules/auth/permissions";
import { ROLE_PERMISSIONS } from "@/modules/auth/permissions";
import { requestSlaRecompute } from "@/modules/tickets/holiday-service";
import type { categorySchema, serviceTypeSchema, slaPolicySchema, updateCategorySchema, updateServiceTypeSchema } from "./schemas";
import { invitationsAvailable } from "@/modules/invitations/service";
import { activeResolutionCodes, resolutionRequirement } from "@/modules/tickets/resolution";

/** Stammdaten für Formulare und Filter – einmal geladen, clientseitig gecacht. */
export async function getMeta(ctx: Ctx) {
  const user = requireUser(ctx);
  const restricted = ctx.scope.kind === "restricted";
  const [categories, serviceTypes, users, tags, organizations, slaPolicies, ai, resolutionCodes, requirement] = await Promise.all([
    prisma.category.findMany({ where: { isActive: true }, orderBy: [{ sortOrder: "asc" }, { name: "asc" }], select: { id: true, name: true, color: true } }),
    prisma.serviceType.findMany({ where: { isActive: true }, orderBy: [{ sortOrder: "asc" }, { name: "asc" }], select: { id: true, name: true, billableByDefault: true } }),
    prisma.user.findMany({ where: { isActive: true }, orderBy: { name: "asc" }, select: { id: true, name: true, email: true, avatarSha256: true } }),
    // Tags sind global; Benutzer mit eingeschränktem Kundenumfang sehen nur Tags ihrer eigenen Tickets
    // (Tag-Namen können Kundennamen oder Projektbezeichnungen enthalten).
    prisma.tag.findMany({
      where: restricted ? { tickets: { some: { ticket: orgScopeWhere(ctx) } } } : {},
      orderBy: { name: "asc" },
      take: 500,
      select: { name: true },
    }),
    can(ctx, "customer.read")
      ? prisma.organization.findMany({ where: { ...orgIdWhere(ctx), isActive: true }, orderBy: { name: "asc" }, take: 2000, select: { id: true, name: true } })
      : Promise.resolve([]),
    prisma.slaPolicy.findMany({ orderBy: { name: "asc" }, select: { id: true, name: true, isDefault: true } }),
    aiStatus(),
    activeResolutionCodes(),
    resolutionRequirement(),
  ]);
  return {
    me: { ...user, permissions: [...ROLE_PERMISSIONS[user.role]] },
    categories,
    serviceTypes,
    // Kollegen werden für Zuweisungen benötigt; E-Mail-Adressen erhalten eingeschränkte Benutzer nicht.
    users: (restricted ? users.map((u) => ({ ...u, email: "" })) : users).map(({ avatarSha256, ...u }) => ({ ...u, avatarUrl: avatarUrlOf({ id: u.id, avatarSha256 }) })),
    tags: tags.map((t) => t.name),
    organizations,
    slaPolicies,
    /** Lösungsarten (aktiv) und was beim Lösen ausgefüllt sein muss. */
    resolutionCodes,
    resolutionRequirement: requirement,
    /** Gelöschte Tickets bleiben so viele Tage im Papierkorb (TICKET_TRASH_RETENTION_DAYS). */
    trashRetentionDays: env().TICKET_TRASH_RETENTION_DAYS,
    /** KI (Phase 3): eingeschaltet, Sprachmodell bzw. semantische Suche nutzbar (ohne Kundenbezug geprüft). */
    /** Einladungen per E-Mail (Mitarbeiter, Kundenportal) – nur mit E-Mail-Anbindung. */
    invitationsAvailable: invitationsAvailable(),
    ai: {
      enabled: ai.enabled,
      llm: evaluateAvailability(ai, "llm", null).ok,
      semanticSearch: evaluateAvailability(ai, "embeddings", null).ok,
    },
  };
}
export type Meta = Awaited<ReturnType<typeof getMeta>>;

// ───────────── Kategorien ─────────────

export async function listCategories(ctx: Ctx) {
  assertCan(ctx, "catalog.manage");
  return prisma.category.findMany({ orderBy: [{ sortOrder: "asc" }, { name: "asc" }], include: { _count: { select: { tickets: true } } } });
}
export type CategoryItem = Awaited<ReturnType<typeof listCategories>>[number];

export async function createCategory(ctx: Ctx, input: z.output<typeof categorySchema>) {
  assertCan(ctx, "catalog.manage");
  const c = await prisma.category.create({ data: input });
  await audit(prisma, ctx, { action: "category.create", entityType: "category", entityId: c.id, metadata: { name: c.name } });
  return { id: c.id };
}

export async function updateCategory(ctx: Ctx, id: string, patch: z.output<typeof updateCategorySchema>) {
  assertCan(ctx, "catalog.manage");
  await prisma.category.update({ where: { id }, data: patch });
  await audit(prisma, ctx, { action: "category.update", entityType: "category", entityId: id, metadata: patch });
  return { id };
}

// ───────────── Leistungsarten ─────────────

export async function listServiceTypes(ctx: Ctx) {
  assertCan(ctx, "catalog.manage");
  return prisma.serviceType.findMany({ orderBy: [{ sortOrder: "asc" }, { name: "asc" }], include: { _count: { select: { timeEntries: true } } } });
}
export type ServiceTypeItem = Awaited<ReturnType<typeof listServiceTypes>>[number];

export async function createServiceType(ctx: Ctx, input: z.output<typeof serviceTypeSchema>) {
  assertCan(ctx, "catalog.manage");
  const s = await prisma.serviceType.create({ data: input });
  await audit(prisma, ctx, { action: "service_type.create", entityType: "service_type", entityId: s.id, metadata: { name: s.name } });
  return { id: s.id };
}

export async function updateServiceType(ctx: Ctx, id: string, patch: z.output<typeof updateServiceTypeSchema>) {
  assertCan(ctx, "catalog.manage");
  await prisma.serviceType.update({ where: { id }, data: patch });
  await audit(prisma, ctx, { action: "service_type.update", entityType: "service_type", entityId: id, metadata: patch });
  return { id };
}

// ───────────── SLA-Richtlinien ─────────────

export async function listSlaPolicies(ctx: Ctx) {
  assertCan(ctx, "catalog.manage");
  return prisma.slaPolicy.findMany({ orderBy: { name: "asc" }, include: { targets: true, _count: { select: { contracts: true } } } });
}
export type SlaPolicyItem = Awaited<ReturnType<typeof listSlaPolicies>>[number];

export async function saveSlaPolicy(ctx: Ctx, id: string | null, input: z.input<typeof slaPolicySchema>) {
  assertCan(ctx, "catalog.manage");
  const { targets, ...rest } = input;
  const fields = { ...rest, observeHolidays: rest.observeHolidays ?? true };
  try {
    new Intl.DateTimeFormat("de-DE", { timeZone: fields.timezone });
  } catch {
    throw new ValidationError("Unbekannte Zeitzone.");
  }
  return inTransaction(prisma, async (tx) => {
    const existing = id ? await tx.slaPolicy.findUnique({ where: { id } }) : null;
    if (id && !existing) throw new NotFoundError("SLA-Richtlinie");
    if (existing?.isDefault && !fields.isDefault) {
      // Ohne Standard-Richtlinie bekämen Tickets ohne Vertrag keine Fristen mehr.
      throw new ConflictError("Dies ist die Standard-Richtlinie. Markieren Sie stattdessen eine andere Richtlinie als Standard.");
    }
    if (fields.isDefault) await tx.slaPolicy.updateMany({ where: { isDefault: true, ...(id ? { id: { not: id } } : {}) }, data: { isDefault: false } });
    // Feiertage ein- oder ausgeschaltet: Fristen offener Tickets dieser Richtlinie neu berechnen (Job `sla.recompute`).
    if (existing && existing.observeHolidays !== fields.observeHolidays) await requestSlaRecompute(tx);
    const policy = id
      ? await tx.slaPolicy.update({ where: { id }, data: { ...fields, targets: { deleteMany: {}, create: targets } } })
      : await tx.slaPolicy.create({ data: { ...fields, targets: { create: targets } } });
    await audit(tx, ctx, { action: id ? "sla_policy.update" : "sla_policy.create", entityType: "sla_policy", entityId: policy.id, metadata: { name: policy.name, targets } });
    return { id: policy.id };
  });
}

export async function deleteSlaPolicy(ctx: Ctx, id: string) {
  assertCan(ctx, "catalog.manage");
  const policy = await prisma.slaPolicy.findUnique({ where: { id }, include: { _count: { select: { contracts: true } } } });
  if (!policy) throw new NotFoundError("SLA-Richtlinie");
  if (policy.isDefault) throw new ConflictError("Die Standard-Richtlinie kann nicht gelöscht werden.");
  if (policy._count.contracts > 0) throw new ConflictError("Die Richtlinie wird noch von Supportverträgen verwendet.");
  const openTickets = await prisma.ticket.count({ where: { slaPolicyId: id, status: { notIn: ["SOLVED", "CLOSED"] }, deletedAt: null } });
  if (openTickets > 0) throw new ConflictError(`Die Richtlinie gilt noch für ${openTickets} offene(s) Ticket(s) und kann erst danach gelöscht werden.`);
  await prisma.slaPolicy.delete({ where: { id } });
  await audit(prisma, ctx, { action: "sla_policy.delete", entityType: "sla_policy", entityId: id, metadata: { name: policy.name } });
}
