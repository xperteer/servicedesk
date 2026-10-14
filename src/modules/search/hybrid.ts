import { Prisma } from "@/generated/prisma/client";
import type { KnowledgeArticleStatus, TicketStatus } from "@/generated/prisma/enums";
import type { Ctx } from "@/lib/context";
import { prisma, type Db } from "@/lib/db";
import { toPrefixTsQuery } from "./service";

/**
 * Hybride Suche über Tickets und Wissensartikel: Volltext-Rang und Vektor-Rang (pgvector, Kosinus-Abstand) werden
 * mit Reciprocal Rank Fusion zusammengeführt. Beide Abfragen tragen denselben Berechtigungsfilter im SQL:
 *
 *   Tickets:          nicht im Papierkorb, nicht zusammengeführt, Kunde im Kundenumfang des Aufrufers
 *   Wissensartikel:   allgemein (ohne Kunde) oder Kunde im Kundenumfang des Aufrufers
 *
 * Zusätzliche Einschränkungen (gleicher Kunde, Status) kommen nur hinzu, nie an deren Stelle. Kunden mit
 * ausgeschalteter KI-Verarbeitung haben keine Embeddings – ihre Inhalte findet nur die Volltextsuche.
 */

/** Konstante der Reciprocal Rank Fusion (üblicher Wert aus der Literatur). */
export const RRF_K = 60;
/** Vektortreffer mit größerem Kosinus-Abstand gelten als unähnlich und werden verworfen. */
export const MAX_VECTOR_DISTANCE = 0.65;
const CANDIDATES = 40;

/** Reciprocal Rank Fusion: Summe von 1 / (k + Rang) über alle Listen; Rang beginnt bei 1. */
export function reciprocalRankFusion(lists: readonly (readonly string[])[], k = RRF_K): { key: string; score: number }[] {
  const scores = new Map<string, number>();
  for (const list of lists) {
    const seen = new Set<string>();
    list.forEach((key, index) => {
      if (seen.has(key)) return; // Doppelte Einträge einer Liste zählen nur einmal (bester Rang).
      seen.add(key);
      scores.set(key, (scores.get(key) ?? 0) + 1 / (k + index + 1));
    });
  }
  return [...scores.entries()].map(([key, score]) => ({ key, score })).sort((a, b) => b.score - a.score || a.key.localeCompare(b.key));
}

/** Vektor als pgvector-Literal; wirft bei ungültigen Werten (nie ungeprüfte Daten in SQL). */
export function toVectorLiteral(vector: readonly number[]): string {
  if (vector.length === 0 || !vector.every((n) => typeof n === "number" && Number.isFinite(n))) throw new Error("Ungültiger Vektor.");
  return `[${vector.join(",")}]`;
}

/** Oder-Verknüpfung der Wörter eines Textes für „ähnliche Tickets“: „Drucker druckt nicht“ → „drucker | druckt | nicht“. */
export function toOrTsQuery(text: string, maxTokens = 12): string | null {
  const tokens = [...new Set(text.toLowerCase().split(/[^\p{L}\p{N}]+/u).filter((t) => t.length >= 3 && t.length <= 40))].slice(0, maxTokens);
  return tokens.length ? tokens.join(" | ") : null;
}

function scopeIn(column: Prisma.Sql, ctx: Ctx): Prisma.Sql {
  if (ctx.scope.kind === "all") return Prisma.sql`true`;
  if (ctx.scope.organizationIds.length === 0) return Prisma.sql`false`;
  return Prisma.sql`${column} IN (${Prisma.join(ctx.scope.organizationIds)})`;
}

export type HybridOptions = {
  /** Volltext: Suchanfrage („query“, wie die globale Suche) oder ein Ticket als Vorlage („similar“, Wörter Oder-verknüpft). */
  text: { value: string; mode: "query" | "similar" } | null;
  /** Vektor der Anfrage oder das gespeicherte Embedding eines Tickets. */
  vector: { values: readonly number[] } | { ticketId: string } | null;
  tickets: { excludeTicketId?: string; organizationId?: string; statuses?: TicketStatus[] } | false;
  articles: { statuses?: KnowledgeArticleStatus[]; organizationId?: string } | false;
  limit: number;
};

export type HybridHit = { kind: "ticket" | "article"; id: string; score: number; snippet: string | null; distance: number | null; viaText: boolean; viaVector: boolean };

type Ranked = { id: string; snippet?: string | null; distance?: number };

