import { api, parseBody } from "@/lib/api";
import { createCommentSchema } from "@/modules/tickets/schemas";
import { addComment } from "@/modules/tickets/service";

export const POST = api<{ id: string }>({ permission: "ticket.write" }, async ({ req, ctx, params }) => {
  const created = await addComment(ctx, params.id, await parseBody(req, createCommentSchema));
  return Response.json(created, { status: 201 });
});
