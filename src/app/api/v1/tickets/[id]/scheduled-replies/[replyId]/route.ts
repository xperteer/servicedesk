import { api } from "@/lib/api";
import { cancelScheduledReply } from "@/modules/tickets/scheduled";

/**
 * Abbrechen (Verfasser oder Administrator). Mit `?edit=1` „Bearbeiten“ (nur der Verfasser): abbrechen und Text,
 * Empfänger und Anhänge für den Editor zurückgeben.
 */
export const DELETE = api<{ id: string; replyId: string }>({ permission: "ticket.write" }, ({ req, ctx, params }) => cancelScheduledReply(ctx, params.id, params.replyId, { edit: req.nextUrl.searchParams.get("edit") === "1" }));
