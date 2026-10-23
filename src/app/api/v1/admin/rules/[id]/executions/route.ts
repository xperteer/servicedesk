import { api } from "@/lib/api";
import { listRuleExecutions } from "@/modules/automation/service";

type P = { id: string };

export const GET = api<P>({ permission: "automation.manage" }, ({ ctx, params }) => listRuleExecutions(ctx, params.id));
