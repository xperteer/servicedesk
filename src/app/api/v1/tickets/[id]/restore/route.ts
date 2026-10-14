import { api } from "@/lib/api";
import { restoreTicket } from "@/modules/tickets/trash";

/** Ticket aus dem Papierkorb wiederherstellen. */
export const POST = api<{ id: string }>({ permission: "ticket.delete" }, ({ ctx, params }) => restoreTicket(ctx, params.id));
