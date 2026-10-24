import { api, parseBody } from "@/lib/api";
import { teamViewerSettingsSchema } from "@/modules/teamviewer/schemas";
import { getTeamViewerSettings, updateTeamViewerSettings } from "@/modules/teamviewer/service";

/** TeamViewer: Zustand und Einstellungen. Das Skript-Token wird nie ausgeliefert (nur „hinterlegt, endet auf …“). */
export const GET = api({ permission: "teamviewer.manage" }, ({ ctx }) => getTeamViewerSettings(ctx));

/** Token hinterlegen, ersetzen (`token`) oder entfernen (`token: null`); ein- oder ausschalten (`enabled`); Gruppe (`groupName`). */
export const PATCH = api({ permission: "teamviewer.manage" }, async ({ req, ctx }) => updateTeamViewerSettings(ctx, await parseBody(req, teamViewerSettingsSchema)));
