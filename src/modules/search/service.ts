import { Prisma } from "@/generated/prisma/client";
import type { CommentVisibility, SearchSourceType } from "@/generated/prisma/enums";
import type { Ctx } from "@/lib/context";
import { prisma, type Db } from "@/lib/db";
import { embedTexts } from "@/modules/ai/gateway";
import { checkAvailability } from "@/modules/ai/policy";
import { can, orgIdWhere, orgScopeWhere } from "@/modules/auth/permissions";

/**
 * Suchindex. Volltextsuche über PostgreSQL; seit Phase 3 zusätzlich Embeddings (pgvector) in derselben Tabelle,
 * kombiniert zur hybriden Suche (`hybrid.ts`). Jede Abfrage wird auf die für den Aufrufer zulässigen Kunden
 * eingeschränkt.
 */

export type IndexDocument = {
  sourceType: SearchSourceType;
  sourceId: string;
  organizationId: string | null;
  ticketId: string | null;
  visibility: CommentVisibility;
  title: string;
  content: string;
};

const MAX_CONTENT = 100_000;

/**
 * Legt einen Eintrag an oder aktualisiert ihn. Tickets und Wissensartikel werden dabei für ein neues Embedding
 * vorgemerkt; eine neue öffentliche Nachricht merkt ihr Ticket vor (das Embedding eines Tickets umfasst Betreff und
 * öffentliche Nachrichten – siehe modules/ai/indexing.ts). Berechnet wird es im Worker (Job `ai.embeddings`).
 */
export async function indexDocument(db: Db, doc: IndexDocument): Promise<void> {
  const embeddable = doc.sourceType !== "COMMENT";
  const data = { ...doc, content: doc.content.slice(0, MAX_CONTENT), ...(embeddable ? { embeddingDirty: true } : {}) };
  await db.searchDocument.upsert({
    where: { sourceType_sourceId: { sourceType: doc.sourceType, sourceId: doc.sourceId } },
    create: data,
    update: data,
  });
  if (doc.sourceType === "COMMENT" && doc.visibility === "PUBLIC" && doc.ticketId) await markTicketForEmbedding(db, doc.ticketId);
}

/** Merkt das Embedding eines Tickets zur Neuberechnung vor (z. B. nach einer neuen öffentlichen Nachricht). */
export async function markTicketForEmbedding(db: Db, ticketId: string): Promise<void> {
  // updatedAt ausdrücklich: Der Worker schreibt ein Embedding nur, wenn der Eintrag seit dem Lesen unverändert ist.
  await db.searchDocument.updateMany({ where: { sourceType: "TICKET", sourceId: ticketId }, data: { embeddingDirty: true, updatedAt: new Date() } });
}

/** Zerlegt eine Sucheingabe in sichere Präfix-Token für to_tsquery (z. B. "b1if dead" → "b1if:* & dead:*"). */
export function toPrefixTsQuery(q: string): string | null {
  const tokens = q
    .toLowerCase()
    .split(/[^\p{L}\p{N}]+/u)
    .filter((t) => t.length >= 2)
    .slice(0, 8);
  if (tokens.length === 0) return null;
  return tokens.map((t) => `${t}:*`).join(" & ");
}

export function parseTicketNumber(q: string): number | null {
  const m = /^#?(\d{1,9})$/.exec(q.trim());
  return m ? Number(m[1]) : null;
}

export type TicketHit = { ticketId: string; rank: number; snippet: string | null };

/**
 * Volltextsuche über Tickets und deren Nachrichten; liefert je Ticket den besten Treffer. Tickets im Papierkorb werden
 * nur mit `deleted: "only"` (Suche in der Ansicht „Papierkorb“) gefunden.
 */
