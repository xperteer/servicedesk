import { api, parseBody } from "@/lib/api";
import { ruleSchema } from "@/modules/automation/schemas";
import { createRule, listRules } from "@/modules/automation/service";

export const GET = api({ permission: "automation.manage" }, ({ ctx }) => listRules(ctx));

export const POST = api({ permission: "automation.manage" }, async ({ req, ctx }) => Response.json(await createRule(ctx, await parseBody(req, ruleSchema)), { status: 201 }));
