import { api, parseBody } from "@/lib/api";
import { updateTicketSchema } from "@/modules/tickets/schemas";
import { getTicket, updateTicket } from "@/modules/tickets/service";
import { deleteTicket } from "@/modules/tickets/trash";

type P = { id: string };

/** `id` darf die interne ID oder die Ticketnummer sein. */
export const GET = api<P>({ permission: "ticket.read" }, ({ ctx, params }) => getTicket(ctx, params.id));

export const PATCH = api<P>({ permission: "ticket.write" }, async ({ req, ctx, params }) => updateTicket(ctx, params.id, await parseBody(req, updateTicketSchema)));

/** In den Papierkorb verschieben (wiederherstellbar bis `purgeAt`). Endgültig: `POST /tickets/:id/purge`. */
export const DELETE = api<P>({ permission: "ticket.delete" }, ({ ctx, params }) => deleteTicket(ctx, params.id));
