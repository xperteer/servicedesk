import { api, parseQuery } from "@/lib/api";
import { getAiCostOverview } from "@/modules/ai/admin";
import { aiCostQuerySchema } from "@/modules/ai/schemas";

/** Kostenübersicht eines Kalendermonats (`month=JJJJ-MM`, Standard: laufender Monat). */
export const GET = api({ permission: "ai.manage" }, ({ req, ctx }) => getAiCostOverview(ctx, parseQuery(req, aiCostQuerySchema).month));
