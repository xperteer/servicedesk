import { api, parseBody } from "@/lib/api";
import { createCopilotDraft } from "@/modules/ai/copilot";
import { draftRequestSchema } from "@/modules/ai/copilot-schema";

/** „Entwurf mit KI“: Antwortentwurf für den Editor. Gesendet wird nichts. */
export const POST = api<{ id: string }>({ permission: "ticket.write" }, async ({ req, ctx, params }) => createCopilotDraft(ctx, params.id, await parseBody(req, draftRequestSchema)));
