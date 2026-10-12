import { api, parseBody } from "@/lib/api";
import { mergeSchema } from "@/modules/tickets/schemas";
import { mergeTickets } from "@/modules/tickets/service";

/** Führt dieses Ticket (Quelle) in das angegebene Zielticket zusammen. */
export const POST = api<{ id: string }>({ permission: "ticket.write" }, async ({ req, ctx, params }) => {
  const { targetTicketId } = await parseBody(req, mergeSchema);
  return mergeTickets(ctx, params.id, targetTicketId);
});
