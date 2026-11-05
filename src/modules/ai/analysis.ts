import type { Prisma } from "@/generated/prisma/client";
import type { AiFeedbackRating, AiTrigger } from "@/generated/prisma/enums";
import { workerCtx, type Ctx } from "@/lib/context";
import { inTransaction, prisma } from "@/lib/db";
import { AppError, ConflictError, NotFoundError, ValidationError } from "@/lib/errors";
import { logger } from "@/lib/logger";
import { audit } from "@/modules/audit/audit";
import { assertCan, can, orgScopeWhere, requireUser } from "@/modules/auth/permissions";
import { hybridSearch } from "@/modules/search/hybrid";
import { assertNotInTrash } from "@/modules/tickets/trash";
import { updateTicket } from "@/modules/tickets/service";
import { parseAnalysis, sanitizeAnalysis, toToolSchema, analysisResultSchema, type AnalysisResult } from "./analysis-schema";
import { callLlmTool } from "./gateway";
import { ensureTicketEmbedding, publicTicketMessages } from "./indexing";
import { minimizeText } from "./minimize";
import { aiStatus, AiBlockedError, checkAvailability, customerPolicy, evaluateAvailability } from "./policy";
import { buildAnalysisPrompt, newNonce, type PromptMessage, type PromptSource } from "./prompt";

/**
 * Ticket-Analyse (Intake). Ablauf:
 *
 *   neues Ticket ── Outbox ticket.created ──► Worker: KI an, automatische Analyse an, Kunde zugelassen,
 *                                             Budget frei? ──► Analyse anlegen (Version n, AUTO, PENDING)
 *   „Analyse ausführen“ ──► API legt Version n+1 an (MANUAL, PENDING)
 *   Analyse-Schleife im Worker (alle 3 s, höchstens zwei gleichzeitig, neben der Job-Queue – ein langsamer
 *   KI-Aufruf hält so weder E-Mail-Versand noch andere Jobs auf) ──► übernimmt PENDING atomar und führt sie aus
 *
 *   Analyse: Embedding des Tickets sicherstellen → Kontext suchen (gelöste Tickets DESSELBEN Kunden, freigegebene
 *   allgemeine Wissensartikel und solche dieses Kunden) → Prompt mit gekennzeichneten Daten → erzwungener
 *   Werkzeugaufruf → Zod-Prüfung → Verweise prüfen → speichern.
 *
 * Ergebnis ist ein Vorschlag: Wirksam wird nur, was ein Mitarbeiter übernimmt („Kategorie übernehmen“ usw. →
 * `updateTicket`, im Audit-Log als Übernahme eines KI-Vorschlags gekennzeichnet). Fehler der KI verhindern nie das
 * Anlegen eines Tickets – sie landen als fehlgeschlagene Analyse im Ticket.
 */

export const ANALYSIS_TOOL = {
  name: "ticket_analyse",
  description: "Gibt die strukturierte Ersteinschätzung des Tickets zurück (Vorschläge für einen Mitarbeiter).",
  inputSchema: toToolSchema(analysisResultSchema),
};

/** Eine Analyse, die so lange „läuft“, gilt als abgebrochen (Worker beendet) und kann neu angestoßen werden. */
export const PENDING_STALE_MS = 15 * 60_000;
const MESSAGE_BUDGET_CHARS = 12_000;
const MAX_CONTEXT_TICKETS = 3;
const MAX_CONTEXT_ARTICLES = 3;

export type AnalysisSource = { ref: string; kind: "ticket" | "article"; id: string; number: number; title: string };

type TicketForAi = { id: string; number: number; subject: string; channel: string; createdAt: Date; organizationId: string; deletedAt: Date | null; status: string; categoryId: string | null; priority: string };

const ticketSelect = { id: true, number: true, subject: true, channel: true, createdAt: true, organizationId: true, deletedAt: true, status: true, categoryId: true, priority: true } as const;

async function loadTicketForUser(ctx: Ctx, ref: string): Promise<TicketForAi> {
  const where = /^\d{1,9}$/.test(ref) ? { number: Number(ref) } : { id: ref };
  const ticket = await prisma.ticket.findFirst({ where: { AND: [where, orgScopeWhere(ctx)] }, select: ticketSelect });
  if (!ticket) throw new NotFoundError("Ticket");
  return ticket;
}

