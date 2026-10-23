import { api } from "@/lib/api";
import { ruleOptions } from "@/modules/automation/service";

export const GET = api({ permission: "automation.manage" }, ({ ctx }) => ruleOptions(ctx));
