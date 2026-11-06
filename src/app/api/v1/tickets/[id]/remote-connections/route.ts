import { api } from "@/lib/api";
import { ticketRemoteConnections } from "@/modules/teamviewer/direct-service";

/** Offene Direktverbindungen (TeamViewer ohne Servicefall) zum Kunden des Tickets – für „Zeit übernehmen“. */
export const GET = api<{ id: string }>({ permission: "ticket.read" }, ({ ctx, params }) => ticketRemoteConnections(ctx, params.id));
