import type { z } from "zod";
import { Prisma } from "@/generated/prisma/client";
import type { KnowledgeArticleStatus } from "@/generated/prisma/enums";
import type { Ctx } from "@/lib/context";
import { inTransaction, prisma, type Db } from "@/lib/db";
import { ForbiddenError, NotFoundError, ValidationError } from "@/lib/errors";
import { escapeHtml, htmlToText, sanitizeRichText } from "@/lib/html";
import { audit, diffFields } from "@/modules/audit/audit";
import { assertCan, assertOrgAccess, hasOrgAccess, requireUser } from "@/modules/auth/permissions";
import { indexDocument, toPrefixTsQuery } from "@/modules/search/service";
import type { createKnowledgeSchema, KnowledgeDraft, listKnowledgeQuerySchema, updateKnowledgeSchema } from "./schemas";

/**
 * Wissensartikel. Geschrieben und freigegeben werden sie von Mitarbeitern; die KI liefert höchstens einen Entwurf
 * (`draft.ts`). Sichtbarkeit: allgemeine Artikel (ohne Kunde) sehen alle, kundenbezogene nur Benutzer mit Zugriff auf
 * den Kunden. Allgemeine Artikel anlegen oder einen Artikel allgemein machen dürfen nur Benutzer mit vollem
 * Kundenumfang – sonst könnte ein eingeschränkter Benutzer Kundenwissen für alle sichtbar machen.
 *
 * Jeder Artikel steht im Suchindex (Volltext; Embedding über den Worker, sofern der Kunde KI-Verarbeitung zulässt).
 * Für Analysen und „Ähnliche Tickets & Wissen“ zählen nur freigegebene Artikel.
 */

type CreateData = z.output<typeof createKnowledgeSchema>;
type UpdateData = z.output<typeof updateKnowledgeSchema>;
type ListQuery = z.output<typeof listKnowledgeQuerySchema>;

const PAGE_SIZE = 50;
const FIELDS = ["title", "status", "organizationId", "tags", "category"] as const;

const include = {
  organization: { select: { id: true, name: true } },
  author: { select: { id: true, name: true } },
  updatedBy: { select: { id: true, name: true } },
  sourceTicket: { select: { id: true, number: true, subject: true, organizationId: true, deletedAt: true } },
} satisfies Prisma.KnowledgeArticleInclude;

type Row = Prisma.KnowledgeArticleGetPayload<{ include: typeof include }>;

function visibleWhere(ctx: Ctx): Prisma.KnowledgeArticleWhereInput {
  return ctx.scope.kind === "all" ? {} : { OR: [{ organizationId: null }, { organizationId: { in: ctx.scope.organizationIds } }] };
}

function toView(ctx: Ctx, a: Row) {
  return {
    id: a.id,
    number: a.number,
    title: a.title,
    bodyHtml: a.bodyHtml,
    status: a.status,
    organization: a.organization,
    tags: a.tags,
    category: a.category,
    author: a.author,
    updatedBy: a.updatedBy,
    // Das Ursprungsticket nur zeigen, wenn der Benutzer es sehen darf.
    sourceTicket: a.sourceTicket && !a.sourceTicket.deletedAt && hasOrgAccess(ctx.scope, a.sourceTicket.organizationId) ? { id: a.sourceTicket.id, number: a.sourceTicket.number, subject: a.sourceTicket.subject } : null,
    aiGenerated: a.aiGenerated,
    releasedAt: a.releasedAt,
    createdAt: a.createdAt,
    updatedAt: a.updatedAt,
    canEdit: canEditArticle(ctx, a.organizationId),
  };
}
export type KnowledgeArticleView = ReturnType<typeof toView>;

function canEditArticle(ctx: Ctx, organizationId: string | null): boolean {
  if (ctx.actorType === "CONTACT") return false;
  if (ctx.actorType === "USER" && !ctx.user) return false;
  if (ctx.actorType === "USER" && ctx.user && !["ADMIN", "AGENT"].includes(ctx.user.role)) return false;
  return organizationId === null ? ctx.scope.kind === "all" : hasOrgAccess(ctx.scope, organizationId);
}

function assertCanUseScope(ctx: Ctx, organizationId: string | null): void {
  if (organizationId === null) {
    if (ctx.scope.kind !== "all") throw new ForbiddenError("Allgemeine Wissensartikel (für alle Kunden) können nur Benutzer mit Zugriff auf alle Kunden anlegen.");
    return;
  }
  assertOrgAccess(ctx, organizationId, "Kunde");
}

async function indexArticle(db: Db, a: { id: string; title: string; bodyText: string; tags: string[]; organizationId: string | null }, organizationChanged: boolean): Promise<void> {
  if (organizationChanged) {
    // Neuer Kunde mit eventuell anderer KI-Regel: altes Embedding verwerfen, bevor der Eintrag umgehängt wird.
    await db.$executeRaw(Prisma.sql`UPDATE "SearchDocument" SET "embedding" = NULL, "embeddingHash" = NULL, "embeddingModel" = NULL, "embeddedAt" = NULL WHERE "sourceType" = 'KNOWLEDGE_ARTICLE' AND "sourceId" = ${a.id}`);
  }
  await indexDocument(db, {
    sourceType: "KNOWLEDGE_ARTICLE",
    sourceId: a.id,
    organizationId: a.organizationId,
    ticketId: null,
    // Wissensartikel sind internes Wissen des Support-Teams.
    visibility: "INTERNAL",
    title: a.title,
    content: [a.bodyText, a.tags.join(" ")].filter(Boolean).join("\n"),
  });
}

