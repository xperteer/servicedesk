import { api, parseBody } from "@/lib/api";
import { rewriteText } from "@/modules/ai/copilot";
import { rewriteRequestSchema } from "@/modules/ai/copilot-schema";

/** „Umschreiben“: markierten Text kürzer, freundlicher, formeller oder auf Englisch formulieren. */
export const POST = api<{ id: string }>({ permission: "ticket.write" }, async ({ req, ctx, params }) => rewriteText(ctx, params.id, await parseBody(req, rewriteRequestSchema)));
