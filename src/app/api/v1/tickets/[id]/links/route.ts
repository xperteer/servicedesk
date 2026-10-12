import { api, parseBody } from "@/lib/api";
import { linkSchema } from "@/modules/tickets/schemas";
import { linkTickets } from "@/modules/tickets/service";

export const POST = api<{ id: string }>({ permission: "ticket.write" }, async ({ req, ctx, params }) => {
  const { targetTicketId, type } = await parseBody(req, linkSchema);
  return Response.json(await linkTickets(ctx, params.id, targetTicketId, type), { status: 201 });
});
