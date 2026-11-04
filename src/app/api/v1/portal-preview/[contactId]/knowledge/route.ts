import { api, parseQuery } from "@/lib/api";
import { portalPreview, previewResponse } from "@/modules/portal/preview";
import { portalKnowledgeListSchema } from "@/modules/portal/schemas";
import { listPortalArticles } from "@/modules/portal/service";

/** Vorschau: Wissensartikel, die der Ansprechpartner im Portal sieht. */
export const GET = api<{ contactId: string }>({ permission: "customer.read" }, async ({ req, ctx, params }) => {
  const preview = await portalPreview(ctx, params.contactId);
  return previewResponse(await listPortalArticles(preview.ctx, parseQuery(req, portalKnowledgeListSchema)));
});
