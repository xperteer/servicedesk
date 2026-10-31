import { z } from "zod";
import { isAllowedWebhookUrl } from "./webhook";

/**
 * Einstellungen der Teams-Anbindung. `webhookUrl`: neue Adresse (ersetzt die vorhandene) oder `null` zum Entfernen;
 * fehlt das Feld, bleibt sie unverändert. Die Adresse wird nie zurückgegeben.
 */
export const teamsSettingsSchema = z.object({
  webhookUrl: z
    .string()
    .trim()
    .min(10, "Die Adresse ist zu kurz.")
    .max(2000, "Die Adresse ist zu lang.")
    .superRefine((value, ctx) => {
      const problem = isAllowedWebhookUrl(value);
      if (problem) ctx.addIssue({ code: "custom", message: problem });
    })
    .nullable()
    .optional(),
  enabled: z.boolean().optional(),
});
export type TeamsSettingsInput = z.input<typeof teamsSettingsSchema>;
