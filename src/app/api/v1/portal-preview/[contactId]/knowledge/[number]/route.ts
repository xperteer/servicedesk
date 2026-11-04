import { api } from "@/lib/api";
import { portalPreview, previewResponse } from "@/modules/portal/preview";
import { ticketNumberSchema } from "@/modules/portal/schemas";
import { getPortalArticle } from "@/modules/portal/service";

/** Vorschau: ein Wissensartikel aus Sicht des Ansprechpartners. */
export const GET = api<{ contactId: string; number: string }>({ permission: "customer.read" }, async ({ ctx, params }) => {
  const preview = await portalPreview(ctx, params.contactId);
  return previewResponse(await getPortalArticle(preview.ctx, ticketNumberSchema.parse(params.number)));
});
