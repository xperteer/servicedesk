import { createHash } from "node:crypto";
import { Prisma } from "@/generated/prisma/client";
import { prisma, withAdvisoryLock } from "@/lib/db";
import { logger } from "@/lib/logger";
import { toVectorLiteral } from "@/modules/search/hybrid";
import { embedTexts } from "./gateway";
import { minimizeText } from "./minimize";
import { aiStatus, evaluateAvailability } from "./policy";

/**
 * Embeddings für den Suchindex (Job `ai.embeddings` im Worker, jede Minute).
 *
 * Was eingebettet wird – und was nicht:
 *  - Tickets als Ganzes: Betreff und öffentliche Nachrichten (Anfrage, Kundennachrichten, öffentliche Antworten),
 *    bereinigt um zitierte E-Mails, Signaturen und Zugangsdaten, höchstens 6 000 Zeichen. Interne Notizen werden NICHT
 *    übermittelt (dort stehen oft Zugangswege und Kennwörter); Anhänge nie.
 *  - Wissensartikel: Titel, Text und Tags (alle Status – gefiltert wird bei der Suche).
 *  - Nachrichten einzeln: nein (nur Volltext).
 *  - Kunden mit KI-Verarbeitung „ausgeschaltet“: nie. Ihre Einträge behalten kein Embedding (die Datenbank verhindert
 *    es zusätzlich per Trigger) und sind nur über die Volltextsuche auffindbar.
 *  - Tickets im Papierkorb: werden übersprungen, bis sie wiederhergestellt oder gelöscht sind.
 *
 * Vorgemerkt wird über `SearchDocument.embeddingDirty` (beim Speichern, siehe search/service.ts). Ist der eingebettete
 * Text unverändert (gleicher SHA-256), wird nichts übermittelt. Geschrieben wird nur, wenn sich der Eintrag seit dem
 * Lesen nicht verändert hat – sonst bleibt er vorgemerkt und kommt im nächsten Lauf erneut dran.
 */

export const TICKET_EMBEDDING_MAX_CHARS = 6000;
const ARTICLE_EMBEDDING_MAX_CHARS = 6000;
const BATCH_SIZE = 16;
const MAX_BATCHES_PER_RUN = 8;

export function sha256(text: string): string {
  return createHash("sha256").update(text, "utf8").digest("hex");
}

export function ticketEmbeddingText(subject: string, messages: string[]): string {
  return minimizeText([`Betreff: ${subject}`, ...messages.map((m) => minimizeText(m, 2500))].join("\n\n"), TICKET_EMBEDDING_MAX_CHARS);
}

export function articleEmbeddingText(title: string, bodyText: string, tags: string[]): string {
  return minimizeText([`Titel: ${title}`, tags.length ? `Schlagwörter: ${tags.join(", ")}` : "", bodyText].filter(Boolean).join("\n\n"), ARTICLE_EMBEDDING_MAX_CHARS);
}

type Candidate = { id: string; sourceType: "TICKET" | "KNOWLEDGE_ARTICLE"; sourceId: string; organizationId: string | null; embeddingHash: string | null; hasEmbedding: boolean; updatedAt: Date; aiProcessing: "ALLOWED" | "DISABLED" | null };

/** Öffentliche Nachrichten eines Tickets (ohne Systemnachrichten wie Eingangsbestätigungen), älteste zuerst. */
export async function publicTicketMessages(ticketId: string, limit = 30): Promise<{ authorType: "AGENT" | "CONTACT" | "SYSTEM" | "THIRD_PARTY"; createdAt: Date; bodyText: string }[]> {
  return prisma.comment.findMany({
    where: { ticketId, visibility: "PUBLIC", authorType: { in: ["AGENT", "CONTACT"] } },
    orderBy: { createdAt: "asc" },
    take: limit,
    select: { authorType: true, createdAt: true, bodyText: true },
  });
}

async function sourceText(candidate: Candidate): Promise<string | null> {
  if (candidate.sourceType === "TICKET") {
    const ticket = await prisma.ticket.findUnique({ where: { id: candidate.sourceId }, select: { subject: true, deletedAt: true } });
    if (!ticket || ticket.deletedAt) return null;
    const messages = await publicTicketMessages(candidate.sourceId);
    return ticketEmbeddingText(ticket.subject, messages.map((m) => m.bodyText));
  }
  const article = await prisma.knowledgeArticle.findUnique({ where: { id: candidate.sourceId }, select: { title: true, bodyText: true, tags: true } });
  return article ? articleEmbeddingText(article.title, article.bodyText, article.tags) : null;
}

