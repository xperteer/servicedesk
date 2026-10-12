import { api } from "@/lib/api";
import { getTimeline } from "@/modules/tickets/service";

export const GET = api<{ id: string }>({ permission: "ticket.read" }, ({ ctx, params }) => getTimeline(ctx, params.id));
