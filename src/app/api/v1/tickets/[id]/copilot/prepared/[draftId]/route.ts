import { z } from "zod";
import { api, parseBody } from "@/lib/api";
import { consumePreparedDraft } from "@/modules/ai/copilot";

const schema = z.object({ action: z.enum(["inserted", "dismissed"]) });

/** Vorab-Entwurf eingefügt bzw. verworfen – der Text wird danach gelöscht. */
export const POST = api<{ id: string; draftId: string }>({ permission: "ticket.write" }, async ({ req, ctx, params }) => consumePreparedDraft(ctx, params.id, params.draftId, (await parseBody(req, schema)).action));