// ───────────────────────────── Anstoßen ─────────────────────────────

async function createPendingAnalysis(tx: Prisma.TransactionClient, ticket: { id: string; organizationId: string }, trigger: AiTrigger, requestedById: string | null) {
  const last = await tx.ticketAnalysis.findFirst({ where: { ticketId: ticket.id }, orderBy: { version: "desc" }, select: { version: true } });
  return tx.ticketAnalysis.create({ data: { ticketId: ticket.id, organizationId: ticket.organizationId, version: (last?.version ?? 0) + 1, trigger, requestedById } });
}

/** „Analyse ausführen“: legt die nächste Version an; die Analyse-Schleife des Workers führt sie aus. */
export async function requestAnalysis(ctx: Ctx, ref: string, now = new Date()) {
  assertCan(ctx, "ticket.write");
  const user = requireUser(ctx);
  const ticket = await loadTicketForUser(ctx, ref);
  assertNotInTrash(ticket);
  const availability = await checkAvailability("llm", ticket.organizationId);
  if (!availability.ok) throw new AiBlockedError(availability);
  return inTransaction(prisma, async (tx) => {
    // Sperrt parallele Anforderungen für dasselbe Ticket bis zum Ende der Transaktion.
    await tx.$executeRaw`SELECT 1 FROM "Ticket" WHERE "id" = ${ticket.id} FOR UPDATE`;
    const pending = await tx.ticketAnalysis.findMany({ where: { ticketId: ticket.id, status: "PENDING" }, select: { status: true, startedAt: true, createdAt: true } });
    if (pending.some((p) => !isStale(p, now))) throw new ConflictError("Für dieses Ticket läuft bereits eine Analyse.");
    if (pending.length) await tx.ticketAnalysis.updateMany({ where: { ticketId: ticket.id, status: "PENDING" }, data: { status: "FAILED", error: STALE_MESSAGE, finishedAt: now } });
    const analysis = await createPendingAnalysis(tx, ticket, "MANUAL", user.id);
    await audit(tx, ctx, { action: "ai.analysis_request", entityType: "ticket", entityId: ticket.id, organizationId: ticket.organizationId, ticketId: ticket.id, metadata: { version: analysis.version } });
    return { id: analysis.id, version: analysis.version, status: analysis.status };
  });
}

/** Handler für `ticket.created`: automatische Analyse vormerken, sofern eingeschaltet und zulässig. Wirft nie. */
export async function queueAutoAnalysis(ticketId: string): Promise<"queued" | "skipped"> {
  try {
    const status = await aiStatus();
    if (!status.enabled || !status.autoAnalysis) return "skipped";
    const ticket = await prisma.ticket.findUnique({ where: { id: ticketId }, select: ticketSelect });
    if (!ticket || ticket.deletedAt) return "skipped";
    // Ereignis wiederholt verarbeitet? Dann nicht ein zweites Mal analysieren.
    if (await prisma.ticketAnalysis.findFirst({ where: { ticketId, trigger: "AUTO" }, select: { id: true } })) return "skipped";
    if (!evaluateAvailability(status, "llm", await customerPolicy(ticket.organizationId)).ok) return "skipped";
    await inTransaction(prisma, (tx) => createPendingAnalysis(tx, ticket, "AUTO", null));
    return "queued";
  } catch (err) {
    logger.error({ err, ticketId }, "Automatische KI-Analyse konnte nicht vorgemerkt werden");
    return "skipped";
  }
}

/** Übernimmt die älteste wartende Analyse atomar (mehrere Worker greifen nie dieselbe). */
export async function claimNextAnalysis(now = new Date()): Promise<string | null> {
  const rows = await prisma.$queryRaw<{ id: string }[]>`
    UPDATE "TicketAnalysis" SET "startedAt" = ${now}
     WHERE "id" = (SELECT "id" FROM "TicketAnalysis" WHERE "status" = 'PENDING' AND "startedAt" IS NULL ORDER BY "createdAt" ASC LIMIT 1 FOR UPDATE SKIP LOCKED)
     RETURNING "id"`;
  return rows[0]?.id ?? null;
}

