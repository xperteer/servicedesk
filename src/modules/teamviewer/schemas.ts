import { z } from "zod";

/**
 * Einstellungen der TeamViewer-Anbindung. `token`: neues Skript-Token (ersetzt ein vorhandenes) oder `null` zum
 * Entfernen; fehlt das Feld, bleibt das gespeicherte Token unverändert. Das Token wird nie zurückgegeben.
 */
export const teamViewerSettingsSchema = z.object({
  token: z
    .string()
    .trim()
    .min(10, "Das Token ist zu kurz.")
    .max(500, "Das Token ist zu lang.")
    .regex(/^[\x21-\x7e]+$/, "Das Token enthält Leer- oder Sonderzeichen. Bitte genau so einfügen, wie TeamViewer es anzeigt.")
    .nullable()
    .optional(),
  enabled: z.boolean().optional(),
  groupName: z
    .string()
    .trim()
    .min(1, "Bitte einen Gruppennamen angeben.")
    .max(60, "Der Gruppenname ist zu lang (höchstens 60 Zeichen).")
    .regex(/^[\p{L}\p{N} ._()&+-]+$/u, "Der Gruppenname darf nur Buchstaben, Ziffern, Leerzeichen und . _ ( ) & + - enthalten.")
    .optional(),
  /** Direktverbindungen (ohne Servicefall) aus den Verbindungsberichten erfassen. */
  directConnections: z.boolean().optional(),
  /** Kürzere Direktverbindungen nicht erfassen (Minuten). */
  directMinMinutes: z.number().int().min(1).max(60).optional(),
});
export type TeamViewerSettingsInput = z.input<typeof teamViewerSettingsSchema>;

/** Neuer Servicefall zu einem Ticket. */
export const createRemoteSessionSchema = z.object({
  /** Link zusätzlich im Kundenportal am Ticket anzeigen (solange der Servicefall offen ist). */
  showInPortal: z.boolean().default(true),
});
export type CreateRemoteSessionInput = z.input<typeof createRemoteSessionSchema>;

export const updateRemoteSessionSchema = z.object({
  /** Servicefall in TeamViewer schließen. */
  close: z.literal(true).optional(),
  showInPortal: z.boolean().optional(),
});
export type UpdateRemoteSessionInput = z.input<typeof updateRemoteSessionSchema>;
