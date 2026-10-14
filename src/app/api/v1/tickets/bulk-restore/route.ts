import { api, parseBody } from "@/lib/api";
import { ticketIdsSchema } from "@/modules/tickets/schemas";
import { bulkRestoreTickets } from "@/modules/tickets/trash";

/** Massenaktion: Tickets aus dem Papierkorb wiederherstellen. Jedes Ticket einzeln; nicht mögliche werden mit Grund in `skipped` gemeldet. */
export const POST = api({ permission: "ticket.delete" }, async ({ req, ctx }) => bulkRestoreTickets(ctx, (await parseBody(req, ticketIdsSchema)).ticketIds));
