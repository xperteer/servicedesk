import type { AiFeedbackRating } from "@/generated/prisma/enums";
import type { Ctx } from "@/lib/context";
import { prisma } from "@/lib/db";
import { ConflictError, NotFoundError, TooManyRequestsError, ValidationError } from "@/lib/errors";
import { detectLanguage, effectiveLanguage, type Lang } from "@/lib/language";
import { RateLimiter } from "@/lib/rate-limit";
import { assertCan, can, orgScopeWhere, requireUser } from "@/modules/auth/permissions";
import { assertNotInTrash } from "@/modules/tickets/trash";
import { analysisContext, promptMessages, type AnalysisSource } from "./analysis";
import type { AnalysisResult } from "./analysis-schema";
import { toToolSchema } from "./analysis-schema";
import { draftResultSchema, parseWith, rewriteResultSchema, sanitizeDraftHtml, type DraftRequest, type DraftResult } from "./copilot-schema";
import { AiProviderError, callLlmTool } from "./gateway";
import { ensureTicketEmbedding, publicTicketMessages } from "./indexing";
import { minimizeText } from "./minimize";
import { AiBlockedError, checkAvailability } from "./policy";
import { buildDraftPrompt, buildRewritePrompt, newNonce, type PromptAnalysis, type RewriteMode } from "./prompt";

/**
 * Copilot im Antwort-Editor (docs/AI.md, Abschnitt „Copilot“):
 *
 *   „Entwurf mit KI“ ──► Prüfung (Hauptschalter, KI-Regel des Kunden, Budget – im Gateway) und Ratenbegrenzung
 *     ──► Kontext: öffentlicher Verlauf DIESES Tickets (nie interne Notizen), jüngste erfolgreiche Analyse, gelöste
 *         Tickets desselben Kunden und freigegebene Wissensartikel (dieselbe Suche wie die Analyse)
 *     ──► erzwungener Werkzeugaufruf „antwort_entwurf“ ──► Zod ──► Quellen gegen das Angebotene prüfen, HTML bereinigen
 *     ──► Entwurf zurück an den Editor. Gespeichert wird nur, DASS es einen Entwurf gab (AiDraft, ohne Text) – für die
 *         Rückmeldung 👍/👎 und die Auswertung.
 *   „Umschreiben“ ──► markierter Text des Editors (kürzer, freundlicher, formeller, ins Englische) – gleiche Prüfungen.
 *
 * Der Copilot sendet nichts: Der Entwurf landet im Editor, abschicken muss der Mitarbeiter selbst. Die Signatur gehört
 * nicht in den Entwurf – sie setzt der Versand an. Läuft im Webprozess (wie der Wissensentwurf), höchstens zwei
 * KI-Aufrufe gleichzeitig je Prozess (Gateway); je Benutzer einer zur Zeit.
 */

const DRAFT_TOOL = {
  name: "antwort_entwurf",
  description: "Gibt den Entwurf einer öffentlichen Antwort an den Kunden zurück (Vorschlag für einen Mitarbeiter).",
  inputSchema: toToolSchema(draftResultSchema),
};
const REWRITE_TOOL = {
  name: "text_umschreiben",
  description: "Gibt den überarbeiteten Text zurück.",
  inputSchema: toToolSchema(rewriteResultSchema),
};

/** Ratenbegrenzung je Benutzer (im Arbeitsspeicher des Webprozesses): Entwürfe und Umformulierungen getrennt. */
export const draftLimiter = new RateLimiter(20, 10 * 60_000);
export const rewriteLimiter = new RateLimiter(40, 10 * 60_000);
const inFlight = new Set<string>();

async function withUserSlot<T>(userId: string, fn: () => Promise<T>): Promise<T> {
  if (inFlight.has(userId)) throw new TooManyRequestsError("Es läuft bereits eine Anfrage an die KI. Bitte warten Sie, bis sie fertig ist.");
  inFlight.add(userId);
  try {
    return await fn();
  } finally {
    inFlight.delete(userId);
  }
}

const ticketSelect = {
  id: true,
  number: true,
  subject: true,
  organizationId: true,
  deletedAt: true,
  status: true,
  contact: { select: { language: true } },
  organization: { select: { defaultLanguage: true } },
} as const;

async function loadTicket(ctx: Ctx, ref: string) {
  const where = /^\d{1,9}$/.test(ref) ? { number: Number(ref) } : { id: ref };
  const ticket = await prisma.ticket.findFirst({ where: { AND: [where, orgScopeWhere(ctx)] }, select: ticketSelect });
  if (!ticket) throw new NotFoundError("Ticket");
  return ticket;
}

