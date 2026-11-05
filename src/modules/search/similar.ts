import type { TicketStatus } from "@/generated/prisma/enums";
import type { Ctx } from "@/lib/context";
import { prisma } from "@/lib/db";
import { NotFoundError } from "@/lib/errors";
import { assertCan, orgScopeWhere } from "@/modules/auth/permissions";
import { hybridSearch, type HybridHit } from "./hybrid";

/**
 * „Ähnliche Tickets & Wissen“ in der Ticketansicht. Vorlage ist das Ticket selbst: Volltext über die Wörter von
 * Betreff und Anfrage, dazu – falls vorhanden – sein gespeichertes Embedding. Ein Seitenaufruf löst nie einen
 * Aufruf eines KI-Anbieters aus; fehlt das Embedding noch, wird nur per Volltext gesucht.
 *
 * Tickets anderer Kunden erscheinen, wenn der Benutzer auf diese Kunden zugreifen darf (Kundenumfang im SQL-Filter).
 * Für Analysen der KI gilt eine engere Regel: dort nur Tickets desselben Kunden (modules/ai/analysis.ts).
 */

export type SimilarItem =
  | {
      kind: "ticket";
      id: string;
      number: number;
      subject: string;
      status: TicketStatus;
      organizationName: string;
      sameCustomer: boolean;
      snippet: string | null;
      semantic: boolean;
      /** Erfasste Lösung des Tickets (docs/LOESUNG.md), falls vorhanden. */
      resolution: { code: string | null; text: string | null } | null;
    }
  | { kind: "article"; id: string; number: number; title: string; organizationName: string | null; snippet: string | null; semantic: boolean };

export async function similarForTicket(ctx: Ctx, ref: string, limit = 5): Promise<{ items: SimilarItem[]; semantic: boolean }> {
  assertCan(ctx, "ticket.read");
  const where = /^\d{1,9}$/.test(ref) ? { number: Number(ref) } : { id: ref };
  const ticket = await prisma.ticket.findFirst({ where: { AND: [where, orgScopeWhere(ctx)] }, select: { id: true, subject: true, description: true, organizationId: true } });
  if (!ticket) throw new NotFoundError("Ticket");
  const embedded = await prisma.$queryRaw<{ has: boolean }[]>`SELECT "embedding" IS NOT NULL AS has FROM "SearchDocument" WHERE "sourceType" = 'TICKET' AND "sourceId" = ${ticket.id}`;
  const semantic = embedded[0]?.has ?? false;
  const hits = await hybridSearch(ctx, {
    text: { value: `${ticket.subject} ${ticket.description.slice(0, 300)}`, mode: "similar" },
    vector: semantic ? { ticketId: ticket.id } : null,
    tickets: { excludeTicketId: ticket.id },
    articles: { statuses: ["RELEASED"] },
    limit,
  });
  return { items: await describeHits(hits, ticket.organizationId), semantic };
}

/** Lädt Anzeigedaten zu Treffern der hybriden Suche (Reihenfolge bleibt erhalten). */
export async function describeHits(hits: HybridHit[], currentOrganizationId: string | null = null): Promise<SimilarItem[]> {
  const ticketIds = hits.filter((h) => h.kind === "ticket").map((h) => h.id);
  const articleIds = hits.filter((h) => h.kind === "article").map((h) => h.id);
  const [tickets, articles] = await Promise.all([
    ticketIds.length
      ? prisma.ticket.findMany({ where: { id: { in: ticketIds } }, select: { id: true, number: true, subject: true, status: true, description: true, organizationId: true, resolution: true, resolutionCode: { select: { name: true } }, organization: { select: { name: true } } } })
      : Promise.resolve([]),
    articleIds.length ? prisma.knowledgeArticle.findMany({ where: { id: { in: articleIds } }, select: { id: true, number: true, title: true, bodyText: true, organization: { select: { name: true } } } }) : Promise.resolve([]),
  ]);
  return hits.flatMap((hit): SimilarItem[] => {
    if (hit.kind === "ticket") {
      const t = tickets.find((x) => x.id === hit.id);
      return t
        ? [
            {
              kind: "ticket",
              id: t.id,
              number: t.number,
              subject: t.subject,
              status: t.status,
              organizationName: t.organization.name,
              sameCustomer: t.organizationId === currentOrganizationId,
              snippet: hit.snippet ?? t.description.slice(0, 160),
              semantic: hit.viaVector,
              resolution: t.resolution || t.resolutionCode ? { code: t.resolutionCode?.name ?? null, text: t.resolution ? t.resolution.slice(0, 400) : null } : null,
            },
          ]
        : [];
    }
    const a = articles.find((x) => x.id === hit.id);
    return a ? [{ kind: "article", id: a.id, number: a.number, title: a.title, organizationName: a.organization?.name ?? null, snippet: hit.snippet ?? a.bodyText.slice(0, 160), semantic: hit.viaVector }] : [];
  });
}
