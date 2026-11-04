import { z } from "zod";

/**
 * Versionshinweise (docs/VERSIONSHINWEISE.md): reine Regeln ohne Datenbank – Eingabeprüfung, Sichtbarkeit und Abschnitte.
 * Texte sind immer Klartext. Kein HTML: Die Anzeige im Kundenportal bleibt damit frei von eingeschleustem Markup.
 */

export const SECTION_KINDS = ["NEW", "IMPROVED", "FIXED", "SECURITY", "DEPRECATED"] as const;
export type SectionKind = (typeof SECTION_KINDS)[number];

export const SECTION_LABEL: Record<SectionKind, string> = {
  NEW: "Neu",
  IMPROVED: "Verbessert",
  FIXED: "Behoben",
  SECURITY: "Sicherheit",
  DEPRECATED: "Veraltet",
};

export type ReleaseSection = { kind: SectionKind; items: string[] };

export const MAX_SECTIONS = 6;
export const MAX_ITEMS_PER_SECTION = 20;
const MAX_ITEM_CHARS = 300;

/** Steuerzeichen entfernen, Zeilenumbrüche und Leerraum zu einfachen Leerzeichen machen. */
export function plainText(value: string): string {
  return value.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, "").replace(/\s+/g, " ").trim();
}

const line = (max: number) => z.string().transform(plainText).pipe(z.string().min(1, "Bitte ausfüllen.").max(max, `Höchstens ${max} Zeichen.`));

const sectionSchema = z.object({
  kind: z.enum(SECTION_KINDS, { message: "Unbekannter Abschnitt." }),
  items: z.array(line(MAX_ITEM_CHARS)).min(1, "Ein Abschnitt braucht mindestens einen Punkt.").max(MAX_ITEMS_PER_SECTION, `Höchstens ${MAX_ITEMS_PER_SECTION} Punkte je Abschnitt.`),
});

/** Eingabe von Anlegen und Ändern. `status` PUBLISHED macht den Hinweis für die gewählten Kunden sichtbar. */
export const releaseNoteInputSchema = z
  .object({
    product: line(80),
    version: z
      .string()
      .trim()
      .min(1, "Bitte eine Version angeben.")
      .max(40, "Höchstens 40 Zeichen.")
      .regex(/^[0-9A-Za-z][0-9A-Za-z.+_ -]*$/, "Die Version darf nur Ziffern, Buchstaben, Punkte, Pluszeichen, Unterstriche, Leerzeichen und Bindestriche enthalten."),
    title: line(160),
    summary: z
      .string()
      .transform(plainText)
      .pipe(z.string().max(500, "Höchstens 500 Zeichen."))
      .nullable()
      .optional(),
    sections: z.array(sectionSchema).max(MAX_SECTIONS, `Höchstens ${MAX_SECTIONS} Abschnitte.`),
    audience: z.enum(["ALL", "SELECTED"]),
    organizationIds: z.array(z.string().min(1).max(64)).max(2000).default([]),
    status: z.enum(["DRAFT", "PUBLISHED"]),
  })
  .superRefine((v, ctx) => {
    if (v.audience === "SELECTED" && v.organizationIds.length === 0) {
      ctx.addIssue({ code: "custom", path: ["organizationIds"], message: "Bitte mindestens einen Kunden auswählen." });
    }
    if (v.status === "PUBLISHED" && v.sections.length === 0 && !v.summary) {
      ctx.addIssue({ code: "custom", path: ["sections"], message: "Ein veröffentlichter Versionshinweis braucht eine Zusammenfassung oder mindestens einen Abschnitt." });
    }
  });
export type ReleaseNoteInput = z.output<typeof releaseNoteInputSchema>;

/** Gespeicherte Abschnitte robust lesen: Unbekanntes oder Fehlerhaftes wird weggelassen, nichts wirft. */
export function normalizeSections(raw: unknown): ReleaseSection[] {
  if (!Array.isArray(raw)) return [];
  const sections: ReleaseSection[] = [];
  for (const entry of raw) {
    const kind = (entry as { kind?: unknown })?.kind;
    const items = (entry as { items?: unknown })?.items;
    if (typeof kind !== "string" || !(SECTION_KINDS as readonly string[]).includes(kind) || !Array.isArray(items)) continue;
    const clean = items.filter((i): i is string => typeof i === "string" && i.trim() !== "");
    if (clean.length > 0) sections.push({ kind: kind as SectionKind, items: clean });
  }
  return sections;
}

/**
 * Sichtbarkeit für einen Kunden: nur veröffentlichte Hinweise; für „alle“ jeder Kunde, für „ausgewählt“ nur die
 * eingetragenen Kunden. Entwürfe sind nie sichtbar – auch nicht für den Kunden, der sie vorab sehen soll.
 */
export function isVisibleTo(note: { status: string; audience: string; organizationIds: readonly string[] }, organizationId: string): boolean {
  if (note.status !== "PUBLISHED") return false;
  return note.audience === "ALL" || note.organizationIds.includes(organizationId);
}
