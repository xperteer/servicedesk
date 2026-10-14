import { z } from "zod";

/**
 * Ergebnis der Ticket-Analyse. Das Modell liefert es als Eingabe des Werkzeugs `ticket_analyse` (erzwungener
 * Werkzeugaufruf); die Antwort wird mit genau diesem Schema geprüft – was nicht passt, wird verworfen, nie
 * „repariert“ übernommen. Danach prüft `sanitizeAnalysis` die Verweise (Kategorie, Quellen) gegen das, was dem
 * Modell tatsächlich angeboten wurde.
 */

const reasoning = z.string().trim().min(1).max(1000).describe("Kurze Begründung (ein bis zwei Sätze, Deutsch)");

export const URGENCY_LEVELS = ["LOW", "MEDIUM", "HIGH", "CRITICAL"] as const;
export const FACT_KINDS = ["DEVICE", "USER", "ERROR_MESSAGE", "SOFTWARE", "SYSTEM", "OTHER"] as const;

export const analysisResultSchema = z.object({
  summary: z.string().trim().min(1).max(1500).describe("Zusammenfassung des Anliegens in zwei bis vier Sätzen"),
  category: z
    .object({
      id: z.string().max(64).nullable().describe("ID einer Kategorie aus <kategorien> oder null, wenn keine passt"),
      reasoning,
    })
    .describe("Vorgeschlagene Kategorie"),
  priority: z
    .object({
      value: z.enum(["LOW", "NORMAL", "HIGH", "URGENT"]).describe("LOW = niedrig, NORMAL = normal, HIGH = hoch, URGENT = dringend"),
      reasoning,
    })
    .describe("Vorgeschlagene Priorität"),
  urgency: z
    .object({
      level: z.enum(URGENCY_LEVELS).describe("Zeitliche Dringlichkeit aus Sicht des Kunden"),
      reasoning,
    })
    .describe("Dringlichkeit"),
  facts: z
    .array(
      z.object({
        kind: z.enum(FACT_KINDS).describe("DEVICE = Gerät, USER = Benutzer, ERROR_MESSAGE = Fehlermeldung, SOFTWARE, SYSTEM, OTHER"),
        value: z.string().trim().min(1).max(500).describe("Wörtlich bzw. sinngemäß aus dem Ticket"),
      }),
    )
    .max(25)
    .describe("Aus dem Ticket entnommene Fakten – nur, was dort steht"),
  missingInformation: z
    .array(
      z.object({
        question: z.string().trim().min(1).max(400).describe("Rückfrage an den Kunden, höflich formuliert (Sie-Form)"),
        reasoning,
      }),
    )
    .max(8)
    .describe("Informationen, die für die Bearbeitung fehlen"),
  possibleCauses: z
    .array(
      z.object({
        hypothesis: z.string().trim().min(1).max(500).describe("Mögliche Ursache bzw. Diagnosehinweis"),
        reasoning,
        sourceRefs: z.array(z.string().max(20)).max(5).describe("Kennungen aus <kontext> (z. B. T1042, A3), auf die sich der Hinweis stützt; sonst leer"),
      }),
    )
    .max(6)
    .describe("Mögliche Ursachen bzw. Diagnosehinweise"),
  confidence: z.number().min(0).max(1).describe("Gesamtsicherheit der Analyse zwischen 0 und 1"),
});
export type AnalysisResult = z.infer<typeof analysisResultSchema>;

/** JSON-Schema für das Werkzeug (ohne Metaangaben, die die Anbieter nicht erwarten). */
export function toToolSchema(schema: z.ZodType): Record<string, unknown> {
  const json = z.toJSONSchema(schema, { io: "input" }) as Record<string, unknown>;
  delete json.$schema;
  return json;
}

export type SanitizeContext = { categoryIds: ReadonlySet<string>; sourceRefs: ReadonlySet<string> };

/** Verweise auf nicht angebotene Kategorien oder Quellen werden entfernt (das Modell kann sie nur erfunden haben). */
export function sanitizeAnalysis(result: AnalysisResult, context: SanitizeContext): AnalysisResult {
  const categoryOk = result.category.id === null || context.categoryIds.has(result.category.id);
  return {
    ...result,
    category: categoryOk ? result.category : { id: null, reasoning: result.category.reasoning },
    possibleCauses: result.possibleCauses.map((cause) => ({ ...cause, sourceRefs: [...new Set(cause.sourceRefs.filter((ref) => context.sourceRefs.has(ref)))] })),
  };
}

/** Prüft die Werkzeugeingabe des Modells; `null` mit Fehlertext, wenn sie nicht dem Schema entspricht. */
export function parseAnalysis(input: unknown): { ok: true; result: AnalysisResult } | { ok: false; error: string } {
  const parsed = analysisResultSchema.safeParse(input);
  if (parsed.success) return { ok: true, result: parsed.data };
  const first = parsed.error.issues[0];
  return { ok: false, error: `Die Antwort des Modells entspricht nicht dem erwarteten Format${first ? ` (${first.path.join(".") || "Wurzel"}: ${first.message})` : ""}.` };
}
