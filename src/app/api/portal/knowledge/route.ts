import { parseQuery } from "@/lib/api";
import { portalApi } from "@/modules/portal/api";
import { portalKnowledgeListSchema } from "@/modules/portal/schemas";
import { listPortalArticles } from "@/modules/portal/service";

/** Freigegebene Wissensartikel (allgemein und für die eigene Firma), mit Suche. */
export const GET = portalApi(({ req, ctx }) => listPortalArticles(ctx, parseQuery(req, portalKnowledgeListSchema)));
