import { api, parseBody } from "@/lib/api";
import { getTicketForwardInfo } from "@/modules/mail/forward";
import { forwardTicketSchema } from "@/modules/tickets/schemas";
import { forwardTicket } from "@/modules/tickets/service";

type P = { id: string };

/** Angaben für den Weiterleitungs-Editor: Ziele, zitierbare Nachrichten, Anhänge, Betreff- und Signaturvorschau. */
export const GET = api<P>({ permission: "ticket.read" }, ({ ctx, params }) => getTicketForwardInfo(ctx, params.id));

/** Ticket an Dritte weiterleiten (interne Nachricht + E-Mail nur an die angegebenen Empfänger). */
export const POST = api<P>({ permission: "ticket.write" }, async ({ req, ctx, params }) => {
  const created = await forwardTicket(ctx, params.id, await parseBody(req, forwardTicketSchema));
  return Response.json(created, { status: 201 });
});
