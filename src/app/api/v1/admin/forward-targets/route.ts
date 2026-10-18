import { api, parseBody } from "@/lib/api";
import { createForwardTarget, listForwardTargets } from "@/modules/mail/forward-targets";
import { forwardTargetSchema } from "@/modules/mail/schemas";

export const GET = api({ permission: "mail.manage" }, ({ ctx }) => listForwardTargets(ctx));

export const POST = api({ permission: "mail.manage" }, async ({ req, ctx }) => Response.json(await createForwardTarget(ctx, await parseBody(req, forwardTargetSchema)), { status: 201 }));
