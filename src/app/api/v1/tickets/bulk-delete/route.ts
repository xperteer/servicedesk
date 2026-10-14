import { api, parseBody } from "@/lib/api";
import { ticketIdsSchema } from "@/modules/tickets/schemas";
import { bulkDeleteTickets } from "@/modules/tickets/trash";

/** Massenaktion: Tickets in den Papierkorb verschieben. Jedes Ticket einzeln; nicht mögliche werden mit Grund in `skipped` gemeldet. */
export const POST = api({ permission: "ticket.delete" }, async ({ req, ctx }) => bulkDeleteTickets(ctx, (await parseBody(req, ticketIdsSchema)).ticketIds));