async function writeEmbedding(candidate: Candidate, vector: number[], model: string, hash: string): Promise<boolean> {
  try {
    const updated = await prisma.$executeRaw(Prisma.sql`
      UPDATE "SearchDocument"
         SET "embedding" = ${toVectorLiteral(vector)}::vector, "embeddingModel" = ${model}, "embeddingHash" = ${hash}, "embeddedAt" = now(), "embeddingDirty" = false
       WHERE "id" = ${candidate.id} AND "updatedAt" = ${candidate.updatedAt}`);
    return updated > 0;
  } catch (err) {
    // z. B. der Kunde wurde inzwischen auf „KI ausgeschaltet“ gestellt – der Datenbank-Trigger lehnt das Embedding ab.
    logger.warn({ err, documentId: candidate.id }, "Embedding wurde nicht gespeichert");
    return false;
  }
}

async function clearEmbedding(candidate: Candidate): Promise<void> {
  await prisma.$executeRaw(Prisma.sql`
    UPDATE "SearchDocument" SET "embedding" = NULL, "embeddingModel" = NULL, "embeddingHash" = NULL, "embeddedAt" = NULL, "embeddingDirty" = false
     WHERE "id" = ${candidate.id} AND "updatedAt" = ${candidate.updatedAt}`);
}

async function loadCandidates(limit: number, onlyIds?: string[]): Promise<Candidate[]> {
  return prisma.$queryRaw<Candidate[]>(Prisma.sql`
    SELECT d."id", d."sourceType"::text AS "sourceType", d."sourceId", d."organizationId", d."embeddingHash", d."embedding" IS NOT NULL AS "hasEmbedding", d."updatedAt",
           o."aiProcessing"::text AS "aiProcessing"
      FROM "SearchDocument" d
      LEFT JOIN "Organization" o ON o."id" = d."organizationId"
      LEFT JOIN "Ticket" t ON d."sourceType" = 'TICKET' AND t."id" = d."sourceId"
     WHERE d."embeddingDirty" AND d."sourceType" <> 'COMMENT'
       AND (d."sourceType" <> 'TICKET' OR t."deletedAt" IS NULL)
       ${onlyIds ? Prisma.sql`AND d."id" IN (${Prisma.join(onlyIds)})` : Prisma.empty}
     ORDER BY d."updatedAt" ASC
     LIMIT ${limit}`);
}

export type EmbeddingRunResult = { embedded: number; unchanged: number; excluded: number; failed: number; calls: number; skipped?: string };

/** Ein Durchlauf; `onlyIds` nur für die sofortige Berechnung einzelner Einträge (z. B. vor einer Analyse). */
async function processCandidates(candidates: Candidate[], result: EmbeddingRunResult): Promise<void> {
  const status = await aiStatus();
  const pending: { candidate: Candidate; text: string; hash: string }[] = [];
  for (const candidate of candidates) {
    if (candidate.aiProcessing === "DISABLED") {
      await clearEmbedding(candidate);
      result.excluded++;
      continue;
    }
    const text = await sourceText(candidate);
    if (!text) {
      await clearEmbedding(candidate);
      result.excluded++;
      continue;
    }
    const hash = sha256(text);
    if (candidate.hasEmbedding && candidate.embeddingHash === hash) {
      await prisma.searchDocument.updateMany({ where: { id: candidate.id, updatedAt: candidate.updatedAt }, data: { embeddingDirty: false, updatedAt: candidate.updatedAt } });
      result.unchanged++;
      continue;
    }
    pending.push({ candidate, text, hash });
  }
  // Je Kunde ein Aufruf: Kosten lassen sich so dem Kunden zuordnen, und die KI-Regel gilt je Aufruf.
  const groups = new Map<string, typeof pending>();
  for (const item of pending) {
    const key = item.candidate.organizationId ?? "";
    groups.set(key, [...(groups.get(key) ?? []), item]);
  }
  for (const [organizationId, items] of groups) {
    const availability = evaluateAvailability(status, "embeddings", items[0]!.candidate.aiProcessing as "ALLOWED" | "DISABLED" | null);
    if (!availability.ok) {
      result.skipped = availability.code;
      continue;
    }
    try {
      const { vectors, model } = await embedTexts({ purpose: "EMBEDDING_INDEX", organizationId: organizationId || null }, items.map((i) => i.text));
      result.calls++;
      for (const [i, item] of items.entries()) {
        if (await writeEmbedding(item.candidate, vectors[i]!, model, item.hash)) result.embedded++;
      }
    } catch (err) {
      result.failed += items.length;
      logger.warn({ err: err instanceof Error ? err.message : String(err), organizationId }, "Embeddings konnten nicht berechnet werden");
      // Ein Fehler beim Anbieter (z. B. Budget, Netz) gilt für alle weiteren Aufrufe dieses Laufs.
      throw err;
    }
  }
}

