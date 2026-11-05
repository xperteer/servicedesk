import type { Ctx } from "@/lib/context";
import { prisma } from "@/lib/db";
import { NotFoundError, ValidationError } from "@/lib/errors";
import { assertCan, orgScopeWhere } from "@/modules/auth/permissions";
import { toToolSchema } from "@/modules/ai/analysis-schema";
import { callLlmTool, AiProviderError } from "@/modules/ai/gateway";
import { publicTicketMessages } from "@/modules/ai/indexing";
import { promptMessages } from "@/modules/ai/analysis";
import { buildKnowledgeDraftPrompt, newNonce } from "@/modules/ai/prompt";
import { assertNotInTrash } from "@/modules/tickets/trash";
import { knowledgeDraftSchema } from "./schemas";
import { createKnowledgeArticle, draftToHtml } from "./service";

/**
 * „Wissensartikel-Entwurf mit KI“: aus Betreff und öffentlichen Nachrichten eines Tickets (ohne interne Notizen, ohne
 * Anhänge) schlägt das Modell einen allgemein formulierten Artikel vor. Gespeichert wird er ausschließlich als
 * ENTWURF für den Kunden des Tickets – freigeben und allgemein machen kann nur ein Mitarbeiter.
 * Läuft im Webprozess (wie „Jetzt abgleichen“ bei Lexware) und antwortet nach dem Aufruf.
 */

const DRAFT_TOOL = {
  name: "wissensartikel_entwurf",
  description: "Gibt den Entwurf eines internen Wissensartikels zurück.",
  inputSchema: toToolSchema(knowledgeDraftSchema),
};

export async function createKnowledgeDraftFromTicket(ctx: Ctx, ticketRef: string) {
  assertCan(ctx, "knowledge.write");
  assertCan(ctx, "ticket.read");
  const where = /^\d{1,9}$/.test(ticketRef) ? { number: Number(ticketRef) } : { id: ticketRef };
  const ticket = await prisma.ticket.findFirst({ where: { AND: [where, orgScopeWhere(ctx)] }, select: { id: true, number: true, subject: true, resolution: true, organizationId: true, deletedAt: true } });
  if (!ticket) throw new NotFoundError("Ticket");
  assertNotInTrash(ticket);
  const messages = await publicTicketMessages(ticket.id, 100);
  if (messages.length === 0) throw new ValidationError("Das Ticket enthält keine öffentlichen Nachrichten.");

  const prompt = buildKnowledgeDraftPrompt({ nonce: newNonce(), ticket: { subject: ticket.subject, resolution: ticket.resolution }, messages: promptMessages(messages) });
  const result = await callLlmTool(
    { purpose: "KNOWLEDGE_DRAFT", organizationId: ticket.organizationId, ticketId: ticket.id, userId: ctx.user?.id ?? null },
    { system: prompt.system, user: prompt.user, maxTokens: 2500, tool: DRAFT_TOOL },
  );
  const parsed = knowledgeDraftSchema.safeParse(result.input);
  if (!parsed.success) throw new AiProviderError("Die Antwort des Modells entspricht nicht dem erwarteten Format. Bitte erneut versuchen.");
  const draft = parsed.data;
  const tags = [...new Set(draft.tags.map((t) => t.toLowerCase().replace(/[^\p{L}\p{N}_.-]+/gu, "-").replace(/^[^\p{L}\p{N}]+/u, "").slice(0, 40)).filter(Boolean))];
  return createKnowledgeArticle(ctx, { title: draft.title, bodyHtml: draftToHtml(draft), status: "DRAFT", organizationId: ticket.organizationId, tags }, { sourceTicketId: ticket.id, aiGenerated: true });
}
