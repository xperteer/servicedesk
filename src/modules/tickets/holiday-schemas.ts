import { z } from "zod";
import { GERMAN_STATE_CODES } from "./holidays";

export const holidaySettingsSchema = z.object({
  statutoryEnabled: z.boolean(),
  state: z.enum(GERMAN_STATE_CODES).nullable(),
});

export const customHolidaySchema = z.object({
  date: z.iso.date("Datum im Format JJJJ-MM-TT"),
  name: z.string().trim().min(2, "Bitte einen Namen angeben").max(80),
  recurring: z.boolean().default(false),
});
