import { api, parseBody } from "@/lib/api";
import { viewSchema } from "@/modules/tickets/schemas";
import { createView, listViews } from "@/modules/tickets/views";

export const GET = api({ permission: "ticket.read" }, ({ ctx }) => listViews(ctx));

export const POST = api({ permission: "ticket.read" }, async ({ req, ctx }) => Response.json(await createView(ctx, await parseBody(req, viewSchema)), { status: 201 }));
