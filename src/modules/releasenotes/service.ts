import type { Ctx } from "@/lib/context";
import { prisma } from "@/lib/db";
import { ConflictError, NotFoundError } from "@/lib/errors";
import { audit } from "@/modules/audit/audit";
import { assertCan, requireUser } from "@/modules/auth/permissions";
import type { PortalCtx } from "@/modules/portal/api";
import { normalizeSections, type ReleaseNoteInput } from "./model";

/** Versionshinweise: Verwaltung (Anlegen, Ändern, Veröffentlichen, Löschen) und die Liste im Kundenportal. */

const include = { organizations: { select: { organizationId: true } } } as const;

type Row = {
  id: string;
  product: string;
  version: string;
  title: string;
  summary: string | null;
  sections: unknown;
  status: string;
  audience: string;
  publishedAt: Date | null;
  updatedAt: Date;
  organizations: { organizationId: string }[];
};

function adminView(n: Row) {
  return {
    id: n.id,
    product: n.product,
    version: n.version,
    title: n.title,
    summary: n.summary,
    sections: normalizeSections(n.sections),
    status: n.status as "DRAFT" | "PUBLISHED",
    audience: n.audience as "ALL" | "SELECTED",
    organizationIds: n.organizations.map((o) => o.organizationId),
    publishedAt: n.publishedAt,
    updatedAt: n.updatedAt,
  };
}

function dataOf(input: ReleaseNoteInput) {
  return {
    product: input.product,
    version: input.version,
    title: input.title,
    summary: input.summary?.trim() ? input.summary : null,
    sections: input.sections,
    status: input.status,
    audience: input.audience,
  };
}

export async function listReleaseNotes(ctx: Ctx) {
  assertCan(ctx, "releasenotes.manage");
  const rows = await prisma.releaseNote.findMany({ orderBy: [{ updatedAt: "desc" }], include });
  return rows.map(adminView);
}

export async function createReleaseNote(ctx: Ctx, input: ReleaseNoteInput) {
  assertCan(ctx, "releasenotes.manage");
  const user = requireUser(ctx);
  const organizationIds = input.audience === "SELECTED" ? [...new Set(input.organizationIds)] : [];
  const note = await prisma.releaseNote.create({
    data: {
      ...dataOf(input),
      createdById: user.id,
      publishedAt: input.status === "PUBLISHED" ? new Date() : null,
      organizations: { create: organizationIds.map((organizationId) => ({ organizationId })) },
    },
    include,
  });
  await audit(prisma, ctx, { action: input.status === "PUBLISHED" ? "releasenote.publish" : "releasenote.create", entityType: "releasenote", entityId: note.id, metadata: { product: note.product, version: note.version, audience: note.audience, customers: organizationIds.length } });
  return adminView(note);
}

export async function updateReleaseNote(ctx: Ctx, id: string, input: ReleaseNoteInput) {
  assertCan(ctx, "releasenotes.manage");
  const current = await prisma.releaseNote.findUnique({ where: { id }, select: { id: true, status: true, publishedAt: true } });
  if (!current) throw new NotFoundError("Versionshinweis nicht gefunden.");
  const organizationIds = input.audience === "SELECTED" ? [...new Set(input.organizationIds)] : [];
  const becomesPublished = input.status === "PUBLISHED" && current.status !== "PUBLISHED";
  const note = await prisma.releaseNote.update({
    where: { id },
    data: {
      ...dataOf(input),
      // Das Datum setzt nur das Veröffentlichen neu; bleibt der Hinweis veröffentlicht, bleibt es unverändert.
      ...(becomesPublished ? { publishedAt: new Date() } : {}),
      organizations: { deleteMany: {}, create: organizationIds.map((organizationId) => ({ organizationId })) },
    },
    include,
  });
  await audit(prisma, ctx, { action: becomesPublished ? "releasenote.publish" : "releasenote.update", entityType: "releasenote", entityId: id, metadata: { product: note.product, version: note.version, status: note.status, audience: note.audience } });
  return adminView(note);
}

export async function deleteReleaseNote(ctx: Ctx, id: string) {
  assertCan(ctx, "releasenotes.manage");
  const current = await prisma.releaseNote.findUnique({ where: { id }, select: { id: true, status: true, product: true, version: true } });
  if (!current) throw new NotFoundError("Versionshinweis nicht gefunden.");
  // Veröffentlichte Hinweise bleiben nachvollziehbar: zurück in den Entwurf setzen, dann löschen.
  if (current.status === "PUBLISHED") throw new ConflictError("Veröffentlichte Versionshinweise lassen sich nicht löschen. Zuerst auf Entwurf zurücksetzen.");
  await prisma.releaseNote.delete({ where: { id } });
  await audit(prisma, ctx, { action: "releasenote.delete", entityType: "releasenote", entityId: id, metadata: { product: current.product, version: current.version } });
  return { ok: true as const };
}

/** Versionshinweise, die für den Kunden des angemeldeten Ansprechpartners sichtbar sind – neueste zuerst. */
export async function listPortalReleaseNotes(ctx: PortalCtx) {
  const organizationId = ctx.contact.organizationId;
  const rows = await prisma.releaseNote.findMany({
    where: { status: "PUBLISHED", OR: [{ audience: "ALL" }, { organizations: { some: { organizationId } } }] },
    orderBy: [{ publishedAt: "desc" }, { createdAt: "desc" }],
    take: 100,
    select: { id: true, product: true, version: true, title: true, summary: true, sections: true, publishedAt: true },
  });
  return rows.map((n) => ({
    id: n.id,
    product: n.product,
    version: n.version,
    title: n.title,
    summary: n.summary,
    sections: normalizeSections(n.sections),
    publishedAt: n.publishedAt,
  }));
}
