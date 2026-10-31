import type { Prisma } from "@/generated/prisma/client";
import type { Ctx } from "@/lib/context";
import type { Db } from "@/lib/db";

export type FieldChanges = Record<string, { from: unknown; to: unknown }>;

export type AuditInput = {
  action: string;
  entityType: string;
  entityId: string;
  organizationId?: string | null;
  ticketId?: string | null;
  changes?: FieldChanges | null;
  metadata?: Record<string, unknown> | null;
};

/** Schreibt einen Audit-Eintrag – immer in derselben Transaktion wie die fachliche Änderung. */
export async function audit(db: Db, ctx: Ctx, input: AuditInput): Promise<void> {
  await db.auditLog.create({
    data: {
      actorType: ctx.actorType,
      actorUserId: ctx.actorType === "CONTACT" ? null : (ctx.user?.id ?? null),
      actorContactId: ctx.actorType === "CONTACT" ? (ctx.contact?.id ?? null) : null,
      action: input.action,
      entityType: input.entityType,
      entityId: input.entityId,
      organizationId: input.organizationId ?? null,
      ticketId: input.ticketId ?? null,
      changes: (input.changes && Object.keys(input.changes).length > 0 ? input.changes : undefined) as Prisma.InputJsonValue | undefined,
      metadata: (ctx.apiToken ? { ...input.metadata, viaApiToken: { id: ctx.apiToken.id, name: ctx.apiToken.name } } : (input.metadata ?? undefined)) as Prisma.InputJsonValue | undefined,
      ip: ctx.ip ?? null,
      requestId: ctx.requestId ?? null,
    },
  });
}

function normalize(value: unknown): unknown {
  if (value instanceof Date) return value.toISOString();
  if (value === undefined) return null;
  return value;
}

/** Vergleicht ausgewählte Felder zweier Zustände und liefert nur die tatsächlichen Änderungen. */
export function diffFields<T extends Record<string, unknown>>(before: T, after: Partial<T>, fields: readonly (keyof T & string)[]): FieldChanges {
  const changes: FieldChanges = {};
  for (const field of fields) {
    if (!(field in after)) continue;
    const from = normalize(before[field]);
    const to = normalize(after[field]);
    if (JSON.stringify(from) !== JSON.stringify(to)) changes[field] = { from, to };
  }
  return changes;
}
