import { api, parseBody } from "@/lib/api";
import { surveySettingsSchema } from "@/modules/survey/schemas";
import { getSurveySettings, updateSurveySettings } from "@/modules/survey/service";

/** Zufriedenheitsumfrage: ein/aus, Abstand je Ansprechpartner, Einleitungstext (Platzhalter {{ticket.number}}, {{ticket.subject}}, {{contact.name}}). */
export const GET = api({ permission: "survey.manage" }, ({ ctx }) => getSurveySettings(ctx));

export const PATCH = api({ permission: "survey.manage" }, async ({ req, ctx }) => updateSurveySettings(ctx, await parseBody(req, surveySettingsSchema)));
