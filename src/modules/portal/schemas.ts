import { z } from "zod";
import { TicketPriority } from "@/generated/prisma/enums";

/** Eingaben im Kundenportal. Texte sind Klartext; die Anwendung wandelt sie in sicheres HTML um. */

export const MAX_PORTAL_FILES = 10;
export const MAX_PORTAL_TEXT = 20_000;

const text = z.string().max(MAX_PORTAL_TEXT, `Höchstens ${MAX_PORTAL_TEXT.toLocaleString("de-DE")} Zeichen.`);

export const portalTicketSchema = z.object({
  subject: z.string().trim().min(3, "Bitte geben Sie einen Betreff mit mindestens 3 Zeichen an.").max(200, "Der Betreff darf höchstens 200 Zeichen haben."),
  description: text.refine((v) => v.trim().length > 0, "Bitte beschreiben Sie Ihr Anliegen."),
  /** Dringlichkeit aus Sicht des Kunden – nur ein Hinweis für das Support-Team. */
  priority: z
    .union([z.enum(TicketPriority), z.literal("")])
    .optional()
    .transform((v) => (v ? v : null)),
});

export const portalReplySchema = z.object({
  message: text.refine((v) => v.trim().length > 0, "Bitte schreiben Sie eine Nachricht."),
});

export const portalTicketListSchema = z.object({
  status: z.enum(["open", "done", "all"]).default("open"),
  q: z.string().trim().max(200).optional(),
  page: z.coerce.number().int().min(1).max(1000).default(1),
});

export const portalKnowledgeListSchema = z.object({
  q: z.string().trim().max(200).optional(),
});

export const ticketNumberSchema = z.coerce.number().int().min(1).max(999_999_999);

export const portalDevLoginSchema = z.object({
  email: z.email().transform((v) => v.toLowerCase()),
  /** Nur für Tests: Objekt-ID und Mandant des (nachgebildeten) Microsoft-Kontos. */
  objectId: z.uuid().optional(),
  tenantId: z.uuid().optional(),
});
