import { api, parseBody } from "@/lib/api";
import { reorderSchema } from "@/modules/automation/schemas";
import { reorderRules } from "@/modules/automation/service";

export const POST = api({ permission: "automation.manage" }, async ({ req, ctx }) => reorderRules(ctx, (await parseBody(req, reorderSchema)).ids));
