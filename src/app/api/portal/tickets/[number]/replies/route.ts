import { portalApi } from "@/modules/portal/api";
import { readPortalForm } from "@/modules/portal/form";
import { assertPortalRate } from "@/modules/portal/rate-limits";
import { portalReplySchema, ticketNumberSchema } from "@/modules/portal/schemas";
import { replyInPortal } from "@/modules/portal/service";

/** Antwort des Kunden: multipart/form-data mit message und files. Öffnet gelöste und wartende Tickets wieder. */
export const POST = portalApi<{ number: string }>(async ({ req, ctx, params }) => {
  const number = ticketNumberSchema.parse(params.number);
  assertPortalRate(ctx.contact.id, "reply");
  const { fields, files } = await readPortalForm(req);
  const { message } = portalReplySchema.parse(fields);
  return Response.json(await replyInPortal(ctx, number, message, files), { status: 201 });
});
