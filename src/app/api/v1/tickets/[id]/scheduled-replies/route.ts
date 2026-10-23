import { api, parseBody } from "@/lib/api";
import { scheduleReply } from "@/modules/tickets/scheduled";
import { scheduleReplySchema } from "@/modules/tickets/schemas";

/** „Später senden“: öffentliche Antwort zum Zeitpunkt `sendAt` (gesendet vom Worker). */
export const POST = api<{ id: string }>({ permission: "ticket.write" }, async ({ req, ctx, params }) => Response.json(await scheduleReply(ctx, params.id, await parseBody(req, scheduleReplySchema)), { status: 201 }));
