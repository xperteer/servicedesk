import type { z } from "zod";
import type { Ctx } from "@/lib/context";
import { prisma } from "@/lib/db";
import { NotFoundError, ValidationError } from "@/lib/errors";
import { isEmptyHtml, sanitizeRichText } from "@/lib/html";
import { audit } from "@/modules/audit/audit";
import { assertCan, requireUser } from "@/modules/auth/permissions";
import type { replyTemplateSchema, updateReplyTemplateSchema } from "./schemas";

/** Antwortvorlagen (Textbausteine) für öffentliche Antworten – Stammdaten wie Kategorien und Leistungsarten. */

function cleanBody(html: string): string {
  const clean = sanitizeRichText(html);
  if (isEmptyHtml(clean)) throw new ValidationError("Die Vorlage darf nicht leer sein.");
  return clean;
}

/** Aktive Vorlagen für den Antwort-Editor (alle angemeldeten Benutzer). */
export async function listActiveReplyTemplates(ctx: Ctx) {
  requireUser(ctx);
  return prisma.replyTemplate.findMany({ where: { isActive: true }, orderBy: [{ sortOrder: "asc" }, { name: "asc" }], select: { id: true, name: true, bodyHtml: true } });
}
export type ReplyTemplateOption = Awaited<ReturnType<typeof listActiveReplyTemplates>>[number];

export async function listReplyTemplates(ctx: Ctx) {
  assertCan(ctx, "catalog.manage");
  return prisma.replyTemplate.findMany({
    orderBy: [{ sortOrder: "asc" }, { name: "asc" }],
    select: { id: true, name: true, bodyHtml: true, isActive: true, sortOrder: true, createdAt: true, updatedAt: true, createdBy: { select: { id: true, name: true } } },
  });
}
export type ReplyTemplateItem = Awaited<ReturnType<typeof listReplyTemplates>>[number];

export async function createReplyTemplate(ctx: Ctx, input: z.output<typeof replyTemplateSchema>) {
  assertCan(ctx, "catalog.manage");
  const template = await prisma.replyTemplate.create({ data: { ...input, bodyHtml: cleanBody(input.bodyHtml), createdById: ctx.user?.id ?? null } });
  await audit(prisma, ctx, { action: "reply_template.create", entityType: "reply_template", entityId: template.id, metadata: { name: template.name } });
  return { id: template.id };
}

export async function updateReplyTemplate(ctx: Ctx, id: string, patch: z.output<typeof updateReplyTemplateSchema>) {
  assertCan(ctx, "catalog.manage");
  const data = { ...patch, ...(patch.bodyHtml !== undefined ? { bodyHtml: cleanBody(patch.bodyHtml) } : {}) };
  await prisma.replyTemplate.update({ where: { id }, data });
  // Der Text der Vorlage gehört nicht ins Protokoll – nur, dass er geändert wurde.
  const { bodyHtml, ...fields } = patch;
  await audit(prisma, ctx, { action: "reply_template.update", entityType: "reply_template", entityId: id, metadata: { ...fields, ...(bodyHtml !== undefined ? { textChanged: true } : {}) } });
  return { id };
}

export async function deleteReplyTemplate(ctx: Ctx, id: string) {
  assertCan(ctx, "catalog.manage");
  const template = await prisma.replyTemplate.findUnique({ where: { id }, select: { name: true } });
  if (!template) throw new NotFoundError("Antwortvorlage");
  await prisma.replyTemplate.delete({ where: { id } });
  await audit(prisma, ctx, { action: "reply_template.delete", entityType: "reply_template", entityId: id, metadata: { name: template.name } });
}
