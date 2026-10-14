import { api, parseBody } from "@/lib/api";
import { setOrganizationAiPolicy } from "@/modules/ai/admin";
import { aiPolicySchema } from "@/modules/ai/schemas";

/** KI-Verarbeitung für diesen Kunden erlauben oder ausschalten (nur Administratoren, protokolliert). */
export const PUT = api<{ id: string }>({ permission: "ai.manage" }, async ({ req, ctx, params }) => setOrganizationAiPolicy(ctx, params.id, await parseBody(req, aiPolicySchema)));
