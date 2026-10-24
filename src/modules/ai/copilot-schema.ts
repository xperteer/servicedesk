import sanitize from "sanitize-html";
import { z } from "zod";
import { sanitizeRichText } from "@/lib/html";

/**
 * Copilot: Anfragen der Oberfläche und Ergebnisse des Modells. Die Ergebnisse kommen als Eingabe eines erzwungenen
 * Werkzeugaufrufs und werden mit genau diesen Schemata geprüft – was nicht passt, wird verworfen, nie „repariert“.
 * Danach prüft der Dienst die Quellenverweise gegen das, was dem Modell tatsächlich angeboten wurde.
 */

export const DRAFT_TONES = ["FACTUAL", "FRIENDLY", "SHORT"] as const;
export const DRAFT_LANGUAGES = ["AUTO", "DE", "EN"] as const;
export const REWRITE_MODES = ["SHORTER", "FRIENDLIER", "FORMAL", "ENGLISH"] as const;

/** „Entwurf mit KI“: Ton, Sprache (automatisch = Sprache der jüngsten Kundennachricht), optionaler Wunsch zum Inhalt. */
export const draftRequestSchema = z.object({
  tone: z.enum(DRAFT_TONES).default("FACTUAL"),
  language: z.enum(DRAFT_LANGUAGES).default("AUTO"),
  instruction: z
    .string()
    .trim()
    .max(500, "Höchstens 500 Zeichen.")
    .nullish()
    .transform((v) => v || null),
});
export type DraftRequest = z.output<typeof draftRequestSchema>;
export type DraftRequestInput = z.input<typeof draftRequestSchema>;

/** „Umschreiben“ eines markierten Textes im Editor. */
export const rewriteRequestSchema = z.object({
  text: z.string().trim().min(1, "Bitte zuerst Text markieren.").max(8000, "Höchstens 8000 Zeichen markieren."),
  mode: z.enum(REWRITE_MODES),
});
export type RewriteRequestInput = z.input<typeof rewriteRequestSchema>;

/** Ergebnis „antwort_entwurf“ (Werkzeugeingabe des Modells). */
export const draftResultSchema = z.object({
  draftHtml: z.string().trim().min(1).max(20_000).describe("Entwurf der Antwort als einfaches HTML (<p>, <ul>, <ol>, <li>, <strong>, <em>, <br>), ohne Grußformel und Signatur"),
  usedSources: z
    .array(
      z.object({
        type: z.enum(["ticket", "article"]).describe("ticket = gelöstes Ticket, article = Wissensartikel"),
        id: z.string().trim().min(1).max(20).describe("Kennung (ref) aus <kontext>, z. B. T1042 oder A3"),
        title: z.string().trim().max(300).describe("Titel der Quelle"),
      }),
    )
    .max(6)
    .describe("Quellen aus <kontext>, auf die sich der Entwurf stützt; sonst leer"),
  confidence: z.number().min(0).max(1).describe("Sicherheit zwischen 0 und 1"),
  openQuestions: z.array(z.string().trim().min(1).max(300)).max(6).describe("Punkte, die der Mitarbeiter vor dem Senden prüfen oder klären sollte (Deutsch)"),
});
export type DraftResult = z.infer<typeof draftResultSchema>;

/** Ergebnis „text_umschreiben“. */
export const rewriteResultSchema = z.object({
  text: z.string().trim().min(1).max(12_000).describe("Der überarbeitete Text als reiner Text; Absätze durch eine Leerzeile getrennt"),
});

/**
 * Entwurf als sicheres HTML: nur Absätze, Listen und Hervorhebungen – keine Links (ein manipuliertes Ticket könnte sonst
 * eine fremde Adresse in die Antwort schmuggeln), keine Bilder, keine Attribute. Danach die übliche Bereinigung.
 */
export function sanitizeDraftHtml(html: string): string {
  const strict = sanitize(html, {
    allowedTags: ["p", "br", "ul", "ol", "li", "strong", "em", "b", "i", "code", "blockquote"],
    allowedAttributes: {},
    // Unbekannte Elemente (Links, Überschriften, div …) verlieren nur ihr Tag; Skripte und Styles samt Inhalt.
    disallowedTagsMode: "discard",
    nonTextTags: ["script", "style", "textarea", "noscript", "iframe", "object"],
  });
  return sanitizeRichText(strict);
}

export type ParseResult<T> = { ok: true; result: T } | { ok: false; error: string };

export function parseWith<T>(schema: z.ZodType<T>, input: unknown): ParseResult<T> {
  const parsed = schema.safeParse(input);
  if (parsed.success) return { ok: true, result: parsed.data };
  const first = parsed.error.issues[0];
  return { ok: false, error: `Die Antwort des Modells entspricht nicht dem erwarteten Format${first ? ` (${first.path.join(".") || "Wurzel"}: ${first.message})` : ""}. Bitte erneut versuchen.` };
}