/**
 * Jüngste Nachricht des Kunden im öffentlichen Verlauf; ohne sie die Anfrage selbst (die erste Nachricht – auch wenn ein
 * Mitarbeiter das Ticket für den Kunden angelegt hat).
 */
function lastCustomerMessage<T extends { authorType: string }>(messages: T[]): T | undefined {
  return [...messages].reverse().find((m) => m.authorType === "CONTACT") ?? messages[0];
}

/** Sprache des Entwurfs: gewählt, sonst die der jüngsten Kundennachricht, sonst die des Ansprechpartners bzw. Kunden. */
export function resolveDraftLanguage(requested: "AUTO" | Lang, lastCustomerText: string | null | undefined, fallback: Lang): Lang {
  if (requested !== "AUTO") return requested;
  return detectLanguage(lastCustomerText) ?? fallback;
}

/** Zustand für die Oberfläche: ob „Entwurf mit KI“ möglich ist (sonst mit Grund) und welche Sprache „automatisch“ wählt. */
export async function getCopilotStatus(ctx: Ctx, ref: string) {
  assertCan(ctx, "ticket.read");
  const ticket = await loadTicket(ctx, ref);
  const [availability, messages] = await Promise.all([checkAvailability("llm", ticket.organizationId), publicTicketMessages(ticket.id, 100)]);
  const lastCustomer = lastCustomerMessage(messages);
  const fallback = effectiveLanguage(ticket.contact?.language, ticket.organization.defaultLanguage);
  return {
    availability,
    /** Darf der Benutzer überhaupt Antworten schreiben (und ist das Ticket offen und nicht im Papierkorb)? */
    canUse: can(ctx, "ticket.write") && ticket.deletedAt === null && ticket.status !== "CLOSED",
    /** Sprache, die „automatisch“ wählen würde. */
    autoLanguage: resolveDraftLanguage("AUTO", lastCustomer?.bodyText, fallback),
  };
}
export type CopilotStatus = Awaited<ReturnType<typeof getCopilotStatus>>;

/** Die jüngste erfolgreiche Analyse des Tickets in Kurzform – nur geprüfte Felder, ohne Quellenverweise. */
async function latestAnalysis(ticketId: string): Promise<PromptAnalysis | null> {
  const row = await prisma.ticketAnalysis.findFirst({ where: { ticketId, status: "SUCCEEDED" }, orderBy: { version: "desc" }, select: { result: true } });
  const result = row?.result as AnalysisResult | null | undefined;
  if (!result) return null;
  return {
    summary: minimizeText(result.summary, 1500),
    questions: result.missingInformation.map((m) => minimizeText(m.question, 400)).slice(0, 8),
    causes: result.possibleCauses.map((c) => minimizeText(c.hypothesis, 500)).slice(0, 6),
  };
}

export type DraftSource = { type: "ticket" | "article"; id: string; number: number; title: string };
export type CopilotDraft = { id: string; draftHtml: string; usedSources: DraftSource[]; confidence: number; openQuestions: string[]; language: Lang; tone: DraftRequest["tone"] };

/** Quellen des Modells gegen das Angebotene prüfen: unbekannte Kennungen entfallen, Titel stammen aus der Datenbank. */
export function resolveUsedSources(used: DraftResult["usedSources"], offered: AnalysisSource[]): DraftSource[] {
  const byRef = new Map(offered.map((s) => [s.ref, s]));
  const result: DraftSource[] = [];
  for (const u of used) {
    const source = byRef.get(u.id);
    if (!source || source.kind !== u.type || result.some((r) => r.id === source.id)) continue;
    result.push({ type: source.kind, id: source.id, number: source.number, title: source.title });
  }
  return result;
}