/** Job `ai.embeddings`: vorgemerkte Einträge einbetten. Ohne Einrichtung, ausgeschaltet oder bei erreichtem Budget: ohne Wirkung. */
export async function processEmbeddingQueue(): Promise<EmbeddingRunResult> {
  const result: EmbeddingRunResult = { embedded: 0, unchanged: 0, excluded: 0, failed: 0, calls: 0 };
  const status = await aiStatus();
  const general = evaluateAvailability(status, "embeddings", null);
  if (!general.ok) return { ...result, skipped: general.code };
  const locked = await withAdvisoryLock("ai.embeddings", async () => {
    for (let batch = 0; batch < MAX_BATCHES_PER_RUN; batch++) {
      const candidates = await loadCandidates(BATCH_SIZE);
      if (candidates.length === 0) break;
      try {
        await processCandidates(candidates, result);
      } catch {
        break;
      }
      // Nur Kunden mit gesperrter Verarbeitung übrig (Budget o. Ä.): nicht dieselben Einträge erneut laden.
      if (result.skipped) break;
    }
  });
  if (!locked.acquired) return { ...result, skipped: "busy" };
  return result;
}

/**
 * Embedding eines einzelnen Tickets sofort berechnen (vor einer Analyse, damit ähnliche Tickets gefunden werden).
 * Fehler werden nicht weitergereicht – ohne Embedding sucht die Analyse nur per Volltext.
 */
export async function ensureTicketEmbedding(ticketId: string): Promise<boolean> {
  const doc = await prisma.searchDocument.findUnique({ where: { sourceType_sourceId: { sourceType: "TICKET", sourceId: ticketId } }, select: { id: true, embeddingDirty: true } });
  if (!doc) return false;
  if (doc.embeddingDirty) {
    const candidates = await loadCandidates(1, [doc.id]);
    if (candidates.length) {
      try {
        await processCandidates(candidates, { embedded: 0, unchanged: 0, excluded: 0, failed: 0, calls: 0 });
      } catch {
        return false;
      }
    }
  }
  const rows = await prisma.$queryRaw<{ has: boolean }[]>(Prisma.sql`SELECT "embedding" IS NOT NULL AS has FROM "SearchDocument" WHERE "id" = ${doc.id}`);
  return rows[0]?.has ?? false;
}

/** „Index neu aufbauen“: alle Tickets und Wissensartikel zur Neuberechnung vormerken (Kunden mit gesperrter KI-Verarbeitung ausgenommen). */
export async function markAllForEmbedding(): Promise<number> {
  return prisma.$executeRaw(Prisma.sql`
    UPDATE "SearchDocument" d SET "embeddingDirty" = true, "embeddingHash" = NULL, "updatedAt" = now()
     WHERE d."sourceType" <> 'COMMENT'
       AND NOT EXISTS (SELECT 1 FROM "Organization" o WHERE o."id" = d."organizationId" AND o."aiProcessing" = 'DISABLED')`);
}

export type IndexStats = { documents: number; embedded: number; pending: number; excluded: number };

export async function embeddingIndexStats(): Promise<IndexStats> {
  const rows = await prisma.$queryRaw<{ documents: bigint; embedded: bigint; pending: bigint; excluded: bigint }[]>(Prisma.sql`
    SELECT count(*) AS documents,
           count(*) FILTER (WHERE d."embedding" IS NOT NULL) AS embedded,
           count(*) FILTER (WHERE d."embeddingDirty" AND COALESCE(o."aiProcessing"::text, 'ALLOWED') <> 'DISABLED') AS pending,
           count(*) FILTER (WHERE o."aiProcessing" = 'DISABLED') AS excluded
      FROM "SearchDocument" d LEFT JOIN "Organization" o ON o."id" = d."organizationId"
     WHERE d."sourceType" <> 'COMMENT'`);
  const r = rows[0]!;
  return { documents: Number(r.documents), embedded: Number(r.embedded), pending: Number(r.pending), excluded: Number(r.excluded) };
}
