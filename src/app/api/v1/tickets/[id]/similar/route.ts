import { api } from "@/lib/api";
import { similarForTicket } from "@/modules/search/similar";

/** Ähnliche Tickets und freigegebene Wissensartikel (hybride Suche, im Kundenumfang des Benutzers). */
export const GET = api<{ id: string }>({ permission: "ticket.read" }, ({ ctx, params }) => similarForTicket(ctx, params.id));