/** Führt wartende Analysen nacheinander aus (für die Schleife im Worker und für Tests). */
export async function processPendingAnalyses(max = 10): Promise<{ processed: number; succeeded: number; failed: number }> {
  const result = { processed: 0, succeeded: 0, failed: 0 };
  for (let i = 0; i < max; i++) {
    const id = await claimNextAnalysis();
    if (!id) break;
    const outcome = await runAnalysis(id);
    result.processed++;
    if (outcome === "succeeded") result.succeeded++;
    if (outcome === "failed") result.failed++;
  }
  return result;
}

/**
 * Analyse-Schleife des Worker-Prozesses: alle `intervalMs` so viele Analysen übernehmen, wie Plätze frei sind
 * (höchstens `concurrency`). Liefert eine Funktion zum Beenden, die auf laufende Analysen wartet.
 */
export function startAnalysisLoop(options: { intervalMs?: number; concurrency?: number } = {}): () => Promise<void> {
  const concurrency = options.concurrency ?? 2;
  const running = new Set<Promise<unknown>>();
  let stopped = false;
  const tick = async () => {
    while (!stopped && running.size < concurrency) {
      const id = await claimNextAnalysis().catch((err: unknown) => {
        logger.error({ err }, "Wartende KI-Analysen konnten nicht abgefragt werden");
        return null;
      });
      if (!id) return;
      const task = runAnalysis(id)
        .catch((err: unknown) => logger.error({ err, analysisId: id }, "KI-Analyse fehlgeschlagen"))
        .finally(() => running.delete(task));
      running.add(task);
    }
  };
  let busy = false;
  const timer = setInterval(() => {
    if (busy) return;
    busy = true;
    void tick().finally(() => (busy = false));
  }, options.intervalMs ?? 3000);
  return async () => {
    stopped = true;
    clearInterval(timer);
    await Promise.allSettled([...running]);
  };
}

// ───────────────────────────── Ausführen ─────────────────────────────

/** Nachrichten für den Prompt: die Anfrage und – soweit Platz ist – die jüngsten öffentlichen Nachrichten. */
export function promptMessages(messages: { authorType: string; createdAt: Date; bodyText: string }[], budget = MESSAGE_BUDGET_CHARS): PromptMessage[] {
  if (messages.length === 0) return [];
  const toPrompt = (m: (typeof messages)[number], first: boolean, max: number): PromptMessage => ({
    from: first ? "Kunde" : m.authorType === "CONTACT" ? "Kunde" : "Support",
    at: m.createdAt.toISOString(),
    text: minimizeText(m.bodyText, max),
  });
  const first = toPrompt(messages[0]!, true, 4000);
  let remaining = budget - first.text.length;
  const latest: PromptMessage[] = [];
  for (const m of messages.slice(1).reverse()) {
    if (remaining <= 200) break;
    const entry = toPrompt(m, false, Math.min(2500, remaining));
    remaining -= entry.text.length;
    latest.unshift(entry);
  }
  return [first, ...latest];
}

/**
 * Kontext: ähnliche gelöste Tickets DESSELBEN Kunden und freigegebene Wissensartikel (allgemein oder dieses Kunden).
 * Gemeinsam für Analyse und Copilot (`copilot.ts`) – die Kundentrennung gilt unabhängig davon, wer fragt.
 */