export async function hybridSearch(ctx: Ctx, options: HybridOptions, db: Db = prisma): Promise<HybridHit[]> {
  const tsquery = textQuery(options.text);
  const vector = vectorExpression(options.vector);

  const ticketFilter = options.tickets
    ? Prisma.sql`t."deletedAt" IS NULL AND t."mergedIntoId" IS NULL AND ${scopeIn(Prisma.sql`t."organizationId"`, ctx)}
        ${options.tickets.excludeTicketId ? Prisma.sql`AND t."id" <> ${options.tickets.excludeTicketId}` : Prisma.empty}
        ${options.tickets.organizationId ? Prisma.sql`AND t."organizationId" = ${options.tickets.organizationId}` : Prisma.empty}
        ${options.tickets.statuses?.length ? Prisma.sql`AND t."status"::text IN (${Prisma.join(options.tickets.statuses)})` : Prisma.empty}`
    : null;
  const articleFilter = options.articles
    ? Prisma.sql`(k."organizationId" IS NULL OR ${scopeIn(Prisma.sql`k."organizationId"`, ctx)})
        ${options.articles.organizationId ? Prisma.sql`AND (k."organizationId" IS NULL OR k."organizationId" = ${options.articles.organizationId})` : Prisma.empty}
        ${options.articles.statuses?.length ? Prisma.sql`AND k."status"::text IN (${Prisma.join(options.articles.statuses)})` : Prisma.empty}`
    : null;

  const [ticketText, articleText, ticketVector, articleVector] = await Promise.all([
    ticketFilter && tsquery
      ? db.$queryRaw<Ranked[]>(Prisma.sql`
          WITH query AS (SELECT ${tsquery} AS q),
          hits AS (
            SELECT d."ticketId" AS id, d."content", ts_rank_cd(d."tsv", query.q) AS rank
            FROM "SearchDocument" d JOIN "Ticket" t ON t."id" = d."ticketId", query
            WHERE d."sourceType" IN ('TICKET', 'COMMENT') AND d."tsv" @@ query.q AND ${ticketFilter}
          ), best AS (SELECT DISTINCT ON (id) id, "content", rank FROM hits ORDER BY id, rank DESC)
          SELECT best.id, NULLIF(ts_headline('simple', left(best."content", 4000), query.q, 'MaxFragments=1, MaxWords=22, MinWords=8, StartSel=«, StopSel=»'), '') AS snippet
          FROM best, query ORDER BY best.rank DESC LIMIT ${CANDIDATES}`)
      : Promise.resolve([]),
    articleFilter && tsquery
      ? db.$queryRaw<Ranked[]>(Prisma.sql`
          WITH query AS (SELECT ${tsquery} AS q)
          SELECT k."id", NULLIF(ts_headline('simple', left(d."content", 4000), query.q, 'MaxFragments=1, MaxWords=22, MinWords=8, StartSel=«, StopSel=»'), '') AS snippet
          FROM "SearchDocument" d JOIN "KnowledgeArticle" k ON k."id" = d."sourceId", query
          WHERE d."sourceType" = 'KNOWLEDGE_ARTICLE' AND d."tsv" @@ query.q AND ${articleFilter}
          ORDER BY ts_rank_cd(d."tsv", query.q) DESC LIMIT ${CANDIDATES}`)
      : Promise.resolve([]),
    ticketFilter && vector
      ? db.$queryRaw<Ranked[]>(Prisma.sql`
          SELECT t."id", (d."embedding" <=> ${vector})::float8 AS distance
          FROM "SearchDocument" d JOIN "Ticket" t ON t."id" = d."sourceId"
          WHERE d."sourceType" = 'TICKET' AND d."embedding" IS NOT NULL AND ${ticketFilter}
          ORDER BY d."embedding" <=> ${vector} LIMIT ${CANDIDATES}`)
      : Promise.resolve([]),
    articleFilter && vector
      ? db.$queryRaw<Ranked[]>(Prisma.sql`
          SELECT k."id", (d."embedding" <=> ${vector})::float8 AS distance
          FROM "SearchDocument" d JOIN "KnowledgeArticle" k ON k."id" = d."sourceId"
          WHERE d."sourceType" = 'KNOWLEDGE_ARTICLE' AND d."embedding" IS NOT NULL AND ${articleFilter}
          ORDER BY d."embedding" <=> ${vector} LIMIT ${CANDIDATES}`)
      : Promise.resolve([]),
  ]);

  const close = (rows: Ranked[]) => rows.filter((r) => r.distance !== null && r.distance !== undefined && r.distance <= MAX_VECTOR_DISTANCE);
  const lists = {
    ticketText: ticketText.map((r) => `ticket:${r.id}`),
    articleText: articleText.map((r) => `article:${r.id}`),
    ticketVector: close(ticketVector).map((r) => `ticket:${r.id}`),
    articleVector: close(articleVector).map((r) => `article:${r.id}`),
  };
  const snippets = new Map<string, string | null>([...ticketText.map((r) => [`ticket:${r.id}`, r.snippet ?? null] as const), ...articleText.map((r) => [`article:${r.id}`, r.snippet ?? null] as const)]);
  const distances = new Map<string, number>([...close(ticketVector).map((r) => [`ticket:${r.id}`, r.distance!] as const), ...close(articleVector).map((r) => [`article:${r.id}`, r.distance!] as const)]);
  const textKeys = new Set([...lists.ticketText, ...lists.articleText]);

  return reciprocalRankFusion([lists.ticketText, lists.ticketVector, lists.articleText, lists.articleVector])
    .slice(0, options.limit)
    .map(({ key, score }) => {
      const [kind, id] = key.split(":") as ["ticket" | "article", string];
      return { kind, id, score, snippet: snippets.get(key) ?? null, distance: distances.get(key) ?? null, viaText: textKeys.has(key), viaVector: distances.has(key) };
    });
}

function textQuery(text: HybridOptions["text"]): Prisma.Sql | null {
  if (!text) return null;
  const value = text.value.trim();
  if (text.mode === "similar") {
    const or = toOrTsQuery(value);
    return or ? Prisma.sql`to_tsquery('german', ${or}) || to_tsquery('simple', ${or})` : null;
  }
  const prefix = toPrefixTsQuery(value);
  return prefix ? Prisma.sql`websearch_to_tsquery('german', ${value}) || to_tsquery('simple', ${prefix})` : null;
}

function vectorExpression(vector: HybridOptions["vector"]): Prisma.Sql | null {
  if (!vector) return null;
  if ("ticketId" in vector) return Prisma.sql`(SELECT x."embedding" FROM "SearchDocument" x WHERE x."sourceType" = 'TICKET' AND x."sourceId" = ${vector.ticketId})`;
  return Prisma.sql`${toVectorLiteral(vector.values)}::vector`;
}
