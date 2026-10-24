import { api, parseBody } from "@/lib/api";
import { createRemoteSessionSchema } from "@/modules/teamviewer/schemas";
import { createRemoteSession, listRemoteSessions } from "@/modules/teamviewer/service";

/** Fernwartungen (TeamViewer-Servicefälle) eines Tickets und ob sich eine neue starten lässt. */
export const GET = api<{ id: string }>({ permission: "ticket.read" }, ({ ctx, params }) => listRemoteSessions(ctx, params.id));

/** „Fernwartung starten“: legt einen Servicefall in TeamViewer an. Der Link für den Kunden geht nicht automatisch hinaus. */
export const POST = api<{ id: string }>({ permission: "ticket.write" }, async ({ req, ctx, params }) => createRemoteSession(ctx, params.id, await parseBody(req, createRemoteSessionSchema)));
