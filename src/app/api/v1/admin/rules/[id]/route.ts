import { api, parseBody } from "@/lib/api";
import { updateRuleSchema } from "@/modules/automation/schemas";
import { deleteRule, updateRule } from "@/modules/automation/service";

type P = { id: string };

export const PATCH = api<P>({ permission: "automation.manage" }, async ({ req, ctx, params }) => updateRule(ctx, params.id, await parseBody(req, updateRuleSchema)));

export const DELETE = api<P>({ permission: "automation.manage" }, ({ ctx, params }) => deleteRule(ctx, params.id));
