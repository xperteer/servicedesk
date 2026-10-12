import { api } from "@/lib/api";
import { unlinkTickets } from "@/modules/tickets/service";

export const DELETE = api<{ id: string; linkId: string }>({ permission: "ticket.write" }, ({ ctx, params }) => unlinkTickets(ctx, params.id, params.linkId));
