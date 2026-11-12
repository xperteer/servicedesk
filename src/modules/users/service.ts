import type { z } from "zod";
import type { Prisma } from "@/generated/prisma/client";
import type { Ctx } from "@/lib/context";
import { inTransaction, prisma } from "@/lib/db";
import { ConflictError, NotFoundError } from "@/lib/errors";
import { audit, diffFields } from "@/modules/audit/audit";
import { assertCan, requireUser } from "@/modules/auth/permissions";
import type { createUserSchema, updateUserSchema } from "@/modules/catalog/schemas";
import { unassignOutOfScope } from "@/modules/tickets/service";

export async function listUsers(ctx: Ctx) {
  assertCan(ctx, "user.manage");
  const users = await prisma.user.findMany({
    orderBy: [{ isActive: "desc" }, { name: "asc" }],
    include: { organizationAccess: { select: { organizationId: true } } },
  });
  return users.map((u) => ({
    id: u.id,
    email: u.email,
    name: u.name,
    jobTitle: u.jobTitle,
    phone: u.phone,
    mobile: u.mobile,
    role: u.role,
    isActive: u.isActive,
    restrictedToOrganizations: u.restrictedToOrganizations,
    organizationIds: u.organizationAccess.map((a) => a.organizationId),
    linkedToEntra: u.entraObjectId !== null,
    lastLoginAt: u.lastLoginAt,
    invitedAt: u.invitedAt,
  }));
}
export type UserItem = Awaited<ReturnType<typeof listUsers>>[number];

/** Legt einen Benutzer vorab an; die Anmeldung erfolgt über Entra ID mit derselben E-Mail-Adresse. */
export async function createUser(ctx: Ctx, input: z.output<typeof createUserSchema>) {
  assertCan(ctx, "user.manage");
  const { organizationIds, ...fields } = input;
  return inTransaction(prisma, async (tx) => {
    const user = await tx.user.create({
      data: { ...fields, organizationAccess: organizationIds?.length ? { create: organizationIds.map((organizationId) => ({ organizationId })) } : undefined },
    });
    await audit(tx, ctx, { action: "user.create", entityType: "user", entityId: user.id, metadata: { email: user.email, role: user.role } });
    return { id: user.id };
  });
}

export async function updateUser(ctx: Ctx, id: string, patch: z.output<typeof updateUserSchema>) {
  assertCan(ctx, "user.manage");
  const actor = requireUser(ctx);
  const { organizationIds, ...fields } = patch;
  const result = await inTransaction(prisma, async (tx) => {
    const before = await tx.user.findUnique({ where: { id } });
    if (!before) throw new NotFoundError("Benutzer");
    const losesAdmin = before.role === "ADMIN" && before.isActive && ((fields.role !== undefined && fields.role !== "ADMIN") || fields.isActive === false);
    if (losesAdmin) {
      if (id === actor.id) throw new ConflictError("Sie können sich nicht selbst die Administratorrechte entziehen oder deaktivieren.");
      const otherAdmins = await tx.user.count({ where: { role: "ADMIN", isActive: true, id: { not: id } } });
      if (otherAdmins === 0) throw new ConflictError("Es muss mindestens ein aktiver Administrator bestehen bleiben.");
    }
    await tx.user.update({ where: { id }, data: fields });
    if (organizationIds !== undefined) {
      await tx.userOrganizationAccess.deleteMany({ where: { userId: id } });
      if (organizationIds.length) await tx.userOrganizationAccess.createMany({ data: organizationIds.map((organizationId) => ({ userId: id, organizationId })) });
    }
    // Deaktivierte Benutzer verlieren sofort alle Sitzungen.
    if (fields.isActive === false) await tx.session.deleteMany({ where: { userId: id } });
    await audit(tx, ctx, {
      action: "user.update",
      entityType: "user",
      entityId: id,
      changes: diffFields(before, fields, ["name", "jobTitle", "phone", "mobile", "role", "isActive", "restrictedToOrganizations"]),
      metadata: organizationIds !== undefined ? { organizationIds } : null,
    });
    return { id };
  });

  // Wurde der Kundenumfang eingeschränkt, verliert der Benutzer Zuweisungen zu Tickets,
  // die er nicht mehr sehen darf (sonst blieben sie unsichtbar bei ihm liegen).
  const after = await prisma.user.findUnique({ where: { id }, include: { organizationAccess: { select: { organizationId: true } } } });
  if (after && after.role !== "ADMIN" && after.restrictedToOrganizations) {
    await unassignOutOfScope(ctx, id, after.organizationAccess.map((a) => a.organizationId));
  }
  return result;
}

export async function listAuditLog(ctx: Ctx, query: { page?: number; pageSize?: number; action?: string; entityType?: string }) {
  assertCan(ctx, "audit.read");
  const page = query.page ?? 1;
  const pageSize = Math.min(query.pageSize ?? 100, 200);
  const where: Prisma.AuditLogWhereInput = {
    ...(query.action ? { action: { startsWith: query.action } } : {}),
    ...(query.entityType ? { entityType: query.entityType } : {}),
  };
  const [total, rows] = await Promise.all([
    prisma.auditLog.count({ where }),
    prisma.auditLog.findMany({ where, orderBy: { at: "desc" }, skip: (page - 1) * pageSize, take: pageSize, include: { actor: { select: { name: true } }, actorContact: { select: { firstName: true, lastName: true } } } }),
  ]);
  const ticketIds = [...new Set(rows.map((r) => r.ticketId).filter((x): x is string => Boolean(x)))];
  const tickets = ticketIds.length ? await prisma.ticket.findMany({ where: { id: { in: ticketIds } }, select: { id: true, number: true } }) : [];
  const numberById = new Map(tickets.map((t) => [t.id, t.number]));
  return {
    total,
    page,
    pageSize,
    items: rows.map((r) => ({
      id: r.id,
      at: r.at,
      actorType: r.actorType,
      actorName:
        r.actor?.name ??
        (r.actorType === "CONTACT"
          ? `${[r.actorContact?.firstName, r.actorContact?.lastName].filter(Boolean).join(" ") || "Kunde"} (Kundenportal)`
          : r.actorType === "USER"
            ? "Unbekannt"
            : r.actorType === "WORKER"
              ? "Hintergrunddienst"
              : "System"),
      action: r.action,
      entityType: r.entityType,
      entityId: r.entityId,
      ticketNumber: r.ticketId ? (numberById.get(r.ticketId) ?? null) : null,
      changes: r.changes as Record<string, { from: unknown; to: unknown }> | null,
      metadata: r.metadata as Record<string, unknown> | null,
      ip: r.ip,
    })),
  };
}
export type AuditLogList = Awaited<ReturnType<typeof listAuditLog>>;