function body(html: string): { bodyHtml: string; bodyText: string } {
  const bodyHtml = sanitizeRichText(html);
  const bodyText = htmlToText(bodyHtml);
  if (!bodyText) throw new ValidationError("Der Artikel darf nicht leer sein.");
  return { bodyHtml, bodyText };
}

export async function listKnowledgeArticles(ctx: Ctx, query: ListQuery) {
  assertCan(ctx, "ticket.read");
  const filters: Prisma.KnowledgeArticleWhereInput[] = [visibleWhere(ctx)];
  if (query.status) filters.push({ status: query.status });
  if (query.organizationId === "global") filters.push({ organizationId: null });
  else if (query.organizationId) filters.push({ organizationId: query.organizationId });

  let rankedIds: string[] | null = null;
  const q = query.q?.trim();
  if (q) {
    const prefix = toPrefixTsQuery(q);
    rankedIds = prefix
      ? (
          await prisma.$queryRaw<{ id: string }[]>(Prisma.sql`
            SELECT d."sourceId" AS id FROM "SearchDocument" d
             WHERE d."sourceType" = 'KNOWLEDGE_ARTICLE' AND d."tsv" @@ (websearch_to_tsquery('german', ${q}) || to_tsquery('simple', ${prefix}))
             ORDER BY ts_rank_cd(d."tsv", websearch_to_tsquery('german', ${q}) || to_tsquery('simple', ${prefix})) DESC LIMIT 500`)
        ).map((r) => r.id)
      : [];
    filters.push({ OR: [{ id: { in: rankedIds } }, { title: { contains: q, mode: "insensitive" } }] });
  }
  const where = { AND: filters };
  const [total, rows, categories] = await Promise.all([
    prisma.knowledgeArticle.count({ where }),
    prisma.knowledgeArticle.findMany({ where, include, orderBy: { updatedAt: "desc" }, take: rankedIds ? 500 : PAGE_SIZE, skip: rankedIds ? 0 : (query.page - 1) * PAGE_SIZE }),
    prisma.knowledgeArticle.groupBy({ by: ["category"], where: { AND: [visibleWhere(ctx), { category: { not: null } }] }, orderBy: { category: "asc" } }),
  ]);
  let items = rows;
  if (rankedIds) {
    const order = new Map(rankedIds.map((id, i) => [id, i]));
    items = [...rows].sort((a, b) => (order.get(a.id) ?? 1e6) - (order.get(b.id) ?? 1e6)).slice((query.page - 1) * PAGE_SIZE, query.page * PAGE_SIZE);
  }
  return {
    items: items.map((a) => {
      const { bodyHtml, ...rest } = toView(ctx, a);
      return { ...rest, excerpt: htmlToText(bodyHtml).slice(0, 220) };
    }),
    total,
    page: query.page,
    pageSize: PAGE_SIZE,
    /** Allgemeine Artikel anlegen darf nur, wer alle Kunden sieht. */
    canCreateGlobal: ctx.scope.kind === "all",
    /** Vorhandene Kategorien – Vorschläge im Editor. */
    categories: categories.map((c) => c.category!).filter(Boolean),
  };
}
export type KnowledgeList = Awaited<ReturnType<typeof listKnowledgeArticles>>;

async function loadArticle(db: Db, ctx: Ctx, id: string): Promise<Row> {
  const where = /^\d{1,9}$/.test(id) ? { number: Number(id) } : { id };
  const article = await db.knowledgeArticle.findFirst({ where: { AND: [where, visibleWhere(ctx)] }, include });
  if (!article) throw new NotFoundError("Wissensartikel");
  return article;
}

export async function getKnowledgeArticle(ctx: Ctx, id: string) {
  assertCan(ctx, "ticket.read");
  return toView(ctx, await loadArticle(prisma, ctx, id));
}

export async function createKnowledgeArticle(ctx: Ctx, input: CreateData, internal: { sourceTicketId?: string; aiGenerated?: boolean; db?: Db } = {}) {
  assertCan(ctx, "knowledge.write");
  const user = requireUser(ctx);
  const organizationId = input.organizationId ?? null;
  assertCanUseScope(ctx, organizationId);
  if (organizationId && !(await prisma.organization.findUnique({ where: { id: organizationId }, select: { id: true } }))) throw new NotFoundError("Kunde");
  const { bodyHtml, bodyText } = body(input.bodyHtml);
  const status: KnowledgeArticleStatus = input.status ?? "DRAFT";
  return inTransaction(internal.db ?? prisma, async (tx) => {
    const article = await tx.knowledgeArticle.create({
      data: {
        title: input.title,
        bodyHtml,
        bodyText,
        status,
        organizationId,
        tags: input.tags ?? [],
        category: input.category ?? null,
        authorId: user.id,
        updatedById: user.id,
        sourceTicketId: internal.sourceTicketId ?? null,
        aiGenerated: internal.aiGenerated ?? false,
        releasedAt: status === "RELEASED" ? new Date() : null,
      },
    });
    await indexArticle(tx, article, false);
    await audit(tx, ctx, {
      action: "knowledge.create",
      entityType: "knowledge_article",
      entityId: article.id,
      organizationId,
      ticketId: internal.sourceTicketId ?? null,
      metadata: { number: article.number, title: article.title, status, ...(internal.aiGenerated ? { source: "ai_draft" } : {}) },
    });
    return { id: article.id, number: article.number };
  });
}

