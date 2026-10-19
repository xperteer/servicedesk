import { portalApi } from "@/modules/portal/api";
import { ticketNumberSchema } from "@/modules/portal/schemas";
import { markSolvedInPortal } from "@/modules/portal/service";

/** „Problem gelöst“: setzt das Ticket auf „Gelöst“. */
export const POST = portalApi<{ number: string }>(({ ctx, params }) => markSolvedInPortal(ctx, ticketNumberSchema.parse(params.number)));
