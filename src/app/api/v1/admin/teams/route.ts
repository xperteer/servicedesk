import { api, parseBody } from "@/lib/api";
import { teamsSettingsSchema } from "@/modules/teams/schemas";
import { getTeamsSettings, updateTeamsSettings } from "@/modules/teams/service";

/** Teams: Zustand und Einstellungen. Die Webhook-Adresse wird nie ausgeliefert (nur „hinterlegt, endet auf …“). */
export const GET = api({ permission: "teams.manage" }, ({ ctx }) => getTeamsSettings(ctx));

/** Adresse hinterlegen, ersetzen (`webhookUrl`) oder entfernen (`null`); ein- oder ausschalten (`enabled`). */
export const PATCH = api({ permission: "teams.manage" }, async ({ req, ctx }) => updateTeamsSettings(ctx, await parseBody(req, teamsSettingsSchema)));
