import { api, parseBody } from "@/lib/api";
import { getSolvedNoticeSettings, solvedNoticeSettingsSchema, updateSolvedNoticeSettings } from "@/modules/survey/solved-notice";

/** Lösungsmeldung (ein/aus, mit Lösung, Text DE/EN) und Verzögerung der Zufriedenheitsumfrage. */
export const GET = api({ permission: "survey.manage" }, ({ ctx }) => getSolvedNoticeSettings(ctx));

export const PATCH = api({ permission: "survey.manage" }, async ({ req, ctx }) => updateSolvedNoticeSettings(ctx, await parseBody(req, solvedNoticeSettingsSchema)));
