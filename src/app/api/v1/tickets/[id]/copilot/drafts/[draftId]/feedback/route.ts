import { api, parseBody } from "@/lib/api";
import { setDraftFeedback } from "@/modules/ai/copilot";
import { feedbackSchema } from "@/modules/ai/schemas";

/** Rückmeldung zu einem Copilot-Entwurf (hilfreich / nicht hilfreich), je Benutzer eine. */
export const PUT = api<{ id: string; draftId: string }>({ permission: "ticket.read" }, async ({ req, ctx, params }) => setDraftFeedback(ctx, params.id, params.draftId, await parseBody(req, feedbackSchema)));
