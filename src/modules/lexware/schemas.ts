import { z } from "zod";

/**
 * Einstellungen des Lexware-Abgleichs. `apiKey`: neuer Schlüssel (ersetzt einen vorhandenen) oder `null` zum
 * Entfernen; fehlt das Feld, bleibt der gespeicherte Schlüssel unverändert. Der Schlüssel wird nie zurückgegeben.
 */
export const lexwareSettingsSchema = z.object({
  apiKey: z
    .string()
    .trim()
    .min(10, "Der API-Schlüssel ist zu kurz.")
    .max(500, "Der API-Schlüssel ist zu lang.")
    .regex(/^[\x21-\x7e]+$/, "Der API-Schlüssel enthält Leer- oder Sonderzeichen. Bitte genau so einfügen, wie Lexware Office ihn anzeigt.")
    .nullable()
    .optional(),
  enabled: z.boolean().optional(),
});
export type LexwareSettingsInput = z.input<typeof lexwareSettingsSchema>;
