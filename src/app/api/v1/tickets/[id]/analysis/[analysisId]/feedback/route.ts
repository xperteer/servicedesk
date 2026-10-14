import { api, parseBody } from "@/lib/api";
import { setAnalysisFeedback } from "@/modules/ai/analysis";
import { feedbackSchema } from "@/modules/ai/schemas";

/** Rückmeldung zur Analyse (hilfreich / nicht hilfreich), je Benutzer eine. */
export const PUT = api<{ id: string; analysisId: string }>({ permission: "ticket.read" }, async ({ req, ctx, params }) =>
  setAnalysisFeedback(ctx, params.id, params.analysisId, await parseBody(req, feedbackSchema)),
);
