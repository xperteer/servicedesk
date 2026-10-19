import { parseQuery } from "@/lib/api";
import { portalApi } from "@/modules/portal/api";
import { readPortalForm } from "@/modules/portal/form";
import { portalTicketListSchema, portalTicketSchema } from "@/modules/portal/schemas";
import { createPortalTicket, listPortalTickets } from "@/modules/portal/service";

/** Tickets des Ansprechpartners (bzw. seiner Firma). */
export const GET = portalApi(({ req, ctx }) => listPortalTickets(ctx, parseQuery(req, portalTicketListSchema)));

/** Neues Ticket: multipart/form-data mit subject, description, priority (optional) und files. */
export const POST = portalApi(async ({ req, ctx }) => {
  const { fields, files } = await readPortalForm(req);
  const input = portalTicketSchema.parse(fields);
  return Response.json(await createPortalTicket(ctx, input, files), { status: 201 });
});
