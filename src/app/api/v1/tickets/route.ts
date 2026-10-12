import { api, parseBody, parseQuery } from "@/lib/api";
import { createTicketSchema, listTicketsQuerySchema } from "@/modules/tickets/schemas";
import { createTicket, listTickets } from "@/modules/tickets/service";
import { getView } from "@/modules/tickets/views";

/** Ticketliste: entweder mit freiem Filter oder über eine gespeicherte Ansicht (deren Filter mit `filter` kombiniert wird). */
export const GET = api({ permission: "ticket.read" }, async ({ req, ctx }) => {
  const query = parseQuery(req, listTicketsQuerySchema);
  if (query.viewId) {
    const view = await getView(ctx, query.viewId);
    return listTickets(ctx, {
      filter: { ...view.filter, ...query.filter },
      sort: query.sort ?? view.sortField,
      dir: query.dir ?? view.sortDir,
      page: query.page,
      pageSize: query.pageSize,
    });
  }
  return listTickets(ctx, query);
});

export const POST = api({ permission: "ticket.write" }, async ({ req, ctx }) => {
  const created = await createTicket(ctx, await parseBody(req, createTicketSchema));
  return Response.json(created, { status: 201 });
});