/** „Entwurf mit KI“. Wirft `AiBlockedError` (KI aus, Kunde ausgeschlossen, Budget) – dann ging nichts an einen Anbieter. */
export async function createCopilotDraft(ctx: Ctx, ref: string, request: DraftRequest): Promise<CopilotDraft> {
  assertCan(ctx, "ticket.write");
  const user = requireUser(ctx);
  const ticket = await loadTicket(ctx, ref);
  assertNotInTrash(ticket);
  if (ticket.status === "CLOSED") throw new ConflictError("Geschlossene Tickets nehmen keine öffentlichen Antworten mehr an.");
  // Vor allem anderen: Ist ein Aufruf überhaupt zulässig? (Das Gateway prüft beim Aufruf noch einmal.)
  const availability = await checkAvailability("llm", ticket.organizationId);
  if (!availability.ok) throw new AiBlockedError(availability);
  if (!draftLimiter.take(user.id)) throw new TooManyRequestsError("Zu viele Entwürfe in kurzer Zeit. Bitte warten Sie einige Minuten.");

  return withUserSlot(user.id, async () => {
    const messages = await publicTicketMessages(ticket.id, 100);
    if (messages.length === 0) throw new ValidationError("Das Ticket enthält noch keine öffentliche Nachricht, auf die sich antworten ließe.");
    const lastCustomer = lastCustomerMessage(messages);
    const language = resolveDraftLanguage(request.language, lastCustomer?.bodyText, effectiveLanguage(ticket.contact?.language, ticket.organization.defaultLanguage));
    const hasEmbedding = await ensureTicketEmbedding(ticket.id);
    const [context, analysis] = await Promise.all([analysisContext(ticket, messages[0]?.bodyText ?? "", hasEmbedding), latestAnalysis(ticket.id)]);
    const prompt = buildDraftPrompt({
      nonce: newNonce(),
      language,
      tone: request.tone,
      ticket: { subject: ticket.subject },
      messages: promptMessages(messages),
      analysis,
      sources: context.prompt,
      instruction: request.instruction,
    });
    const result = await callLlmTool({ purpose: "COPILOT_DRAFT", organizationId: ticket.organizationId, ticketId: ticket.id, userId: user.id }, { system: prompt.system, user: prompt.user, maxTokens: 2500, tool: DRAFT_TOOL });
    const parsed = parseWith(draftResultSchema, result.input);
    if (!parsed.ok) throw new AiProviderError(parsed.error);
    const draftHtml = sanitizeDraftHtml(parsed.result.draftHtml);
    if (!draftHtml.replace(/<[^>]*>/g, "").trim()) throw new AiProviderError("Das Modell hat einen leeren Entwurf geliefert. Bitte erneut versuchen.");
    const usedSources = resolveUsedSources(parsed.result.usedSources, context.stored);
    const openQuestions = parsed.result.openQuestions.map((q) => q.replace(/\s+/g, " ").trim()).filter(Boolean);
    const row = await prisma.aiDraft.create({
      data: {
        ticketId: ticket.id,
        organizationId: ticket.organizationId,
        userId: user.id,
        tone: request.tone,
        language,
        withInstruction: Boolean(request.instruction),
        provider: result.provider,
        model: result.model,
        aiCallId: result.callId,
        sources: usedSources,
        confidence: parsed.result.confidence,
        openQuestions: openQuestions.length,
      },
      select: { id: true },
    });
    return { id: row.id, draftHtml, usedSources, confidence: parsed.result.confidence, openQuestions, language, tone: request.tone };
  });
}

/** „Umschreiben“ des markierten Textes (kürzer, freundlicher, formeller, ins Englische). */
export async function rewriteText(ctx: Ctx, ref: string, input: { text: string; mode: RewriteMode }): Promise<{ text: string }> {
  assertCan(ctx, "ticket.write");
  const user = requireUser(ctx);
  const ticket = await loadTicket(ctx, ref);
  assertNotInTrash(ticket);
  const availability = await checkAvailability("llm", ticket.organizationId);
  if (!availability.ok) throw new AiBlockedError(availability);
  if (!rewriteLimiter.take(user.id)) throw new TooManyRequestsError("Zu viele Umformulierungen in kurzer Zeit. Bitte warten Sie einige Minuten.");
  return withUserSlot(user.id, async () => {
    const prompt = buildRewritePrompt({ nonce: newNonce(), mode: input.mode, text: minimizeText(input.text, 8000) });
    const result = await callLlmTool({ purpose: "COPILOT_REWRITE", organizationId: ticket.organizationId, ticketId: ticket.id, userId: user.id }, { system: prompt.system, user: prompt.user, maxTokens: 3000, tool: REWRITE_TOOL });
    const parsed = parseWith(rewriteResultSchema, result.input);
    if (!parsed.ok) throw new AiProviderError(parsed.error);
    // Reiner Text: Steuerzeichen entfernen; das Einfügen in den Editor maskiert ihn.
    return { text: parsed.result.text.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, "") };
  });
}

/** Rückmeldung 👍/👎 zu einem Entwurf – je Benutzer eine (wie bei der Analyse). */
export async function setDraftFeedback(ctx: Ctx, ref: string, draftId: string, input: { rating: AiFeedbackRating; comment?: string | null }) {
  assertCan(ctx, "ticket.read");
  const user = requireUser(ctx);
  const ticket = await loadTicket(ctx, ref);
  const draft = await prisma.aiDraft.findFirst({ where: { id: draftId, ticketId: ticket.id }, select: { id: true } });
  if (!draft) throw new NotFoundError("Entwurf");
  const comment = input.comment?.trim() || null;
  await prisma.aiFeedback.upsert({
    where: { draftId_userId: { draftId, userId: user.id } },
    create: { draftId, userId: user.id, rating: input.rating, comment },
    update: { rating: input.rating, comment },
  });
  return { rating: input.rating, comment };
}