export async function searchTicketHits(ctx: Ctx, q: string, limit = 50, db: Db = prisma, options: { deleted?: "exclude" | "only" } = {}): Promise<TicketHit[]> {
  const query = q.trim();
  const prefix = toPrefixTsQuery(query);
  if (!prefix) return [];
  const orgFilter =
    ctx.scope.kind === "all"
      ? Prisma.empty
      : ctx.scope.organizationIds.length === 0
        ? Prisma.sql`AND false`
        : Prisma.sql`AND d."organizationId" IN (${Prisma.join(ctx.scope.organizationIds)})`;
  const rows = await db.$queryRaw<{ ticketId: string; rank: number; snippet: string | null }[]>(Prisma.sql`
    WITH query AS (
      SELECT websearch_to_tsquery('german', ${query}) || to_tsquery('simple', ${prefix}) AS q
    ), hits AS (
      SELECT d."ticketId", d."content", ts_rank_cd(d."tsv", query.q) AS rank
      FROM "SearchDocument" d JOIN "Ticket" t ON t."id" = d."ticketId", query
      WHERE d."tsv" @@ query.q AND d."sourceType" IN ('TICKET', 'COMMENT') AND t."deletedAt" IS ${options.deleted === "only" ? Prisma.sql`NOT NULL` : Prisma.sql`NULL`} ${orgFilter}
    ), best AS (
      SELECT DISTINCT ON ("ticketId") "ticketId", "content", rank
      FROM hits ORDER BY "ticketId", rank DESC
    )
    SELECT best."ticketId", best.rank::float8 AS rank,
           NULLIF(ts_headline('simple', left(best."content", 4000), query.q,
             'MaxFragments=1, MaxWords=22, MinWords=8, StartSel=«, StopSel=»'), '') AS snippet
    FROM best, query
    ORDER BY best.rank DESC
    LIMIT ${limit}
  `);
  return rows;
}

export type GlobalSearchResult = {
  tickets: { id: string; number: number; subject: string; status: string; organizationName: string; snippet: string | null; semantic: boolean }[];
  organizations: { id: string; name: string; customerNumber: string | null }[];
  contacts: { id: string; name: string; email: string | null; organizationId: string; organizationName: string }[];
  articles: { id: string; number: number; title: string; status: string; organizationName: string | null; snippet: string | null; semantic: boolean }[];
  /** Semantische Suche: angefordert, tatsächlich verwendet, sonst der Grund (z. B. nicht eingerichtet). */
  semantic: { requested: boolean; used: boolean; reason: string | null };
};

/**
 * Globale Suche für die Befehlspalette: Ticketnummer, Betreff, Volltext, Kunden, Ansprechpartner, Wissensartikel.
 * Mit `semantic` zusätzlich über Embeddings (hybride Suche, `hybrid.ts`): Die Suchanfrage selbst wird dafür an Azure
 * OpenAI übermittelt (keine Kundendaten aus der Datenbank) – nur, wenn die KI eingeschaltet und eingerichtet ist und
 * das Budget nicht erreicht ist.
 */
