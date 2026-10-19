import { portalApi } from "@/modules/portal/api";
import { ticketNumberSchema } from "@/modules/portal/schemas";
import { getPortalArticle } from "@/modules/portal/service";

/** Ein freigegebener Wissensartikel. */
export const GET = portalApi<{ number: string }>(({ ctx, params }) => getPortalArticle(ctx, ticketNumberSchema.parse(params.number)));
