import { api } from "@/lib/api";
import { portalPreview, previewResponse } from "@/modules/portal/preview";
import { ticketNumberSchema } from "@/modules/portal/schemas";
import { getPortalTicket } from "@/modules/portal/service";

/** Vorschau: ein Ticket, wie der Ansprechpartner es im Portal sieht (nur öffentlicher Verlauf, nur lesend). */
export const GET = api<{ contactId: string; number: string }>({ permission: "customer.read" }, async ({ ctx, params }) => {
  const preview = await portalPreview(ctx, params.contactId);
  return previewResponse(await getPortalTicket(preview.ctx, ticketNumberSchema.parse(params.number), preview.language));
});
