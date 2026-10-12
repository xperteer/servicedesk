import { api, parseBody } from "@/lib/api";
import { bulkUpdateSchema } from "@/modules/tickets/schemas";
import { bulkUpdateTickets } from "@/modules/tickets/service";

export const POST = api({ permission: "ticket.write" }, async ({ req, ctx }) => bulkUpdateTickets(ctx, await parseBody(req, bulkUpdateSchema)));