export async function analysisContext(ticket: Pick<TicketForAi, "id" | "subject" | "organizationId">, firstMessage: string, hasEmbedding: boolean): Promise<{ prompt: PromptSource[]; stored: AnalysisSource[] }> {
  const hits = await hybridSearch(workerCtx(), {
    text: { value: `${ticket.subject} ${firstMessage.slice(0, 400)}`, mode: "similar" },
    vector: hasEmbedding ? { ticketId: ticket.id } : null,
    tickets: { excludeTicketId: ticket.id, organizationId: ticket.organizationId, statuses: ["SOLVED", "CLOSED"] },
    articles: { statuses: ["RELEASED"], organizationId: ticket.organizationId },
    limit: 12,
  });
  const ticketIds = hits.filter((h) => h.kind === "ticket").slice(0, MAX_CONTEXT_TICKETS).map((h) => h.id);
  const articleIds = hits.filter((h) => h.kind === "article").slice(0, MAX_CONTEXT_ARTICLES).map((h) => h.id);
  const [tickets, articles] = await Promise.all([
    prisma.ticket.findMany({
      // Doppelt abgesichert: nur derselbe Kunde.
      where: { id: { in: ticketIds }, organizationId: ticket.organizationId, deletedAt: null },
      select: {
        id: true,
        number: true,
        subject: true,
        resolution: true,
        resolutionCode: { select: { name: true } },
        comments: { where: { visibility: "PUBLIC", authorType: { in: ["AGENT", "CONTACT"] } }, orderBy: { createdAt: "asc" }, select: { authorType: true, bodyText: true } },
      },
    }),
    prisma.knowledgeArticle.findMany({
      where: { id: { in: articleIds }, status: "RELEASED", OR: [{ organizationId: null }, { organizationId: ticket.organizationId }] },
      select: { id: true, number: true, title: true, bodyText: true },
    }),
  ]);
  const prompt: PromptSource[] = [];
  const stored: AnalysisSource[] = [];
  for (const id of ticketIds) {
    const t = tickets.find((x) => x.id === id);
    if (!t) continue;
    const request = t.comments[0]?.bodyText ?? "";
    const lastReply = [...t.comments].reverse().find((c) => c.authorType === "AGENT")?.bodyText ?? "";
    const ref = `T${t.number}`;
    // Erfasste Lösung (docs/LOESUNG.md) geht vor der letzten Antwort – sie ist kürzer und gezielter.
    const solved = t.resolution?.trim() ? `Lösung${t.resolutionCode ? ` (${t.resolutionCode.name})` : ""}: ${minimizeText(t.resolution, 1200)}` : `Letzte Antwort des Supports: ${minimizeText(lastReply, 1200) || "–"}`;
    prompt.push({ ref, kind: "ticket", title: t.subject, text: `Anfrage: ${minimizeText(request, 600)}\n${solved}` });
    stored.push({ ref, kind: "ticket", id: t.id, number: t.number, title: t.subject });
  }
  for (const id of articleIds) {
    const a = articles.find((x) => x.id === id);
    if (!a) continue;
    const ref = `A${a.number}`;
    prompt.push({ ref, kind: "article", title: a.title, text: minimizeText(a.bodyText, 1500) });
    stored.push({ ref, kind: "article", id: a.id, number: a.number, title: a.title });
  }
  return { prompt, stored };
}

async function finish(analysisId: string, data: Prisma.TicketAnalysisUpdateManyMutationInput): Promise<void> {
  // Nur eine noch laufende Analyse abschließen (ein zweiter Worker-Durchlauf überschreibt nichts).
  await prisma.ticketAnalysis.updateMany({ where: { id: analysisId, status: "PENDING" }, data: { ...data, finishedAt: new Date() } });
}

/** Führt eine angelegte Analyse aus; Fehler landen in der Analyse (status FAILED), nie beim Aufrufer. */
export async function runAnalysis(analysisId: string): Promise<"succeeded" | "failed" | "skipped"> {
  const row = await prisma.ticketAnalysis.findUnique({ where: { id: analysisId } });
  if (!row || row.status !== "PENDING") return "skipped";
  const fail = async (message: string) => {
    await finish(analysisId, { status: "FAILED", error: message.slice(0, 1000) });
    return "failed" as const;
  };
  const ticket = await prisma.ticket.findUnique({ where: { id: row.ticketId }, select: ticketSelect });
  if (!ticket || ticket.deletedAt) return fail("Das Ticket wurde gelöscht.");
  const availability = await checkAvailability("llm", ticket.organizationId);
  if (!availability.ok) return fail(availability.message);

  try {
    const hasEmbedding = await ensureTicketEmbedding(ticket.id);
    const messages = await publicTicketMessages(ticket.id, 100);
    const [context, categories] = await Promise.all([
      analysisContext(ticket, messages[0]?.bodyText ?? "", hasEmbedding),
      prisma.category.findMany({ where: { isActive: true }, orderBy: [{ sortOrder: "asc" }, { name: "asc" }], select: { id: true, name: true } }),
    ]);
    const prompt = buildAnalysisPrompt({
      nonce: newNonce(),
      ticket: { subject: ticket.subject, channel: ticket.channel, createdAt: ticket.createdAt.toISOString() },
      messages: promptMessages(messages),
      categories,
      sources: context.prompt,
    });
    const result = await callLlmTool(
      { purpose: "TICKET_ANALYSIS", organizationId: ticket.organizationId, ticketId: ticket.id, userId: row.requestedById },
      { system: prompt.system, user: prompt.user, maxTokens: 3000, tool: ANALYSIS_TOOL },
    );
    const parsed = parseAnalysis(result.input);
    if (!parsed.ok) {
      await finish(analysisId, { status: "FAILED", error: parsed.error, provider: result.provider, model: result.model, aiCallId: result.callId, sources: context.stored });
      return "failed";
    }
    const sanitized = sanitizeAnalysis(parsed.result, { categoryIds: new Set(categories.map((c) => c.id)), sourceRefs: new Set(context.stored.map((s) => s.ref)) });
    await finish(analysisId, { status: "SUCCEEDED", result: sanitized, provider: result.provider, model: result.model, aiCallId: result.callId, sources: context.stored, error: null });
    return "succeeded";
  } catch (err) {
    if (!(err instanceof AppError)) logger.error({ err, analysisId }, "KI-Analyse fehlgeschlagen");
    return fail(err instanceof AppError ? err.message : "Die Analyse ist an einem unerwarteten Fehler gescheitert.");
  }
}

