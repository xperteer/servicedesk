import { portalApi } from "@/modules/portal/api";
import { getPortalMe } from "@/modules/portal/service";

/** Angemeldeter Ansprechpartner. */
export const GET = portalApi(({ ctx, organizationName }) => getPortalMe(ctx, organizationName));
