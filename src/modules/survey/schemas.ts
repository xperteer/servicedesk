import { z } from "zod";
import { SatisfactionRating } from "@/generated/prisma/enums";
import { SURVEY_FEEDBACK_MAX } from "./policy";

/** Bewertung absenden – öffentliche Umfrageseite und Kundenportal. */
export const surveyResponseSchema = z.object({
  rating: z.enum(SatisfactionRating),
  feedback: z.string().max(SURVEY_FEEDBACK_MAX, `Höchstens ${SURVEY_FEEDBACK_MAX} Zeichen.`).nullable().optional(),
});
export type SurveyResponseInput = z.output<typeof surveyResponseSchema>;

/** Verwaltung → E-Mail → „Zufriedenheitsumfrage“. */
export const surveySettingsSchema = z
  .object({
    enabled: z.boolean(),
    intervalDays: z.number().int().min(1, "Mindestens 1 Tag.").max(365, "Höchstens 365 Tage."),
    bodyHtml: z.string().max(20_000).nullable(),
    /** Englische Fassung des Einleitungstextes (optional; leer = es gilt die deutsche). */
    bodyHtmlEn: z.string().max(20_000).nullable(),
  })
  .partial();
export type SurveySettingsInput = z.output<typeof surveySettingsSchema>;
