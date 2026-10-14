import { api, parseBody } from "@/lib/api";
import { getAiSettings, updateAiSettings } from "@/modules/ai/admin";
import { aiSettingsSchema } from "@/modules/ai/schemas";

/** KI: Zustand und Einstellungen. Zugangsdaten werden nie ausgeliefert (nur „hinterlegt, endet auf …“). */
export const GET = api({ permission: "ai.manage" }, ({ ctx }) => getAiSettings(ctx));

/** Schalter, Anbieter, Modelle, Zugangsdaten (`null` entfernt), Währung und Budget ändern. */
export const PATCH = api({ permission: "ai.manage" }, async ({ req, ctx }) => updateAiSettings(ctx, await parseBody(req, aiSettingsSchema)));