/**
 * Housekeeping: Analysen, die nach einem Abbruch des Workers hängen geblieben sind (übernommen, aber nach 15 Minuten
 * nicht fertig) oder nie übernommen wurden (Worker eine Stunde nicht erreichbar), als fehlgeschlagen markieren.
 */
export async function failStaleAnalyses(now = new Date()): Promise<number> {
  const res = await prisma.ticketAnalysis.updateMany({
    where: {
      status: "PENDING",
      OR: [{ startedAt: { lt: new Date(now.getTime() - PENDING_STALE_MS) } }, { startedAt: null, createdAt: { lt: new Date(now.getTime() - 4 * PENDING_STALE_MS) } }],
    },
    data: { status: "FAILED", error: STALE_MESSAGE, finishedAt: now },
  });
  return res.count;
}

const STALE_MESSAGE = "Die Analyse wurde abgebrochen (Worker neu gestartet oder nicht erreichbar).";

function isStale(row: { status: string; startedAt: Date | null; createdAt: Date }, now: Date): boolean {
  if (row.status !== "PENDING") return false;
  return row.startedAt ? now.getTime() - row.startedAt.getTime() > PENDING_STALE_MS : now.getTime() - row.createdAt.getTime() > 4 * PENDING_STALE_MS;
}

// ───────────────────────────── Anzeige ─────────────────────────────

export async function getTicketAnalysis(ctx: Ctx, ref: string, now = new Date()) {
  assertCan(ctx, "ticket.read");
  const user = requireUser(ctx);
  const ticket = await loadTicketForUser(ctx, ref);
  const [latest, versions, availability, status] = await Promise.all([
    prisma.ticketAnalysis.findFirst({
      where: { ticketId: ticket.id },
      orderBy: { version: "desc" },
      include: { requestedBy: { select: { name: true } }, feedback: { where: { userId: user.id }, select: { rating: true, comment: true } } },
    }),
    prisma.ticketAnalysis.count({ where: { ticketId: ticket.id } }),
    checkAvailability("llm", ticket.organizationId),
    aiStatus(),
  ]);
  let analysis = null;
  if (latest) {
    const result = latest.result as AnalysisResult | null;
    const category = result?.category.id ? await prisma.category.findUnique({ where: { id: result.category.id }, select: { id: true, name: true, color: true, isActive: true } }) : null;
    const stale = isStale(latest, now);
    analysis = {
      id: latest.id,
      version: latest.version,
      status: stale ? ("FAILED" as const) : latest.status,
      trigger: latest.trigger,
      requestedBy: latest.requestedBy?.name ?? null,
      provider: latest.provider,
      model: latest.model,
      createdAt: latest.createdAt,
      finishedAt: latest.finishedAt,
      error: stale ? STALE_MESSAGE : latest.error,
      /** PENDING: vom Worker übernommen (läuft) oder noch wartend. */
      startedAt: latest.startedAt,
      result: result ? { ...result, category: { ...result.category, name: category?.isActive ? category.name : null, color: category?.color ?? null } } : null,
      sources: latest.sources as AnalysisSource[],
      appliedFields: latest.appliedFields,
      myFeedback: latest.feedback[0] ?? null,
    };
  }
  return {
    ticket: { id: ticket.id, number: ticket.number, categoryId: ticket.categoryId, priority: ticket.priority, deleted: ticket.deletedAt !== null },
    /** Ob jetzt analysiert werden darf – sonst mit Begründung (aus, Kunde ausgeschlossen, Budget …). */
    availability,
    autoAnalysis: status.enabled && status.autoAnalysis,
    canRequest: can(ctx, "ticket.write") && ticket.deletedAt === null,
    versions,
    analysis,
  };
}
export type TicketAnalysisView = Awaited<ReturnType<typeof getTicketAnalysis>>;

