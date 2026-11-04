import { describe, expect, it } from "vitest";
import { isVisibleTo, normalizeSections, plainText, releaseNoteInputSchema } from "./model";

const base = {
  product: "Lexware-Anbindung",
  version: "2.4.0",
  title: "Rechnungen schneller übertragen",
  summary: "Übertragung je Rechnung rund 40 % schneller.",
  sections: [{ kind: "NEW" as const, items: ["Stapelübertragung für Rechnungen"] }],
  audience: "ALL" as const,
  organizationIds: [],
  status: "PUBLISHED" as const,
};

describe("Eingabeprüfung", () => {
  it("akzeptiert einen vollständigen Hinweis und reinigt Steuerzeichen und Leerraum", () => {
    const parsed = releaseNoteInputSchema.parse({ ...base, title: "  Rechnungen\u0007   schneller  " });
    expect(parsed.title).toBe("Rechnungen schneller");
  });

  it("lehnt HTML nicht ab, sondern behandelt es als Text – es wird nie als Markup gespeichert", () => {
    const parsed = releaseNoteInputSchema.parse({ ...base, sections: [{ kind: "FIXED", items: ["<script>x</script> behoben"] }] });
    expect(parsed.sections[0]!.items[0]).toBe("<script>x</script> behoben");
  });

  it("verlangt bei ausgewählten Kunden mindestens einen Kunden", () => {
    expect(() => releaseNoteInputSchema.parse({ ...base, audience: "SELECTED", organizationIds: [] })).toThrow(/mindestens einen Kunden/);
    expect(releaseNoteInputSchema.parse({ ...base, audience: "SELECTED", organizationIds: ["org_1"] }).organizationIds).toEqual(["org_1"]);
  });

  it("verlangt für eine Veröffentlichung Inhalt, für einen Entwurf nicht", () => {
    const empty = { ...base, summary: null, sections: [] };
    expect(() => releaseNoteInputSchema.parse({ ...empty, status: "PUBLISHED" })).toThrow(/Zusammenfassung oder mindestens einen Abschnitt/);
    expect(releaseNoteInputSchema.parse({ ...empty, status: "DRAFT" }).status).toBe("DRAFT");
  });

  it("begrenzt Längen, Abschnitte und Versionsbezeichnung", () => {
    expect(() => releaseNoteInputSchema.parse({ ...base, version: "2.4 ; drop" })).toThrow(/Version darf nur/);
    expect(() => releaseNoteInputSchema.parse({ ...base, sections: [{ kind: "NEW", items: ["x".repeat(301)] }] })).toThrow(/Höchstens 300/);
    expect(() => releaseNoteInputSchema.parse({ ...base, sections: [{ kind: "UNBEKANNT", items: ["x"] }] })).toThrow();
  });
});

describe("Sichtbarkeit", () => {
  it("Entwürfe sind für niemanden sichtbar – auch nicht für ausgewählte Kunden", () => {
    expect(isVisibleTo({ status: "DRAFT", audience: "ALL", organizationIds: [] }, "org_1")).toBe(false);
    expect(isVisibleTo({ status: "DRAFT", audience: "SELECTED", organizationIds: ["org_1"] }, "org_1")).toBe(false);
  });

  it("„alle“ zeigt jedem Kunden, „ausgewählt“ nur den eingetragenen", () => {
    expect(isVisibleTo({ status: "PUBLISHED", audience: "ALL", organizationIds: [] }, "org_9")).toBe(true);
    expect(isVisibleTo({ status: "PUBLISHED", audience: "SELECTED", organizationIds: ["org_1"] }, "org_1")).toBe(true);
    expect(isVisibleTo({ status: "PUBLISHED", audience: "SELECTED", organizationIds: ["org_1"] }, "org_2")).toBe(false);
  });
});

describe("gespeicherte Abschnitte", () => {
  it("lässt Unbekanntes und Fehlerhaftes weg, ohne zu werfen", () => {
    const raw = [
      { kind: "NEW", items: ["A", "  ", 3] },
      { kind: "XYZ", items: ["B"] },
      { kind: "FIXED" },
      null,
      { kind: "SECURITY", items: ["C"] },
    ];
    expect(normalizeSections(raw)).toEqual([
      { kind: "NEW", items: ["A"] },
      { kind: "SECURITY", items: ["C"] },
    ]);
    expect(normalizeSections("kaputt")).toEqual([]);
  });

  it("plainText entfernt Steuerzeichen und fasst Leerraum zusammen", () => {
    expect(plainText("a\u0000b\n\n c")).toBe("ab c");
  });
});
