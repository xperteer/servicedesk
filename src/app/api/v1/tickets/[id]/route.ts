import { api, parseBody } from "@/lib/api";
import { updateTicketSchema } from "@/modules/tickets/schemas";
import { getTicket, updateTicket } from "@/modules/tickets/service";

type P = { id: string };

/** `id` darf die interne ID oder die Ticketnummer sein. */
export const GET = api<P>({ permission: "ticket.read" }, ({ ctx, params }) => getTicket(ctx, params.id));

export const PATCH = api<P>({ permission: "ticket.write" }, async ({ req, ctx, params }) => updateTicket(ctx, params.id, await parseBody(req, updateTicketSchema)));
