import { api, parseBody } from "@/lib/api";
import { getPresence, heartbeat, leave, presenceSchema } from "@/modules/presence/service";

type P = { id: string };

/** Wer sieht sich das Ticket gerade an bzw. schreibt? (ohne den Aufrufer; Abfrage alle 10 s) */
export const GET = api<P>({ permission: "ticket.read" }, ({ ctx, params }) => getPresence(ctx, params.id));

/** Herzschlag alle 15 s und bei Beginn bzw. Ende des Schreibens; liefert die anderen Anwesenden. */
export const POST = api<P>({ permission: "ticket.read" }, async ({ req, ctx, params }) => heartbeat(ctx, params.id, await parseBody(req, presenceSchema)));

/** Ticket verlassen. */
export const DELETE = api<P>({ permission: "ticket.read" }, ({ ctx, params }) => leave(ctx, params.id));
