import { api } from "@/lib/api";
import { createKnowledgeDraftFromTicket } from "@/modules/knowledge/draft";

/** Wissensartikel-Entwurf mit KI aus diesem Ticket (wird nur als Entwurf gespeichert). */
export const POST = api<{ id: string }>({ permission: "knowledge.write" }, ({ ctx, params }) => createKnowledgeDraftFromTicket(ctx, params.id));
