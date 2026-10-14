import { api, parseBody } from "@/lib/api";
import { replyTemplateSchema } from "@/modules/mail/schemas";
import { createReplyTemplate, listReplyTemplates } from "@/modules/mail/templates";

export const GET = api({ permission: "catalog.manage" }, ({ ctx }) => listReplyTemplates(ctx));

export const POST = api({ permission: "catalog.manage" }, async ({ req, ctx }) => Response.json(await createReplyTemplate(ctx, await parseBody(req, replyTemplateSchema)), { status: 201 }));