// ───────────────────────────── Übernehmen und Rückmeldung ─────────────────────────────

export type ApplyField = "category" | "priority" | "questions";

async function loadSucceededAnalysis(ctx: Ctx, ref: string, analysisId: string) {
  const ticket = await loadTicketForUser(ctx, ref);
  const analysis = await prisma.ticketAnalysis.findFirst({ where: { id: analysisId, ticketId: ticket.id } });
  if (!analysis) throw new NotFoundError("Analyse");
  if (analysis.status !== "SUCCEEDED" || !analysis.result) throw new ConflictError("Diese Analyse hat kein Ergebnis.");
  return { ticket, analysis, result: analysis.result as AnalysisResult };
}

/**
 * Übernahme eines Vorschlags durch einen Mitarbeiter. Kategorie und Priorität laufen über `updateTicket` – mit
 * denselben Regeln wie eine Änderung von Hand; das Audit-Log vermerkt die Herkunft (`source: "ai_suggestion"`).
 * „questions“ ändert am Ticket nichts (die Rückfragen landen nur im Editor) und wird nur für die Auswertung vermerkt.
 */
export async function applyAnalysisSuggestion(ctx: Ctx, ref: string, analysisId: string, field: ApplyField) {
  assertCan(ctx, "ticket.write");
  const { ticket, analysis, result } = await loadSucceededAnalysis(ctx, ref, analysisId);
  assertNotInTrash(ticket);
  const metadata = { source: "ai_suggestion", analysisId: analysis.id, analysisVersion: analysis.version };
  return inTransaction(prisma, async (tx) => {
    let changed: string[] = [];
    if (field === "category") {
      if (!result.category.id) throw new ValidationError("Die Analyse schlägt keine Kategorie vor.");
      const category = await tx.category.findUnique({ where: { id: result.category.id }, select: { isActive: true } });
      if (!category?.isActive) throw new ValidationError("Die vorgeschlagene Kategorie gibt es nicht mehr.");
      changed = (await updateTicket(ctx, ticket.id, { categoryId: result.category.id }, new Date(), { auditMetadata: metadata, db: tx })).changed;
    } else if (field === "priority") {
      changed = (await updateTicket(ctx, ticket.id, { priority: result.priority.value }, new Date(), { auditMetadata: metadata, db: tx })).changed;
    } else if (result.missingInformation.length === 0) {
      throw new ValidationError("Die Analyse enthält keine Rückfragen.");
    }
    if (!analysis.appliedFields.includes(field)) {
      await tx.ticketAnalysis.update({ where: { id: analysis.id }, data: { appliedFields: { push: field } } });
    }
    return { changed };
  });
}

export async function setAnalysisFeedback(ctx: Ctx, ref: string, analysisId: string, input: { rating: AiFeedbackRating; comment?: string | null }) {
  assertCan(ctx, "ticket.read");
  const user = requireUser(ctx);
  const ticket = await loadTicketForUser(ctx, ref);
  const analysis = await prisma.ticketAnalysis.findFirst({ where: { id: analysisId, ticketId: ticket.id }, select: { id: true } });
  if (!analysis) throw new NotFoundError("Analyse");
  const comment = input.comment?.trim() || null;
  await prisma.aiFeedback.upsert({
    where: { analysisId_userId: { analysisId, userId: user.id } },
    create: { analysisId, userId: user.id, rating: input.rating, comment },
    update: { rating: input.rating, comment },
  });
  return { rating: input.rating, comment };
}
