import { api } from "@/lib/api";
import { sendScheduledReplyNow } from "@/modules/tickets/scheduled";

/** „Jetzt senden“ (nur der Verfasser) – auch eine pausierte Antwort. */
export const POST = api<{ id: string; replyId: string }>({ permission: "ticket.write" }, async ({ ctx, params }) => Response.json(await sendScheduledReplyNow(ctx, params.id, params.replyId), { status: 201 }));
