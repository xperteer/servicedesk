import { api, parseBody } from "@/lib/api";
import { deleteForwardTarget, updateForwardTarget } from "@/modules/mail/forward-targets";
import { updateForwardTargetSchema } from "@/modules/mail/schemas";

type P = { id: string };

export const PATCH = api<P>({ permission: "mail.manage" }, async ({ req, ctx, params }) => updateForwardTarget(ctx, params.id, await parseBody(req, updateForwardTargetSchema)));

export const DELETE = api<P>({ permission: "mail.manage" }, ({ ctx, params }) => deleteForwardTarget(ctx, params.id));
