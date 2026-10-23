import { api, parseBody } from "@/lib/api";
import { testRuleSchema } from "@/modules/automation/schemas";
import { testRule } from "@/modules/automation/service";

/** „Testen“: nur lesend – ändert nichts am Ticket und schreibt nichts ins Protokoll. */
export const POST = api({ permission: "automation.manage" }, async ({ req, ctx }) => testRule(ctx, await parseBody(req, testRuleSchema)));
