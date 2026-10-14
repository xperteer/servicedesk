import { api, parseBody } from "@/lib/api";
import { updateAiPrices } from "@/modules/ai/admin";
import { aiPricesSchema } from "@/modules/ai/schemas";

/** Preise je Modell ersetzen (vollständige Liste). */
export const PUT = api({ permission: "ai.manage" }, async ({ req, ctx }) => updateAiPrices(ctx, await parseBody(req, aiPricesSchema)));
