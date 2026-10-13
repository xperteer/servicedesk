import { api, parseBody } from "@/lib/api";
import { assignMailSchema } from "@/modules/mail/schemas";
import { assignMailMessage } from "@/modules/mail/triage";

/** Ordnet eine nicht zugeordnete E-Mail einem Ticket oder einem Kunden (neues Ticket) zu. */
export const POST = api<{ id: string }>({ permission: "ticket.write" }, async ({ req, ctx, params }) => assignMailMessage(ctx, params.id, await parseBody(req, assignMailSchema)));
