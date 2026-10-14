import { Prisma } from "@/generated/prisma/client";
import type { CommentVisibility, SearchSourceType } from "@/generated/prisma/enums";
import type { Ctx } from "@/lib/context";
import { prisma, type Db } from "@/lib/db";
import { can, orgIdWhere, orgScopeWhere } from "@/modules/auth/permissions";

/**
 * Suchindex. Phase 1 nutzt PostgreSQL-Volltextsuche; Phase 3 ergänzt in derselben Tabelle
 * Embeddings (pgvector) und kombiniert beide Ranglisten zur hybriden Suche.
 * Jede Abfrage wird auf die für den Aufrufer zulässigen Kunden eingeschränkt.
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

export async function indexDocument(db: Db, doc: IndexDocument): Promise<void> {
  const data = { ...doc, content: doc.content.slice(0, MAX_CONTENT) };
  await db.searchDocument.upsert({
    where: { sourceType_sourceId: { sourceType: doc.sourceType, sourceId: doc.sourceId } },
    create: data,
    update: data,
  });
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
      WHERE d."tsv" @@ query.q AND t."deletedAt" IS ${options.deleted === "only" ? Prisma.sql`NOT NULL` : Prisma.sql`NULL`} ${orgFilter}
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
  tickets: { id: string; number: number; subject: string; status: string; organizationName: string; snippet: string | null }[];
  organizations: { id: string; name: string; customerNumber: string | null }[];
  contacts: { id: string; name: string; email: string | null; organizationId: string; organizationName: string }[];
};

/** Globale Suche für die Befehlspalette: Ticketnummer, Betreff, Volltext, Kunden, Ansprechpartner. */
export async function globalSearch(ctx: Ctx, q: string): Promise<GlobalSearchResult> {
  const query = q.trim();
  if (query.length < 2 && parseTicketNumber(query) === null) return { tickets: [], organizations: [], contacts: [] };
  const empty: GlobalSearchResult = { tickets: [], organizations: [], contacts: [] };
  const number = parseTicketNumber(query);

  const [hits, bySubject, organizations, contacts] = await Promise.all([
    can(ctx, "ticket.read") ? searchTicketHits(ctx, query, 12) : Promise.resolve([]),
    can(ctx, "ticket.read")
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

  const snippetById = new Map(hits.map((h) => [h.ticketId, h.snippet]));
  const orderedIds = [...new Set([...bySubject.map((t) => t.id), ...hits.map((h) => h.ticketId)])].slice(0, 12);
  const tickets = orderedIds.length
    ? await prisma.ticket.findMany({
        where: { id: { in: orderedIds }, deletedAt: null, ...orgScopeWhere(ctx) },
        select: { id: true, number: true, subject: true, status: true, organization: { select: { name: true } } },
      })
    : [];
  const byId = new Map(tickets.map((t) => [t.id, t]));

  return {
    ...empty,
    tickets: orderedIds.flatMap((tid) => {
      const t = byId.get(tid);
      return t ? [{ id: t.id, number: t.number, subject: t.subject, status: t.status, organizationName: t.organization.name, snippet: snippetById.get(tid) ?? null }] : [];
    }),
    organizations,
    contacts: contacts.map((c) => ({
      id: c.id,
      name: [c.firstName, c.lastName].filter(Boolean).join(" "),
      email: c.email,
      organizationId: c.organizationId,
      organizationName: c.organization.name,
    })),
  };
}
