import { api } from "@/lib/api";
import { listMentionable } from "@/modules/tickets/mentions";

/** Mitarbeiter, die in einer internen Notiz zu diesem Ticket erwähnt werden können (Zugriff auf den Kunden). */
export const GET = api<{ id: string }>({ permission: "ticket.read" }, ({ ctx, params }) => listMentionable(ctx, params.id));
