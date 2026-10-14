import { api, parseBody } from "@/lib/api";
import { applyAnalysisSuggestion } from "@/modules/ai/analysis";
import { applySuggestionSchema } from "@/modules/ai/schemas";

/** Vorschlag übernehmen: Kategorie oder Priorität (über die normale Ticketänderung, protokolliert) bzw. Rückfragen vermerken. */
export const POST = api<{ id: string; analysisId: string }>({ permission: "ticket.write" }, async ({ req, ctx, params }) =>
  applyAnalysisSuggestion(ctx, params.id, params.analysisId, (await parseBody(req, applySuggestionSchema)).field),
);
