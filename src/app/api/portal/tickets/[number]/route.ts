import { portalApi } from "@/modules/portal/api";
import { ticketNumberSchema } from "@/modules/portal/schemas";
import { getPortalTicket } from "@/modules/portal/service";

/** Ein Ticket mit öffentlichem Verlauf (oder `{ mergedInto }` bei zusammengeführten Tickets). */
export const GET = portalApi<{ number: string }>(({ ctx, params, language }) => getPortalTicket(ctx, ticketNumberSchema.parse(params.number), language));
