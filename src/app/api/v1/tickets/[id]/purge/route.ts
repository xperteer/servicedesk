import { api } from "@/lib/api";
import { purgeTicket } from "@/modules/tickets/trash";

/** Ticket aus dem Papierkorb sofort endgültig löschen – nur Administratoren. */
export const POST = api<{ id: string }>({ permission: "ticket.purge" }, ({ ctx, params }) => purgeTicket(ctx, params.id));
