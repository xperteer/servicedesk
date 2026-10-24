import { api } from "@/lib/api";
import { getPreparedDraft } from "@/modules/ai/copilot";

/** Vorab erstellter Antwortentwurf zur jüngsten Kundennachricht (oder `null`). */
export const GET = api<{ id: string }>({ permission: "ticket.read" }, async ({ ctx, params }) => ({ draft: await getPreparedDraft(ctx, params.id) }));
