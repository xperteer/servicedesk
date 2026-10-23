import { api } from "@/lib/api";
import { duplicateRule } from "@/modules/automation/service";

type P = { id: string };

export const POST = api<P>({ permission: "automation.manage" }, async ({ ctx, params }) => Response.json(await duplicateRule(ctx, params.id), { status: 201 }));
