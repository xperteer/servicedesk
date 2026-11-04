import { api, parseQuery } from "@/lib/api";
import { portalPreview, previewResponse } from "@/modules/portal/preview";
import { portalTicketListSchema } from "@/modules/portal/schemas";
import { listPortalTickets } from "@/modules/portal/service";

/** Vorschau: Ticketliste, wie der Ansprechpartner sie im Portal sieht (nur lesend). */
export const GET = api<{ contactId: string }>({ permission: "customer.read" }, async ({ req, ctx, params }) => {
  const preview = await portalPreview(ctx, params.contactId);
  return previewResponse(await listPortalTickets(preview.ctx, parseQuery(req, portalTicketListSchema)));
});
