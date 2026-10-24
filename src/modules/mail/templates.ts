import type { z } from "zod";
import type { Ctx } from "@/lib/context";
import { prisma } from "@/lib/db";
import { NotFoundError, ValidationError } from "@/lib/errors";
import { isEmptyHtml, sanitizeRichText } from "@/lib/html";
import { pickVariant, type Lang } from "@/lib/language";
import { audit } from "@/modules/audit/audit";
import { assertCan, requireUser } from "@/modules/auth/permissions";
import type { replyTemplateSchema, updateReplyTemplateSchema } from "./schemas";

/** Antwortvorlagen (Textbausteine) für öffentliche Antworten – Stammdaten wie Kategorien und Leistungsarten. */

function cleanBody(html: string): string {
  const clean = sanitizeRichText(html);
  if (isEmptyHtml(clean)) throw new ValidationError("Die Vorlage darf nicht leer sein.");
  return clean;
}

/** Englische Fassung: optional – leer wird zu `null` (dann gilt die deutsche). */
function cleanBodyEn(html: string | null): string | null {
  if (html === null) return null;
  const clean = sanitizeRichText(html);
  return isEmptyHtml(clean) ? null : clean;
}

/** Text einer Vorlage in einer Sprache: die englische Fassung, sonst die deutsche (Rückfall). */
export function templateBodyFor(template: { bodyHtml: string; bodyHtmlEn?: string | null }, language: Lang): { html: string; language: Lang } {
  const variant = pickVariant(template.bodyHtml, template.bodyHtmlEn, language);
  return { html: variant.text, language: variant.language };
}

/** Aktive Vorlagen für den Antwort-Editor (alle angemeldeten Benutzer) – mit englischer Fassung, falls vorhanden. */
export async function listActiveReplyTemplates(ctx: Ctx) {
  requireUser(ctx);
  return prisma.replyTemplate.findMany({ where: { isActive: true }, orderBy: [{ sortOrder: "asc" }, { name: "asc" }], select: { id: true, name: true, bodyHtml: true, bodyHtmlEn: true } });
}
export type ReplyTemplateOption = Awaited<ReturnType<typeof listActiveReplyTemplates>>[number];

export async function listReplyTemplates(ctx: Ctx) {
  assertCan(ctx, "catalog.manage");
  return prisma.replyTemplate.findMany({
    orderBy: [{ sortOrder: "asc" }, { name: "asc" }],
    select: { id: true, name: true, bodyHtml: true, bodyHtmlEn: true, isActive: true, sortOrder: true, createdAt: true, updatedAt: true, createdBy: { select: { id: true, name: true } } },
  });
}
export type ReplyTemplateItem = Awaited<ReturnType<typeof listReplyTemplates>>[number];

export async function createReplyTemplate(ctx: Ctx, input: z.output<typeof replyTemplateSchema>) {
  assertCan(ctx, "catalog.manage");
  const template = await prisma.replyTemplate.create({
    data: { ...input, bodyHtml: cleanBody(input.bodyHtml), bodyHtmlEn: input.bodyHtmlEn !== undefined ? cleanBodyEn(input.bodyHtmlEn) : null, createdById: ctx.user?.id ?? null },
  });
  await audit(prisma, ctx, { action: "reply_template.create", entityType: "reply_template", entityId: template.id, metadata: { name: template.name, english: template.bodyHtmlEn !== null } });
  return { id: template.id };
}

export async function updateReplyTemplate(ctx: Ctx, id: string, patch: z.output<typeof updateReplyTemplateSchema>) {
  assertCan(ctx, "catalog.manage");
  const data = {
    ...patch,
    ...(patch.bodyHtml !== undefined ? { bodyHtml: cleanBody(patch.bodyHtml) } : {}),
    ...(patch.bodyHtmlEn !== undefined ? { bodyHtmlEn: cleanBodyEn(patch.bodyHtmlEn) } : {}),
  };
  await prisma.replyTemplate.update({ where: { id }, data });
  // Der Text der Vorlage gehört nicht ins Protokoll – nur, dass er geändert wurde.
  const { bodyHtml, bodyHtmlEn, ...fields } = patch;
  await audit(prisma, ctx, {
    action: "reply_template.update",
    entityType: "reply_template",
    entityId: id,
    metadata: { ...fields, ...(bodyHtml !== undefined ? { textChanged: true } : {}), ...(bodyHtmlEn !== undefined ? { textEnChanged: true } : {}) },
  });
  return { id };
}

export async function deleteReplyTemplate(ctx: Ctx, id: string) {
  assertCan(ctx, "catalog.manage");
  const template = await prisma.replyTemplate.findUnique({ where: { id }, select: { name: true } });
  if (!template) throw new NotFoundError("Antwortvorlage");
  await prisma.replyTemplate.delete({ where: { id } });
  await audit(prisma, ctx, { action: "reply_template.delete", entityType: "reply_template", entityId: id, metadata: { name: template.name } });
}