export async function updateKnowledgeArticle(ctx: Ctx, id: string, patch: UpdateData) {
  assertCan(ctx, "knowledge.write");
  const user = requireUser(ctx);
  return inTransaction(prisma, async (tx) => {
    const before = await loadArticle(tx, ctx, id);
    if (!canEditArticle(ctx, before.organizationId)) throw new ForbiddenError("Allgemeine Wissensartikel können nur Benutzer mit Zugriff auf alle Kunden ändern.");
    const data: Prisma.KnowledgeArticleUncheckedUpdateInput = {};
    if (patch.title !== undefined) data.title = patch.title;
    if (patch.tags !== undefined) data.tags = patch.tags;
    if (patch.category !== undefined) data.category = patch.category;
    if (patch.organizationId !== undefined && patch.organizationId !== before.organizationId) {
      assertCanUseScope(ctx, patch.organizationId);
      if (patch.organizationId && !(await tx.organization.findUnique({ where: { id: patch.organizationId }, select: { id: true } }))) throw new NotFoundError("Kunde");
      data.organizationId = patch.organizationId;
    }
    if (patch.status !== undefined && patch.status !== before.status) {
      data.status = patch.status;
      if (patch.status === "RELEASED") data.releasedAt = new Date();
    }
    let bodyChanged = false;
    if (patch.bodyHtml !== undefined) {
      const next = body(patch.bodyHtml);
      if (next.bodyHtml !== before.bodyHtml) {
        Object.assign(data, next);
        bodyChanged = true;
      }
    }
    const changes = diffFields(before as unknown as Record<string, unknown>, data as Record<string, unknown>, FIELDS);
    if (Object.keys(changes).length === 0 && !bodyChanged) return { id: before.id, number: before.number, changed: [] as string[] };
    if (changes.organizationId) {
      const names = await tx.organization.findMany({ where: { id: { in: [before.organizationId, data.organizationId as string | null].filter((x): x is string => Boolean(x)) } }, select: { id: true, name: true } });
      const name = (orgId: unknown) => names.find((n) => n.id === orgId)?.name ?? "Allgemein";
      changes.organizationId = { from: name(before.organizationId), to: name(data.organizationId) };
    }
    const article = await tx.knowledgeArticle.update({ where: { id: before.id }, data: { ...data, updatedById: user.id } });
    await indexArticle(tx, article, data.organizationId !== undefined);
    await audit(tx, ctx, {
      action: "knowledge.update",
      entityType: "knowledge_article",
      entityId: article.id,
      organizationId: article.organizationId,
      changes,
      metadata: { number: article.number, ...(bodyChanged ? { bodyChanged: true } : {}) },
    });
    return { id: article.id, number: article.number, changed: [...Object.keys(changes), ...(bodyChanged ? ["bodyHtml"] : [])] };
  });
}

export async function deleteKnowledgeArticle(ctx: Ctx, id: string) {
  assertCan(ctx, "knowledge.write");
  await inTransaction(prisma, async (tx) => {
    const before = await loadArticle(tx, ctx, id);
    if (!canEditArticle(ctx, before.organizationId)) throw new ForbiddenError("Allgemeine Wissensartikel können nur Benutzer mit Zugriff auf alle Kunden löschen.");
    await tx.searchDocument.deleteMany({ where: { sourceType: "KNOWLEDGE_ARTICLE", sourceId: before.id } });
    await tx.knowledgeArticle.delete({ where: { id: before.id } });
    await audit(tx, ctx, { action: "knowledge.delete", entityType: "knowledge_article", entityId: before.id, organizationId: before.organizationId, metadata: { number: before.number, title: before.title } });
  });
}

/** HTML eines KI-Entwurfs – nur aus geprüften Feldern, jeder Text escaped (die Bereinigung folgt beim Speichern). */
export function draftToHtml(draft: KnowledgeDraft): string {
  const p = (text: string) => `<p>${escapeHtml(text)}</p>`;
  return [
    "<h2>Problem</h2>",
    p(draft.problem),
    ...(draft.cause ? ["<h2>Ursache</h2>", p(draft.cause)] : []),
    "<h2>Lösung</h2>",
    `<ol>${draft.solutionSteps.map((s) => `<li>${escapeHtml(s)}</li>`).join("")}</ol>`,
  ].join("");
}
