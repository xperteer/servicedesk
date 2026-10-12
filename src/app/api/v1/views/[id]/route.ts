import { api, parseBody } from "@/lib/api";
import { updateViewSchema } from "@/modules/tickets/schemas";
import { deleteView, updateView } from "@/modules/tickets/views";

type P = { id: string };

export const PATCH = api<P>({ permission: "ticket.read" }, async ({ req, ctx, params }) => updateView(ctx, params.id, await parseBody(req, updateViewSchema)));

export const DELETE = api<P>({ permission: "ticket.read" }, ({ ctx, params }) => deleteView(ctx, params.id));
