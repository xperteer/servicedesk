import { api, parseBody } from "@/lib/api";
import { updateReplyTemplateSchema } from "@/modules/mail/schemas";
import { deleteReplyTemplate, updateReplyTemplate } from "@/modules/mail/templates";

type P = { id: string };

export const PATCH = api<P>({ permission: "catalog.manage" }, async ({ req, ctx, params }) => updateReplyTemplate(ctx, params.id, await parseBody(req, updateReplyTemplateSchema)));

export const DELETE = api<P>({ permission: "catalog.manage" }, ({ ctx, params }) => deleteReplyTemplate(ctx, params.id));
