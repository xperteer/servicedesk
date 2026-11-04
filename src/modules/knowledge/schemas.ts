import { z } from "zod";
import { KnowledgeArticleStatus } from "@/generated/prisma/enums";

/** Eingabeschemata der Wissensartikel – gemeinsam für API, Services und Oberfläche. */

const id = z.string().min(1).max(64);
const tag = z
  .string()
  .trim()
  .toLowerCase()
  .min(1)
  .max(40)
  .regex(/^[\p{L}\p{N}][\p{L}\p{N}_\-.]*$/u, "Schlagwörter dürfen nur Buchstaben, Ziffern, Punkt, Binde- und Unterstrich enthalten.");

export const knowledgeStatusSchema = z.enum(KnowledgeArticleStatus);

const fields = {
  title: z.string().trim().min(3, "Der Titel muss mindestens 3 Zeichen haben.").max(200),
  bodyHtml: z.string().max(500_000),
  status: knowledgeStatusSchema,
  /** null = allgemein (für alle Kunden); sonst nur für Benutzer mit Zugriff auf diesen Kunden sichtbar. */
  organizationId: id.nullable(),
  tags: z.array(tag).max(20).transform((list) => [...new Set(list)]),
  /** Kategorie (Freitext); leer = ohne Kategorie. */
  category: z
    .string()
    .trim()
    .max(60, "Die Kategorie darf höchstens 60 Zeichen haben.")
    .nullable()
    .transform((v) => (v ? v.replace(/\s+/g, " ") : null)),
};

export const createKnowledgeSchema = z.object(fields).partial({ status: true, organizationId: true, tags: true, category: true });
export const updateKnowledgeSchema = z.object(fields).partial();
export type CreateKnowledgeInput = z.input<typeof createKnowledgeSchema>;
export type UpdateKnowledgeInput = z.input<typeof updateKnowledgeSchema>;

export const listKnowledgeQuerySchema = z.object({
  q: z.string().trim().max(200).optional(),
  status: knowledgeStatusSchema.optional(),
  /** Kunde oder „global“ für allgemeine Artikel. */
  organizationId: z.union([id, z.literal("global")]).optional(),
  page: z.coerce.number().int().min(1).max(1000).default(1),
});
export type KnowledgeListQuery = z.input<typeof listKnowledgeQuerySchema>;

/** Antwort des Modells für „Wissensartikel-Entwurf aus Ticket“ (Werkzeug `wissensartikel_entwurf`). */
export const knowledgeDraftSchema = z.object({
  title: z.string().trim().min(3).max(200).describe("Prägnanter Titel, z. B. „Druck aus SAP Business One bricht mit Fehler … ab“"),
  problem: z.string().trim().min(1).max(3000).describe("Beschreibung des Problems bzw. der Symptome, allgemein formuliert"),
  cause: z.string().trim().max(2000).nullable().describe("Ursache, falls aus dem Ticket erkennbar, sonst null"),
  solutionSteps: z.array(z.string().trim().min(1).max(1000)).min(1).max(15).describe("Lösungsschritte in der Reihenfolge der Durchführung"),
  tags: z.array(z.string().trim().min(1).max(40)).max(8).describe("Schlagwörter in Kleinbuchstaben, z. B. sap-b1, drucker"),
});
export type KnowledgeDraft = z.infer<typeof knowledgeDraftSchema>;