export async function globalSearch(ctx: Ctx, q: string, options: { semantic?: boolean } = {}): Promise<GlobalSearchResult> {
  const query = q.trim();
  const semanticRequested = Boolean(options.semantic);
  const empty: GlobalSearchResult = { tickets: [], organizations: [], contacts: [], articles: [], semantic: { requested: semanticRequested, used: false, reason: null } };
  if (query.length < 2 && parseTicketNumber(query) === null) return empty;
  const number = parseTicketNumber(query);
  const canTickets = can(ctx, "ticket.read");

  // Embedding der Suchanfrage – nur auf ausdrücklichen Wunsch und wenn zulässig.
  let vector: number[] | null = null;
  let semanticReason: string | null = null;
  if (semanticRequested && canTickets && query.length >= 3) {
    const availability = await checkAvailability("embeddings", null);
    if (!availability.ok) semanticReason = availability.message;
    else {
      try {
        vector = (await embedTexts({ purpose: "EMBEDDING_QUERY", organizationId: null, userId: ctx.user?.id ?? null }, [query.slice(0, 500)])).vectors[0] ?? null;
      } catch (err) {
        semanticReason = err instanceof Error ? err.message : "Die semantische Suche ist fehlgeschlagen.";
      }
    }
  }
  // Dynamisch: hybrid.ts verwendet selbst Hilfsfunktionen dieser Datei.
  const { hybridSearch } = await import("./hybrid");

  const [hits, fused, bySubject, organizations, contacts] = await Promise.all([
    canTickets && !vector ? searchTicketHits(ctx, query, 12) : Promise.resolve([]),
    canTickets ? hybridSearch(ctx, { text: { value: query, mode: "query" }, vector: vector ? { values: vector } : null, tickets: vector ? {} : false, articles: {}, limit: 18 }) : Promise.resolve([]),
    canTickets
      ? prisma.ticket.findMany({
          where: {
            ...orgScopeWhere(ctx),
            deletedAt: null,
            OR: [{ subject: { contains: query, mode: "insensitive" } }, ...(number !== null ? [{ number }] : [])],
          },
          select: { id: true },
          orderBy: { updatedAt: "desc" },
          take: 8,
        })
      : Promise.resolve([]),
    can(ctx, "customer.read")
      ? prisma.organization.findMany({
          where: {
            ...orgIdWhere(ctx),
            OR: [{ name: { contains: query, mode: "insensitive" } }, { customerNumber: { contains: query, mode: "insensitive" } }],
          },
          select: { id: true, name: true, customerNumber: true },
          orderBy: { name: "asc" },
          take: 6,
        })
      : Promise.resolve([]),
    can(ctx, "customer.read")
      ? prisma.contact.findMany({
          where: {
            ...orgScopeWhere(ctx),
            OR: [
              { lastName: { contains: query, mode: "insensitive" } },
              { firstName: { contains: query, mode: "insensitive" } },
              { email: { contains: query, mode: "insensitive" } },
            ],
          },
          select: { id: true, firstName: true, lastName: true, email: true, organizationId: true, organization: { select: { name: true } } },
          orderBy: { lastName: "asc" },
          take: 6,
        })
      : Promise.resolve([]),
  ]);

  const ticketHits = vector ? fused.filter((h) => h.kind === "ticket").map((h) => ({ ticketId: h.id, snippet: h.snippet, semantic: h.viaVector && !h.viaText })) : hits.map((h) => ({ ticketId: h.ticketId, snippet: h.snippet, semantic: false }));
  const snippetById = new Map(ticketHits.map((h) => [h.ticketId, h]));
  const orderedIds = [...new Set([...bySubject.map((t) => t.id), ...ticketHits.map((h) => h.ticketId)])].slice(0, 12);
  const articleHits = fused.filter((h) => h.kind === "article").slice(0, 6);
  const [tickets, articles] = await Promise.all([
    orderedIds.length
      ? prisma.ticket.findMany({
          where: { id: { in: orderedIds }, deletedAt: null, ...orgScopeWhere(ctx) },
          select: { id: true, number: true, subject: true, status: true, organization: { select: { name: true } } },
        })
      : Promise.resolve([]),
    articleHits.length
      ? prisma.knowledgeArticle.findMany({ where: { id: { in: articleHits.map((h) => h.id) } }, select: { id: true, number: true, title: true, status: true, bodyText: true, organization: { select: { name: true } } } })
      : Promise.resolve([]),
  ]);
  const byId = new Map(tickets.map((t) => [t.id, t]));

  return {
    tickets: orderedIds.flatMap((tid) => {
      const t = byId.get(tid);
      const hit = snippetById.get(tid);
      return t ? [{ id: t.id, number: t.number, subject: t.subject, status: t.status, organizationName: t.organization.name, snippet: hit?.snippet ?? null, semantic: hit?.semantic ?? false }] : [];
    }),
    organizations,
    contacts: contacts.map((c) => ({
      id: c.id,
      name: [c.firstName, c.lastName].filter(Boolean).join(" "),
      email: c.email,
      organizationId: c.organizationId,
      organizationName: c.organization.name,
    })),
    articles: articleHits.flatMap((h) => {
      const a = articles.find((x) => x.id === h.id);
      return a ? [{ id: a.id, number: a.number, title: a.title, status: a.status, organizationName: a.organization?.name ?? null, snippet: h.snippet ?? a.bodyText.slice(0, 160), semantic: h.viaVector && !h.viaText }] : [];
    }),
    semantic: { requested: semanticRequested, used: vector !== null, reason: semanticReason },
  };
}
