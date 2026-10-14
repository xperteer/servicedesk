import { api, parseBody } from "@/lib/api";
import { ticketIdsSchema } from "@/modules/tickets/schemas";
import { bulkPurgeTickets } from "@/modules/tickets/trash";

/** Massenaktion: Tickets aus dem Papierkorb endgültig löschen (nur Administratoren). Jedes Ticket einzeln; nicht mögliche werden mit Grund in `skipped` gemeldet. */
export const POST = api({ permission: "ticket.purge" }, async ({ req, ctx }) => bulkPurgeTickets(ctx, (await parseBody(req, ticketIdsSchema)).ticketIds));
