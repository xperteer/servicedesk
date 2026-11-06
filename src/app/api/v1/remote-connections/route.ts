import { api, parseQuery } from "@/lib/api";
import { listConnectionsSchema, listRemoteConnections } from "@/modules/teamviewer/direct-service";

/** Zeiterfassung → „Fernwartungen ohne Buchung“: Direktverbindungen aus den Verbindungsberichten von TeamViewer. */
export const GET = api({ permission: "time.write" }, ({ req, ctx }) => listRemoteConnections(ctx, parseQuery(req, listConnectionsSchema)));
